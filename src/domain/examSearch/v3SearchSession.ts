import formation from '@/assets/examModels/formation-v3.json';
import hand from '@/assets/examModels/hand-v3.json';
import {generateFormationsV3} from '@/domain/examSearch/formationV3';
import {candidateSatisfiesConstraints,withPolicy} from '@/domain/examSearch/variants';
import {expectedBestScore,rankedResults,rankForDisplay} from '@/domain/examSearch/statistics';
import {changeEquipment,focusedProposals,isSparse,swapCard} from './v4Proposals';
import {breedingPool,v5Proposals} from './v5Proposals';
import {v6Proposals} from './v6Proposals';
import {searchDisplayInput} from './types';
import {diverseFinalists} from '@/domain/examSearch/finalists';
import {MAX_FINALISTS,REFINED_VALIDATION_SAMPLES,VALIDATION_SAMPLES} from '@/domain/examSearch/sampling';
import {emptySamples,type BattleEngine,type SearchInput,type SearchProgress,type SearchResult} from '@/domain/examSearch/types';
import type {Catalog} from '@/domain/examSearch/candidateGenerator';
import type {SessionCheckpoint} from '@/domain/examSearch/scheduler';
import {yieldToHost} from '@/utils/yieldToHost';

const version = 'v3.1/' + formation.stamp + '/' + hand.stamp;
const firstScreen = 16, secondScreen = 96, validationBlock = 256;

// V3 uses the offline actor alone. Later modes also make changes around a
// successful team. V6 adds online updates and occasional rule-based anchors.
export class V3SearchSession {
  private readonly state: SessionCheckpoint;
  private readonly seen: Set<string>;
  private stopped=false;
  private refineId?:string;
  constructor(readonly input:SearchInput,private readonly catalog:Catalog,private readonly engine:BattleEngine,
    nonce:string,checkpoint?:SessionCheckpoint,
    private readonly generate:typeof generateFormationsV3=generateFormationsV3,
    private readonly mode:'v3'|'v4'|'v5'|'v6'='v3') {
    const revision=mode==='v6'?'v6.2/'+version:mode==='v5'?'v5.2/'+version:mode==='v4'?'v4.1/'+version:version;
    if(checkpoint && (checkpoint.searchMode!==mode||checkpoint.experimentVersion!==revision))
      throw new Error('Search model changed. Please start a new search.');
    this.input=searchDisplayInput(input,mode);
    this.state=checkpoint ?? {searchMode:mode,experimentVersion:revision,nonce,round:0,cursor:0,
      generatedCount:0,evaluatedCount:0,elapsed:0,seen:[],pool:[],pending:[],finalists:[],trialSerial:0};
    this.seen=new Set(this.state.seen);
  }
  stop(){this.stopped=true;}
  checkpoint():SessionCheckpoint{return {...this.state,seen:[...this.seen]};}
  refineValidation(id:string){this.refineId=id;}

  async run(duration:number,publish:(p:SearchProgress)=>void){
    const {input,state:s}=this;
    this.stopped=false;
    const start=performance.now(), until=start+duration;
    const stopped=()=>this.stopped||performance.now()>=until;
    let lastPublish=-Infinity,lastYield=start;
    const publishNow=(phase:SearchProgress['phase'],force=false)=>{
      const now=performance.now();
      if(!force && now-lastPublish<150)return;
      lastPublish=now;
      publish({phase,generated:s.generatedCount??0,evaluated:s.evaluatedCount??0,tasksDone:s.cursor,
        tasksTotal:0,elapsedMs:s.elapsed+now-start,results:s.finalists,...(s.bestBattle?{bestBattle:s.bestBattle}:{})});
    };
    const pause=async()=>{
      if(performance.now()-lastYield<10)return;
      await yieldToHost();
      lastYield=performance.now();
    };
    const v6=this.mode==='v6',v5=this.mode==='v5'||v6,v4=this.mode==='v4',adaptive=v4||v5;
    // A manual table sort must never change which team is refined or mutated.
    const selectionInput=adaptive?searchDisplayInput({...input,displayGoal:undefined},this.mode):input;
    const finalists=()=>diverseFinalists(adaptive?rankForDisplay(s.finalists,selectionInput):rankedResults(s.finalists,input.target,input.attempts,
      input.desiredProbability,input.preset.kind),MAX_FINALISTS);
    const sample=async (row:SearchResult,phase:'development'|'validation',n:number)=>{
      const samples=row[phase];
      if(samples.scores.length>=n)return true;
      if(stopped())return false;
      await this.engine.prepare(input,row.candidate);
      while(samples.scores.length<n && !stopped()){
        // Share scenarios within a screen. Each candidate gets fresh validation
        // draws, including when a previous leader was used as its parent.
        const serial=s.trialSerial++;
        const seed=phase==='development' ? s.nonce+':v3:screen:'+s.round+':'+samples.scores.length
          : s.nonce+':v3:validation:'+serial;
        const t=this.engine.trial(seed,v5?row.candidate.policy:'learned-hand-v3');
        const score=t.retired||!Number.isFinite(t.score)?0:Math.max(0,t.score);
        samples.scores.push(score);
        samples.turns+=t.finishTurn; samples.retired+=Number(t.retired);
        if(phase==='development')samples.fitnessSum=(samples.fitnessSum??0)+(t.fitness??score);
        const best={score,seed,...(t.enemyDefeated?{finishTurn:t.finishTurn}:{})};
        if(phase==='validation' && (!row.validationBest||score>row.validationBest.score))row.validationBest=best;
        if(phase==='development' && (!row.developmentBest||score>row.developmentBest.score))row.developmentBest=best;
        if(input.preset.kind==='BASIC' && score>(s.bestBattle?.best.score??0))s.bestBattle={candidate:row.candidate,best};
        if(performance.now()-lastYield>=10){
          publishNow(phase==='validation'?'validate':'generate');
          await pause();
        }
      }
      return samples.scores.length>=n;
    };
    const validate=async(row:SearchResult,n:number)=>{
      if(!await sample(row,'validation',n) && (!row.validation.scores.length || (adaptive&&s.finalists.length)))return;
      const unconfirmed=v5 && row.developmentBest?.score && !s.finalists.some(r=>r.validationBest?.score);
      if(adaptive && n===validationBlock && isSparse(row.validation.scores) && (row.validationBest?.score||unconfirmed)){
        // A single lucky success among 256 draws is too uncertain for promotion.
        const extra=v5 && row.validation.scores.filter(x=>x>0).length>=5?512:1024;
        row.validationTarget=extra;
        if(!await sample(row,'validation',extra) && s.finalists.length)return;
      }
      if(adaptive)s.finalists=s.finalists.filter(r=>r.candidate.id!==row.candidate.id);
      if(!s.finalists.includes(row))s.finalists.push(row);
      s.finalists=finalists();
      publishNow('validate',s.cursor===1);
    };
    const shortlist=(rows:SearchResult[],count:number)=>{
      const ranked=rows.map(r=>{
        const d=r.development, n=d.scores.length;
        // A short screen cannot reliably estimate the maximum of 300 trials.
        // Select by a shorter horizon and reserve one slot for upside or a close loss.
        return {r,score:expectedBestScore(d,Math.min(input.attempts,Math.ceil(n/(v6?1.6:3)))),
          peak:r.developmentBest?.score??0,fitness:(d.fitnessSum??0)/Math.max(1,n)};
      }).sort((a,b)=>b.score-a.score||b.fitness-a.fitness);
      const chosen=ranked.splice(0,count-1);
      ranked.sort((a,b)=>b.peak-a.peak||b.fitness-a.fitness);
      return [...chosen,...ranked.slice(0,1)].map(item=>item.r);
    };
    const stream=this.generate(input,this.catalog,s.nonce+':actor:'+s.round,stopped);
    const focus=v4?focusedProposals(input,this.catalog,s.nonce+':styles:'+s.round,stopped):undefined;
    const propose=this.mode==='v5'?v5Proposals(input,this.catalog,s.nonce+':evolve:'+s.round,stopped):undefined;
    const online=v6?v6Proposals(input,this.catalog,s,stopped):undefined;
    try{
      if(this.refineId!==undefined){
        const row=s.finalists.find(r=>r.candidate.id===this.refineId);
        if(!row)throw new Error('Candidate is no longer available.');
        row.validationTarget=REFINED_VALIDATION_SAMPLES;
        await validate(row,row.validationTarget);
        return;
      }
      let exhausted=false;
      while(!stopped()){
        const block=s.pending, size=s.round===0?1:s.round===1?8:v6?46:v5?36:24;
        const offer=(proposal:SearchResult['candidate'])=>{
          const candidate=v5?proposal:withPolicy(proposal,'learned-hand-v3');
          const key=JSON.stringify([candidate.cards.map(c=>[c.support,c.name,c.level,c.totsu,c.selectedMagic]).sort(),candidate.challengeIds,...(v5?[candidate.policy]:[])]);
          if(this.seen.has(key)||!candidateSatisfiesConstraints(input,candidate,this.catalog))return false;
          this.seen.add(key);
          // Keep continued searches bounded on large collections.
          if(this.seen.size>4096)this.seen.delete(this.seen.values().next().value!);
          s.generatedCount=(s.generatedCount??0)+1;
          block.push({candidate,development:emptySamples(),validation:emptySamples(),validationTarget:validationBlock});
          return true;
        };
        const leader=s.finalists[0];
        if(online&&!block.length&&s.round>0){
          await online.propose(offer);
          await pause();
        }
        if(propose && !block.length && s.round>0){
          propose(s.round,s.finalists,s.pool,offer);
          await pause();
        }
        if(focus&&leader&&s.round>0&&!block.length){
          for(const team of focus(leader.candidate.challengeIds,s.round))offer(team);
          // Each neighborhood has a cap. Keep most of the ordinary proposals,
          // even when the incumbent has many legal spell combinations.
          if(s.round>1&&!stopped()){
            let spells=0,swaps=0;
            for(const team of changeEquipment(leader.candidate,this.catalog)){
              if(offer(team)&&++spells>=3)break;
            }
            for(const team of swapCard(leader.candidate,s.finalists)){
              if(offer(team)&&++swaps>=5)break;
            }
          }
          await pause();
        }
        while(!stopped() && block.length<size){
          const next=stream.next();
          if(next.done){exhausted=true;break;}
          offer(v5?withPolicy(next.value,'learned-hand-v3'):next.value);
          await pause();
        }
        if(!block.length) break;
        for(const row of block){
          const fresh=row.development.scores.length<firstScreen;
          if(!await sample(row,'development',firstScreen))return;
          if(fresh){s.evaluatedCount=(s.evaluatedCount??0)+1;s.cursor++;}
        }
        online?.learn(block,firstScreen);
        if(!s.round) {
          await validate(block[0],64);
        } else {
          if(v4&&block.every(r=>!r.developmentBest?.score)){
            for(const row of block)if(!await sample(row,'development',32))return;
          }
          // Don't reject a spell change with just 16 samples when even the
          // incumbent rarely scores. Compare it on independent draws below.
          if(v4 && leader && isSparse(leader.validation.scores) && leader.validationBest?.score){
            for(const row of block){
              if(row.candidate.cards.every((c,i)=>c.name===leader.candidate.cards[i].name&&c.support===leader.candidate.cards[i].support)){
                if(!await sample(row,'development',secondScreen))return;
                await validate(row,1024);
                if(stopped())return;
              }
            }
          }
          const stalled=v5 && input.preset.kind==='ATTACK' && s.round>=4 &&
            !s.finalists.some(r=>r.validationBest?.score) && !block.some(r=>r.developmentBest?.score);
          const selected=shortlist(block,v5&&!stalled?7:5);
          if(v5){
            // A small fixed allowance to test the competing play policy. No
            // automatic 1024-draw promotion for each spell variant.
            const rival=block.find(r=>r.candidate.policy!=='learned-hand-v3');
            if(rival&&!selected.includes(rival))selected.push(rival);
          }
          for(const row of selected) if(!await sample(row,'development',stalled?48:secondScreen))return;
          if(v6 && !stalled && s.round>=2){
            const best=shortlist(selected,2)[0];
            const basic=input.preset.kind==='BASIC';
            const policies:SearchResult['candidate']['policy'][]=basic
              ?['learned-hand-v3','effects-finish-4','effects-finish-5','effects-score']
              :['learned-hand-v3',input.preset.kind==='DEFENCE'?'effects-score':'effects-duo'];
            // All variants see the same first 24 draws. Only the winner of
            // this small contest needs the rest of the development block.
            let winner:SearchResult|undefined,high=-Infinity;
            for(const policy of policies){
              const candidate=withPolicy(best.candidate,policy);
              const existing=block.find(r=>r.candidate.id===candidate.id);
              if(!existing&&!offer(candidate))continue;
              const row=existing??block[block.length-1],fresh=row.development.scores.length<firstScreen;
              if(!await sample(row,'development',firstScreen))return;
              if(fresh){s.evaluatedCount=(s.evaluatedCount??0)+1;s.cursor++;}
              if(!await sample(row,'development',24))return;
              const scores=row.development.scores.slice(0,24).sort((a,b)=>b-a);
              const grade=scores[0]+scores[1]+scores[2];
              if(grade>high){winner=row;high=grade;}
            }
            if(winner&&!selected.includes(winner)){
              if(!await sample(winner,'development',secondScreen))return;
              selected.push(winner);
            }
          }
          const dry=v5 && !selected.some(r=>r.developmentBest?.score);
          if(v5)s.pool=breedingPool([...selected,...s.pool],input.attempts);
          for(const row of shortlist(selected,dry?1:2)){
            await validate(row,dry?96:validationBlock);
            if(stopped())return;
          }
        }
        if(stopped())return;
        s.pending=[];
        s.round++;
        if(s.round%4===0 || exhausted){
          for(const row of s.finalists.slice(0,2))
            await validate(row,Math.min(VALIDATION_SAMPLES,row.validation.scores.length+validationBlock));
        }
        if(exhausted)break;
      }
      if(exhausted && !stopped())for(const row of s.finalists.slice())await validate(row,VALIDATION_SAMPLES);
    } finally {
      stream.return(undefined);
      publishNow(this.stopped?'stopped':'done',true);
      s.elapsed+=performance.now()-start;
    }
  }
}
