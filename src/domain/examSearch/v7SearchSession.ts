import actor from '@/assets/examModels/formation-v3.json';
import action from '@/assets/examModels/hand-v3.json';
import formation from '@/assets/examModels/formation-v7.json';
import policy from '@/assets/examModels/hand-v7.json';
import value from '@/assets/examModels/value-v7.json';
import {focus9,revision9,alternative9} from './v9Focus';
import {yieldToHost} from '@/utils/yieldToHost';
import {formationV3Key,formationV3Policy,type FormationV3Step} from './formationV3';
import {formationRandom} from './learnedFormation';
import {candidateSatisfiesConstraints,cardVariants,challengeVariants,withPolicy,withPlan,jointSpellCandidates} from './variants';
import {buildTasksAsync,generateCandidatesAsync,type Catalog,type GenerationTask} from './candidateGenerator';
import {emptySamples,searchDisplayInput,type SearchResult,type BattleEngine,type Candidate,type SearchInput,type SearchProgress} from './types';
import {displayProgress,expectedBestScore,rankForDisplay} from './statistics';
import type {SessionCheckpoint} from './scheduler';
import {breedingPool,v5Proposals} from './v5Proposals';
import {updateFormation,pairedChanges,finishDefence} from './v6Proposals';
import {changeEquipment} from './v4Proposals';
import {v7Hand} from './v7Hand';
import {groupSearch9} from './v9GroupSearch';
import {partnerMoves9} from './v9Partners';
import {equipment9} from './v9Sequence';
import {burstOptions9} from './v9AttackRange';
import {duoTeams9} from './v9Duos';
import {relay9} from './v9Relay';
import {boostedTeams9} from './v9Boosts';
import {chainTeams9,reciprocalTeams9,openingRoles9} from './v9Chains';
import {exchange9} from './v9Exchange';
import {crossAttackTeams9} from './v9Cross';
import {favorableDraws9} from './v9Sieve';
import {unlockTeams9,immuneStrike9} from './v9Unlock';
import {groupProposals9} from './v9Groups';
import {rehearse9} from './v9Consensus';
import {canonicalFormation} from './v9Identity';
import {canTrain9,hasTraining9,searchTraining9,trainingFinalists9} from './v9Training';
import {v7Value} from './v7Value';
import {v7Formation,type V7Neighborhood} from './v7Formation';
import {defenceMoves,defenceProposals} from './v8Defence';
import {basicMoves,basicProposals} from './v8Basic';
import {attackProposals} from './v8Attack';
import {attackMoves} from './v8AttackMoves';
import {defenceOrders} from './v8Timing';
import {lateDefenceOrders} from './v8LateDefence';
import {attackOrders,hasAttackBridge} from './v8AttackOrders';
import {attackRescue} from './v8AttackRescue';
import {ordinaryDefenceMoves,ordinaryDefenceSeeds} from './v8OrdinaryDefence';

const revision=[revision9,actor.stamp,action.stamp,formation.stamp,policy.stamp,value.stamp].join('/');
export {canonicalFormation} from './v9Identity';
const identity=(c:Candidate)=>canonicalFormation(c).id;
const lineup=(c:Candidate)=>JSON.stringify(c.cards.map(t=>[t.name,t.support]).sort());
const makeRow=(candidate:Candidate):SearchResult=>({candidate,development:emptySamples(),validation:emptySamples(),validationTarget:0});
const avgFitness=(r:SearchResult)=>(r.development.fitnessSum??0)/Math.max(1,r.development.scores.length);
function shortlist(rows:SearchResult[],n:number,attempts:number,stable=false){
  return rows.map(row=>{
    const x=row.development;
    const top=expectedBestScore(x,Math.min(attempts,Math.ceil(x.scores.length*(stable?.62:1.55))));
    return {row,score:top+(stable?0:.08)*(row.developmentBest?.score??0),fitness:avgFitness(row)};
  }).sort((a,b)=>b.score-a.score||b.fitness-a.fitness).slice(0,n).map(x=>x.row);
}

/** Short fixed-deadline mode. Priors allocate battles but are never shown as scores.
 * Newly validated teams replace an incumbent only after complete validation batches.
 */
export class V7SearchSession {
  readonly input:SearchInput;
  private readonly s:SessionCheckpoint;
  private stopped=false;
  private refine?:string;
  private migrant?: Candidate;
  private contender?: Candidate;
  constructor(input:SearchInput,private readonly catalog:Catalog,private readonly engine:BattleEngine,
      nonce:string,saved?:SessionCheckpoint,private readonly lane=0){
    if(saved&&(saved.searchMode!=='v7'||saved.experimentVersion!==revision))throw Error('Search model changed. Start a new search.');
    this.input=searchDisplayInput(input,'v7');
    this.s=saved??{searchMode:'v7',experimentVersion:revision,nonce,cursor:0,seen:[],pool:[],pending:[],finalists:[],
      trialSerial:0,round:0,elapsed:0,generatedCount:0,evaluatedCount:0};
  }
  // Validation is copy-on-write. Once published, a result never changes.
  // Reuse its exact metrics for selection and subsequent progress messages.
  private readonly summaries=new WeakMap<SearchResult,SearchResult>();
  private summary(row:SearchResult){
    const old=this.summaries.get(row);
    if(old)return old;
    const {target,attempts,desiredProbability,displayGoal}=this.input;
    const compact=displayProgress({phase:'validate',generated:0,evaluated:0,tasksDone:0,tasksTotal:0,
      elapsedMs:0,results:[row]},target,attempts,desiredProbability,displayGoal).results[0];
    this.summaries.set(row,compact);
    return compact;
  }
  compact(progress:SearchProgress):SearchProgress{
    return {...progress,results:progress.results.map(row=>this.summary(row))};
  }
  checkpoint():SessionCheckpoint{return {...this.s};}
  share(candidate:Candidate,confirm=false){
    if(confirm)this.contender=candidate;
    else this.migrant=candidate;
  }
  refineValidation(id:string){this.refine=id;}
  stop(){this.stopped=true;}
  async run(ms:number,publish:(progress:SearchProgress)=>void){
    const {s,input,catalog,engine,lane}=this;
    const start=performance.now(),deadline=start+ms;
    const training=canTrain9(input,catalog);
    // Search the current roster first, then spend part of the same time
    // allowance on legal growth and hand variations. Resume retains both.
    const allocate=training && this.refine===undefined;
    let comparingTraining=training && !allocate;
    const end=allocate ? start+ms*(lane%2 ? .48 : .64) : deadline;
    const retained=allocate ? s.finalists.filter(r=>hasTraining9(r.candidate)) : [];
    if(retained.length)s.finalists=s.finalists.filter(r=>!hasTraining9(r.candidate));
    const rank=(entries:SearchResult[])=>input.displayGoal==='expected'
      ?rankForDisplay(entries.map(t=>this.summary(t)),input).map(t=>entries.find(e=>e.candidate.id===t.candidate.id)!)
      :rankForDisplay(entries,input);
    const combine=()=>retained.length
      ?trainingFinalists9(rank([...s.finalists,...retained])):s.finalists;
    this.stopped=false;
    let boundary=end;
    const stop=()=>this.stopped||performance.now()>=boundary;
    const seen=new Set(s.seen);
    const kind=input.preset.kind,bs=kind==='BASIC',df=kind==='DEFENCE';
    const guestDefence=df&&input.supports.length>0;
    const guestAttack=!df&&!bs&&input.supports.length>0;
    const ordinaryAttack=!df&&!bs&&!guestAttack;
    const attempts=input.attempts;
    const nonce=s.nonce+'/v7/'+s.trialSerial;
    let last=start;
    const pause=async()=>{
      if(performance.now()-last>=10){
        await yieldToHost();
        last=performance.now();
      }
    };
    const emit=(phase:SearchProgress['phase'])=>publish({phase,generated:s.generatedCount??0,evaluated:s.evaluatedCount??0,
      tasksDone:s.cursor,tasksTotal:0,elapsedMs:s.elapsed+performance.now()-start,results:combine()});
    // Atomic validation top-ups often revisit the same immutable candidate.
    // The host resets trial state for every seed. Retain only the deck cache.
    let prepared:Candidate|undefined;
    const prepare=async(candidate:Candidate)=>{
      if(prepared===candidate)return;
      await engine.prepare(input,candidate);
      prepared=candidate;
    };
    const draw=async(r:SearchResult,phase:'development'|'validation',target:number,countNew=true)=>{
      const sample=r[phase];
      if(sample.scores.length>=target)return true;
      if(stop())return false;
      const fresh=!sample.scores.length;
      await prepare(r.candidate);
      while(sample.scores.length<target){
        if(stop())return false;
        const serial=s.trialSerial++;
        const seed=phase==='development'?nonce+'/screen/'+s.round+'/'+sample.scores.length:nonce+'/check/'+serial;
        const t=engine.trial(seed,r.candidate.policy);
        const score=t.retired||!Number.isFinite(t.score)?0:Math.max(0,t.score);
        sample.scores.push(score);sample.retired+=Number(t.retired);sample.turns+=t.finishTurn;
        sample.fitnessSum=(sample.fitnessSum??0)+(t.fitness??score);
        const prop=phase==='development'?'developmentBest':'validationBest';
        if(!r[prop]||score>r[prop]!.score)r[prop]={score,seed,...(t.enemyDefeated?{finishTurn:t.finishTurn}:{})};
        if(performance.now()-last>=10)await pause();
      }
      if(countNew&&phase==='development'&&fresh){s.cursor++;s.evaluatedCount=s.cursor;}
      return true;
    };
    // Work on a private copy so cancellation cannot partially rewrite a displayed estimate.
    const verify=async(row:SearchResult,n:number,exact=false)=>{
      if(row.validation.scores.length>=n)return;
      const r={...row,validation:{...row.validation,scores:row.validation.scores.slice()},validationTarget:n};
      if(!exact&&s.finalists[0]?.validation.scores.length>=320&&row.validation.scores.length===0){
        if(!await draw(r,'validation',72))return;
        const best=input.displayGoal==='expected'?this.summary(s.finalists[0]).validationSummary!.displayValue!:
          expectedBestScore(s.finalists[0].validation,attempts);
        if((r.validationBest?.score??0)<best*.96&&(r.developmentBest?.score??0)<best*.99)return;
      }
      if(!await draw(r,'validation',n))return;
      if(guestAttack&&n===32&&r.validationBest?.score){
        // A rescue probe is a screening decision. A late single success
        // must not displace another worker's fully validated recommendation.
        r.validationTarget=768;
        if(!await draw(r,'validation',768))return;
      }
      if(!exact&&n>=320&&n<768&&r.validationBest?.score&&r.validation.scores.filter(x=>x>0).length<=5){
        r.validationTarget=768;
        if(!await draw(r,'validation',768))return;
      }
      // A single lucky knockout in a short sample is worth a whole attack.
      // Confirm near-leaders on additional, unused draws before publication.
      if(!exact&&ordinaryAttack&&r.validation.scores.length>=320&&r.validation.scores.length<800&&r.validationBest?.score){
        const prior=s.finalists[0];
        const control=prior?this.summary(prior).validationSummary?.displayValue:undefined;
        if(control===undefined||r.validationBest.score>=control-12){
          r.validationTarget=800;
          if(!await draw(r,'validation',800))return;
        }
      }
      const entries=[r,...s.finalists.filter(t=>t.candidate.id!==r.candidate.id)];
      const ranked=rank(entries);
      const counts=new Map<string,number>();
      s.finalists=comparingTraining ? trainingFinalists9(ranked) : ranked.filter(t=>{
        const k=lineup(t.candidate);
        counts.set(k,(counts.get(k)??0)+1);
        return counts.get(k)!<=2;
      }).slice(0,8);
      emit('validate');
    };
    const ids=challengeVariants(input),rng=formationRandom(nonce);
    const base=(actor.models as Record<string,number[]>)[formationV3Key(input)];
    const memory=s.adaptiveActor??={offset:base.map(()=>0),updates:0,tasks:0,round:-1};
    const neighborhood:V7Neighborhood={};
    const teacher=v7Formation(input,catalog,nonce,stop,neighborhood);
    let models:ReturnType<typeof formationV3Policy>|undefined,using=-1;
    let tasks:GenerationTask[]|undefined;
    const excluded=new Set(input.excludedSupportNames);
    const scoped={...input,budget:0,additionalLevelCap:0,seedTeams:[],supports:input.supports.filter(c=>!excluded.has(c.name))};
    const local=v5Proposals(scoped,catalog,nonce,stop);
    const pairs=pairedChanges(scoped,catalog,stop);
    const finish=df?finishDefence(scoped,catalog,stop):undefined;
    const swap=df&&lane>=2?defenceMoves(scoped,catalog,stop)
      :lane<3?undefined:bs?basicMoves(scoped,catalog,stop):attackMoves(scoped,catalog,stop);
    const ownLane=lane%2===0;
    const ordinaryPairs=df&&!guestDefence&&lane===3;
    const partners=lane===4&&!df&&!bs?partnerMoves9(scoped,catalog,stop):undefined;
    const gear=partners&&ordinaryAttack?equipment9(scoped,catalog,stop):undefined;
    const rotations=partners?burstOptions9(scoped,catalog,stop):undefined;
    const exchange=guestAttack&&partners?exchange9(scoped,catalog,stop):undefined;
    const elastic=guestAttack&&lane===2?groupProposals9(scoped,catalog,stop,[4,5]):undefined;
    const triples=bs&&lane===2?relay9(scoped,catalog,stop):undefined;
    const chains=bs&&lane===4?chainTeams9(scoped,catalog,stop):undefined;
    const matchedOpenings:Candidate[]=[];
    const combinations=bs&&lane===2?duoTeams9(scoped,catalog,stop):undefined;
    let defensiveStarts:Candidate[]=[];
    const specialist=lane===2||lane===3
      ?df?defenceProposals(scoped,catalog,nonce,stop,lane-2)
        :bs?basicProposals(scoped,catalog,nonce,stop,lane-2)
          :attackProposals(scoped,catalog,nonce,stop,lane-2)
      :undefined;
    // Keep two independent searches. Two specialist workers construct teams
    // from the exam's objectives. Remaining workers refine migrating leaders.
    const reserve=lane===5?Math.min(guestAttack?3560:2960,ms*(guestAttack?.36:.3)):
      guestAttack?Math.min(3200,ms*.28):Math.min(2350,ms*(bs?.23:ordinaryAttack?.22:.19));
    const closing=()=>performance.now()>=end-reserve;
    // A run can contain thousands of zero-score retirements. Two workers
    // use the best development near misses as parents and reserve time for
    // confirming one of them. Keep the independent lanes searching.
    const rescue=guestAttack&&lane>=4;
    let linked:Candidate[]=[];
    const testedHands=new Set<string>();
    const legal=(c:Candidate)=>!hasTraining9(c)&&candidateSatisfiesConstraints(scoped,c,catalog);
    const closeCall=()=>s.pool.find(r=>r.development.scores.length>=32&&legal(r.candidate)&&
      !s.finalists.some(other=>other.candidate.id===r.candidate.id&&other.validation.scores.length>=768));
    const normalized=new WeakMap<Candidate,Candidate>();
    const normalize=(c:Candidate)=>{
      let out=normalized.get(c);
      if(!out){out=canonicalFormation(c);normalized.set(c,out);}
      return out;
    };
    const fresh=(c:Candidate)=>!seen.has(normalize(c).id)&&legal(c);
    const accept=(proposal:Candidate)=>{
      const c=normalize(proposal);
      seen.add(c.id);
      s.generatedCount=(s.generatedCount??0)+1;
      return makeRow(c);
    };
    const choose=(c:Candidate)=>withPolicy(c,v7Hand(input,catalog,c)[0]??c.policy);
    try{
      if(this.refine!==undefined){
        const r=s.finalists.find(t=>t.candidate.id===this.refine);
        if(!r)throw Error('Candidate is no longer available.');
        this.refine=undefined;
        const target=Math.max(32768,r.validation.scores.length+2048);
        for(let n=r.validation.scores.length;n<target&&!stop();n+=512){
          const current=s.finalists.find(t=>t.candidate.id===r.candidate.id);
          if(!current)break;
          await verify(current,Math.min(target,n+512),true);
        }
        return;
      }
      let idle=0,previousLeader:Candidate|undefined;
      const focus=lane===0||lane===1||lane===5;
      if(focus){
        const search=lane===1?groupSearch9:focus9;
        await search({input:scoped,catalog,lane,nonce,s,engine,prepare,draw,verify,stop,pause,fresh,accept,
          take:()=>{
            const incoming=this.migrant;
            this.migrant=undefined;
            if(!incoming||!legal(incoming))return;
            previousLeader=incoming;
            return incoming;
          },
          reserve:()=>{boundary=end-reserve;},
        });
      }
      rounds: while((!focus||!s.finalists.length)&&!stop()&&idle<6){
        // An early displayed team can clear just once in 20 or 32 draws.
        // Resolve that provisional score before any further screening.
        const prior=s.finalists[0];
        if(guestAttack&&prior?.validationBest?.score&&prior.validation.scores.length<320){
          await verify(prior,320);
          if(stop())break;
        }
        if((s.finalists[0]?.validationBest?.score&&s.finalists[0].validation.scores.length>=320)
            ||(rescue&&closeCall()))
          boundary=end-reserve;
        const round=s.round;
        const variant=ids.length>1&&round%4===3?1+Math.floor(round/4)%(ids.length-1):0;
        const samples=new Map<string,FormationV3Step[]>();
        const batch:SearchResult[]=[];
        const offer=(proposal:Candidate)=>{
          if(stop())return false;
          const c=proposal;
          if(!fresh(c))return false;
          batch.push(accept(c));return true;
        };
        const specialize=(n:number)=>{
          if(!specialist)return;
          for(let i=0;i<n&&!stop();i++){
            const next=specialist.next();
            if(next.done)break;
            offer(next.value);
          }
        };
        const policySample=(num:number,temp:number)=>{
          if(!models||using!==variant){
            using=variant;models=formationV3Policy(input,catalog,ids[variant],stop);
          }
          const weights=base.map((w,i)=>w+memory.offset[i]);
          for(let i=0;i<num&&!stop();i++){
            const trace:FormationV3Step[]=[];
            const proposal=models.sample(weights,rng,temp*(.7+.26*(i%4)),(i+round+lane)%2===0,trace);
            if(!proposal)continue;
            const c=choose(proposal);
            if(offer(c)&&temp)samples.set(batch[batch.length-1].candidate.id,trace);
          }
        };
        const propose=(limit:number,take:number)=>{
          const options:Candidate[]=[];
          for(let i=0;i<limit&&!stop();i++){
            const next=teacher.next();
            if(next.done)break;
            const c=choose(next.value);
            if(fresh(c))options.push(c);
          }
          if(take>=options.length){options.forEach(offer);return;}
          const ranked=options.map((c,i)=>{
            const pred=v7Value(input,catalog,c);
            return {c,i,score:pred.score+pred.uncertainty*.12+(bs?0:3600*pred.probability)};
          }).sort((a,b)=>b.score-a.score);
          for(let i=0;i<Math.ceil(take*.7);i++)offer(ranked[i].c);
          const left=options.filter(fresh);
          for(let i=0;i<Math.floor(take*.3)&&left.length;i++)offer(left.splice(Math.floor(rng()*left.length),1)[0]);
        };
        if(!round){
          let survival=false;
          if(guestAttack&&lane===4){
            // Low-damage teams can survive the final enemy action without
            // ever scoring a KO. Dedicate one opening to this possibility.
            for(const seed of attackRescue(scoped,catalog,stop,0)){
              if(offer(seed))survival=true;
              if(batch.length===2)break;
            }
          }
          // Include one ordinary search opening. The support beam sometimes
          // chooses a different family of teams very early in every lane.
          if(guestDefence&&lane===4){
            const first=(await buildTasksAsync(scoped,catalog,stop))?.find(t=>!t.cost);
            if(first&&!stop()){
              const options=await generateCandidatesAsync(scoped,first,catalog,stop);
              for(const c of options??[])if(offer(c))break;
            }
          }
          const referenceOpening=guestDefence&&lane===4&&batch.length>0;
          if(ordinaryPairs){
            defensiveStarts=ordinaryDefenceSeeds(scoped,catalog,stop).slice(0,3);
            if(defensiveStarts.length)offer(defensiveStarts[0]);
          }
          if(!batch.length)specialize(1);
          if(!batch.length){
            if(lane===4)policySample(2,.35);
            else if(lane===5)propose(7,1);
            else if(lane%2===0)policySample(1,0);else propose(1,1);
          }
          if(!batch.length)policySample(2,0);
          if(!batch.length)propose(5,1);
          if(batch.length){
            await verify(batch[0],20,true);
            // The first attack specialist seed is expensive to rediscover.
            // A very low clear rate can easily yield twenty straight zeros.
            if(((guestAttack&&specialist)||survival||referenceOpening||defensiveStarts.length)&&s.finalists[0])
              await verify(s.finalists[0],survival?768:320);
            if(survival&&batch.length>1&&!stop()){
              const first=s.finalists[0]?.validation.scores??[];
              if(first.length>=320&&first.slice(0,320).filter(x=>x>0).length<=2)
                await verify(batch[1],768,true);
            }
            if(referenceOpening&&!stop()){
              const seed=makeRow(batch[0].candidate);
              if(await draw(seed,'development',88)&&seed.developmentBest?.score&&!stop()){
                const t=engine.trial(seed.developmentBest.seed,seed.candidate.policy,false,true);
                if(t.plan?.length&&offer(withPlan(seed.candidate,t.plan,'turn')))
                  await verify(batch[batch.length-1],480,true);
              }
            }
            s.round++;continue;
          }
        }
        if(closing()&&s.finalists[0]?.validation.scores.length>=320)break;
        if(ordinaryPairs&&round===1)defensiveStarts.slice(1).forEach(offer);
        const strongOpenings=new Set<string>();
        const mark=(c:Candidate)=>{
          if(offer(c))strongOpenings.add(batch[batch.length-1].candidate.id);
        };
        // One worker starts from a pair of full-strength owned anchors in
        // addition to the learned and specialist seeds. Keep all generation
        // and follow-up screens inside this worker's existing time budget.
        if(lane===2&&!bs&&!df&&round===1){
          const anchors=await buildTasksAsync(scoped,catalog,stop,2);
          for(const t of anchors?.filter(t=>!t.cost).slice(0,2)??[]){
            if(stop())break rounds;
            const next=await generateCandidatesAsync(scoped,t,catalog,stop);
            for(const [index,c] of (next??[]).slice(0,guestAttack?11:7).entries()){
              mark(withPolicy(c,'effects-duo'));
              if(index<2)mark(withPolicy(c,ordinaryAttack?'learned-hand-v9-surge':'learned-hand-v9-guard'));
            }
          }
        }
        if(elastic&&round>=2&&round<=3){
          // In a mixed attack exam, high burst and surviving the next
          // action can favour entirely different character sets.
          for(let i=0;i<14&&!stop();i++){
            const x=elastic.next();
            if(x.done)break;
            mark(x.value);
            if(i%2===0)mark(withPolicy(x.value,'learned-hand-v9-guard'));
          }
        }
        if(chains&&round===3&&!input.supports.length){
          // A one-slot mutation does not necessarily find both an
          // enabler and a compatible double setup before the last DUO.
          for(const c of boostedTeams9(scoped,catalog,stop,5)){
            mark(c);
            mark(withPlan(withPolicy(c,'effects-tail'),c.preferredPlan!,'priority'));
            mark(withPlan(withPolicy(c,'effects-finish-4'),c.preferredPlan!,'flexible'));
          }
        }
        if(chains&&round===3&&input.supports.length){
          // Under early damage suppression, reassign the borrowed slot.
          // Otherwise keep five-DUO teams eligible even if an enabler is
          // low-level. A short screen can miss their route entirely.
          const roles=openingRoles9(scoped,catalog,stop,matchedOpenings,7);
          for(const c of roles.length?roles:reciprocalTeams9(scoped,catalog,stop,7)){
            mark(c);
            if(batch.length===1)mark(withPolicy(c,'learned-hand-v9'));
          }
          if(batch.length){
            for(const row of batch)if(!await draw(row,'development',118))break rounds;
            const best=shortlist(batch,3,attempts);
            for(const row of best)if(!await draw(row,'development',260))break rounds;
            for(const row of shortlist(best,2,attempts)){
              if(!row.developmentBest?.score||stop())break;
              await verify(row,576);
            }
            s.pool=breedingPool([...best,...s.pool],attempts);
            s.round++;
            continue;
          }
        }
        if(chains&&round<=2){
          for(let index=0;index<9&&!stop();index++){
            const next=chains.next();
            if(next.done)break;
            const c=next.value;
            matchedOpenings.push(c);
            mark(c);
            mark(withPlan(withPolicy(c,'effects-tail'),c.preferredPlan!,'flexible'));
            if(index<4)mark(withPolicy(c,'learned-hand-v9'));
          }
        }
        if(triples&&(round===1||round===3)){
          for(let index=0;index<7&&!stop();index++){
            const next=triples.next();
            if(next.done)break;
            const c=next.value;
            mark(c);
            mark(withPlan(withPolicy(c,'effects-tail'),c.preferredPlan!,'flexible'));
            if(index<3)mark(withPolicy(c,'learned-hand-v9'));
          }
        }
        if(combinations&&round<=5&&!strongOpenings.size){
          // Match a chosen closer with a legal DUO chain and its opening.
          // A separate worker still supplies unrestricted BASIC formations.
          for(let index=0;index<8&&!stop();index++){
            const next=combinations.next();
            if(next.done)break;
            const c=next.value;
            mark(c);
            mark(withPlan(withPolicy(c,index%2?'effects-tail':'learned-hand-v9-aim'),c.preferredPlan!,'flexible'));
            if(index<4)mark(withPolicy(c,'learned-hand-v9'));
          }
        }
        specialize(df?10:bs?strongOpenings.size?7:22:strongOpenings.size?5:12);
        const dedicated=batch.length>0;
        if(df&&dedicated&&round<=2){
          const seeds=batch.map(row=>row.candidate);
          if(round===1&&s.finalists[0])seeds.unshift(s.finalists[0].candidate);
          for(const c of seeds.slice(0,lane===3?10:5)){
            if(lane===3)offer(alternative9(c,kind,guestDefence));
            const orders=defenceOrders(c,catalog,rng,scoped);
            for(const m of orders.slice(0,lane===3?3:2))offer(m);
          }
        }
        const parent=this.migrant;
        this.migrant=undefined;
        if(parent&&legal(parent))previousLeader=parent;
        const promising=strongOpenings;
        if(partners&&parent&&legal(parent)){
          const key='peer:'+lineup(parent);
          if(!testedHands.has(key)){
            testedHands.add(key);
            const alternatives=partners(parent,0,guestAttack?9:7);
            let anchor:Candidate|undefined;
            if(exchange)for(const mode of [0,2,1]){
              for(const [slot,c] of exchange(parent,mode,mode===1?3:5).entries()){
                if(offer(c)&&mode===0&&!anchor)anchor=c;
                if(slot<4&&mode!==1)offer(withPolicy(c,'learned-hand-v9-guard'));
                if(slot<2&&(mode===0||mode===2))offer(withPolicy(c,'learned-hand-v9-flow'));
              }
            }
            if(rotations)for(const [slot,entry] of rotations(parent,ordinaryAttack?4:12).entries()){
              const raw=entry.candidate;
              offer(raw);
              if(ordinaryAttack){
                offer(withPolicy(raw,'learned-hand-v9-surge'));
                if(slot<2){
                  offer(withPolicy(raw,'learned-hand-v9-flow'));
                  offer(withPlan(withPolicy(raw,'learned-hand-v9-aim'),entry.proposal.preferredPlan!,'turn'));
                }
              }else if(slot<3||slot%4===3){
                offer(withPolicy(raw,slot?'learned-hand-v9-flow':'learned-hand-v9-tail'));
                if(slot>0)offer(withPlan(withPolicy(raw,'learned-hand-v9-surge'),entry.proposal.preferredPlan!,'turn'));
              }
            }
            if(gear)for(const {raw,proposal} of gear(parent).slice(0,3)){
              offer(withPolicy(raw,'learned-hand-v9-aim'));
              offer(withPlan(withPolicy(raw,'learned-hand-v9-tail'),proposal.preferredPlan!,'turn'));
            }
            for(const [i,c] of [parent,...alternatives].entries()){
              if(stop())break rounds;
              if(guestAttack){
                offer(withPolicy(c,'effects-duo'));
                if(i<5)offer(withPolicy(c,i%2?'learned-hand-v9-tail':'learned-hand-v9-guard'));
                if(i<3)offer(withPolicy(c,'learned-hand-v9-save'));
              }else{
                offer(withPolicy(c,'learned-hand-v9-aim'));
                if(i<4)offer(withPolicy(c,'learned-hand-v9-tail'));
                if(i<2)offer(withPolicy(c,'effects-duo'));
              }
            }
            if(guestAttack){
              for(const p of ['learned-hand-v9-guard','learned-hand-v9-flow','learned-hand-v9-surge'] as const)
                offer(withPolicy(parent,p));
            }
            if(batch.length){
              let order:SearchResult[];
              if(guestAttack&&attempts>=300&&batch.length>=14){
                order=(await favorableDraws9(parent,batch,anchor,{s,nonce,engine,prepare,stop,pause,draw})).slice(0,3);
                if(!order.length)break rounds;
              }else{
                for(const row of batch)if(!await draw(row,'development',guestAttack?40:34))break rounds;
                const pool=shortlist(batch,6,attempts);
                for(const row of pool)if(!await draw(row,'development',guestAttack?140:110))break rounds;
                order=shortlist(pool,3,attempts);
              }
              s.pool=breedingPool([...order,...s.pool],attempts);
              for(const row of order.slice(0,2)){
                if(!row.developmentBest?.score||stop())break;
                await verify(row,guestAttack?1024:896);
              }
              s.round++;
              continue;
            }
          }
        }
        if(swap&&round>=1){
          const near=rescue&&!s.finalists[0]?.validationBest?.score&&!parent?closeCall():undefined;
          const seed=near?.candidate??(previousLeader&&(parent||round%2===lane%2)?previousLeader:s.finalists[0]?.candidate);
          if(seed&&(parent||round>1)){
            const moves=swap(seed,round+lane);
            for(const c of bs?moves.slice(0,8):moves){
              if(offer(c)&&promising.size<(ordinaryAttack?4:2))promising.add(batch[batch.length-1].candidate.id);
              if(guestDefence&&lane===5&&c.policy!=='effects')offer(withPolicy(c,'effects'));
            }
          }
        }
        if(parent&&legal(parent)){
          if(lane===3||lane===4){
            const other=alternative9(parent,kind,input.supports.length>0);
            if(offer(other))promising.add(batch[batch.length-1].candidate.id);
          }
          if(guestAttack&&lane===3){
            for(const p of ['learned-hand-v9-guard','learned-hand-v9-tail','learned-hand-v9-flow','learned-hand-v9-surge'] as const)
              if(offer(withPolicy(parent,p)))promising.add(batch[batch.length-1].candidate.id);
          }
          if(guestDefence&&lane===3){
            for(const p of ['learned-hand-v9-guard','learned-hand-v9','learned-hand-v9-push','learned-hand-v9-rush','learned-hand-v9-cover','learned-hand-v9-window'] as const)
              if(offer(withPolicy(parent,p)))promising.add(batch[batch.length-1].candidate.id);
          }
          if(df&&lane===5){
            offer(withPolicy(parent,'effects'));
            defenceOrders(parent,catalog,rng,scoped).forEach(offer);
          }
          if(lane===3||lane===5) {
            for(const m of v7Hand(input,catalog,parent))if(m!==parent.policy)offer(withPolicy(parent,m));
            for(const c of changeEquipment(parent,catalog))offer(c);
            if(parent.preferredPlan)for(const mode of ['turn','priority','flexible'] as const){
              if(mode==='flexible'&&!bs)continue;
              if(mode!==parent.preferredPlanMode)offer(withPlan(parent,parent.preferredPlan,mode));
            }
          }
          if(lane===4&&!guestDefence){
            pairs(parent,round+lane,c=>offer(choose(c)),parent.policy);
            neighborhood.improve?.(parent,round+lane,c=>offer(choose(c)));
          }
          if(lane===5){
            const ranks=jointSpellCandidates(input,parent,catalog).filter(fresh)
              .map(c=>({c,x:v7Value(input,catalog,c).score})).sort((a,b)=>b.x-a.x);
            for(const x of ranks.slice(0,6))offer(x.c);
          }
        }
        const refining=!!swap&&lane>=(df?4:5)&&batch.length>5;
        if(!dedicated&&!refining&&!ownLane&&round===1)policySample(2,0);
        if(!dedicated&&!refining&&((!ownLane&&round===1)||(ownLane&&round===2))){
          linked=neighborhood.linked?.(ownLane?1:0)??[];
          await pause();
        }
        const includeLinks=linked.length>0;
        if(includeLinks){
          for(const c of linked.splice(0,16)){
            offer(choose(c));
            // A DUO chain can score well yet rarely finish. Test a second
            // loadout before discarding the entire team on a handful of draws.
            if(!bs){
              const cards=c.cards.map(card=>{
                const raw=catalog[card.name];
                if(raw.rare!=='SSR'||!c.cards.some(t=>t!==card&&catalog[t.name].chara===raw.duo))return card;
                if(!df&&!String(raw.magic3pow).includes('3連'))return card;
                if(df&&!card.selectedMagic.includes(2)&&ownLane)return card;
                if(df&&!String(raw.magic1pow).includes('連')&&ownLane)return card;
                return cardVariants(card,raw.rare,card.support).find(t=>t.selectedMagic.join()==='2,3')??card;
              });
              offer(choose({...c,cards}));
            }
          }
        }
        if(!dedicated&&!refining){
          if(ownLane&&round===1)propose(16,9);
          if(!ownLane||round>1)propose(round===1?20:32,includeLinks?5:10);
          if(ownLane||round%3===1)policySample(round<2?6:9,round%2===0?.48:.86);
        }
        await pause();
        if(stop())break;
        const home=s.finalists[0]?.candidate;
        if(home&&round>=2){
          if(bs){
            for(const m of v7Hand(input,catalog,home).slice(0,4))
              offer(withPolicy(home,m));
          }
          for(const c of changeEquipment(home,catalog))offer(c);
          if(round<=3||round%3===0){
            const spells=jointSpellCandidates(input,home,catalog).filter(fresh);
            const variants=spells.map(c=>({c,value:v7Value(input,catalog,c).score})).sort((a,b)=>b.value-a.value);
            for(const {c} of variants.slice(0,5))offer(c);
          }
          if(!ownLane||round%3===0){
            const parent=s.finalists[round%3===0&&s.finalists.length>1?1:0].candidate;
            neighborhood.improve?.(parent,round,c=>offer(choose(c)));
          }
          if(!refining&&!dedicated&&(ownLane||round>=4)){
            local(round,s.finalists,s.pool,c=>offer(choose(c)));
            const parent=s.finalists[round%4===0&&s.finalists.length>1?1:0].candidate;
            if(ownLane)pairs(parent,round,c=>offer(choose(c)),parent.policy);
            if(finish&&round<=4)finish(parent,offer);
          }
        }
        if((!refining&&!dedicated&&ownLane&&round>=3&&round<=5&&!guestDefence)||!batch.length){
          if(!tasks){
            tasks=await buildTasksAsync(scoped,catalog,stop);
            if(tasks?.length){
              const early=[tasks[0],tasks.find(t=>t.duoChain),tasks.find(t=>t.requiredCharacters?.length),
                tasks.find(t=>t.supportAnchor)].filter((t):t is GenerationTask=>!!t);
              tasks=[...new Set([...early,...tasks])];
            }
          }
          if(tasks&&!stop()){
            for(let i=0;i<1&&memory.tasks<tasks.length&&!stop();i++){
              const t=tasks[memory.tasks++];
              const more=await generateCandidatesAsync(scoped,t,catalog,stop);
              const physical=new Set<string>();
              for(const c of more??[]){
                const key=lineup(c);
                if(physical.has(key))continue;
                if(offer(choose(c))){
                  physical.add(key);
                  if(physical.size>=7)break;
                }
              }
            }
          }
        }
        await pause();
        if(!batch.length){idle++;s.round++;continue;}
        idle=0;
        const first=bs?4:df?dedicated&&round===1?14:guestDefence&&lane<2?4:6:includeLinks||dedicated?14:8;
        for(const row of batch){
          const n=promising.has(row.candidate.id)?Math.max(first,bs&&lane===4?48:bs&&lane===2?36:ordinaryAttack?36:guestAttack&&lane===2?40:input.supports.length?20:10):first;
          if(!await draw(row,'development',n))break rounds;
        }
        const examples=batch.flatMap(r=>{
          const trace=samples.get(r.candidate.id);
          if(!trace)return [];
          const top=expectedBestScore(r.development,first);
          return [{trace,reward:top||.2*avgFitness(r)}];
        });
        if(updateFormation(memory.offset,examples))memory.updates++;
        const stable=!ownLane&&df&&!guestDefence;
        const top=shortlist(batch,Math.min(7,batch.length),attempts,stable);
        if(bs)for(const r of top.slice(0,2)){
          if(lane===4&&input.supports.length&&r.candidate.preferredPlan){
            const v=withPlan(withPolicy(r.candidate,'learned-hand-v9-aim'),r.candidate.preferredPlan,'flexible');
            if(offer(v))top.push(batch[batch.length-1]);
          }
          for(const m of v7Hand(input,catalog,r.candidate).slice(0,4)){
            const c=withPolicy(r.candidate,m);
            if(offer(c))top.push(batch[batch.length-1]);
          }
        }
        for(const row of top){
          const additional=(lane===2||bs&&lane===4)&&promising.has(row.candidate.id);
          const samples=additional&&bs?(lane===4?114:84):additional&&guestAttack?132:round===1?12:20;
          if(!await draw(row,'development',samples))break rounds;
        }
        if((guestDefence||guestAttack)&&!top.some(r=>r.developmentBest?.score)){
          // When all decks fail, validate promising near misses briefly and
          // spend the rest on additional combinations, not hundreds of zeros.
          s.pool=breedingPool([...top,...s.pool],input.attempts);
          for(const r of shortlist(top,guestAttack?4:3,attempts)){
            if(!await draw(r,'development',guestAttack?64:40))break rounds;
            if(r.developmentBest?.score)break;
          }
          if(!top.some(r=>r.developmentBest?.score)){
            if(!s.finalists[0]?.validationBest?.score){
              const near=shortlist(top,1,attempts)[0];
              await verify(near,32,true);
            }
            s.round++;
            continue;
          }
        }
        const leader=shortlist(top,1,attempts,stable)[0];
        if((df&&lane>=2||ordinaryAttack&&lane>=3)&&!stop()&&!closing()){
          // Mine play orders on development draws. Applying a template still
          // requires both spells to be visible in the actual hand.
          for(const seed of shortlist(top,lane===5?3:2,attempts)){
            if(!await draw(seed,'development',lane===5?64:36))break rounds;
            if(!seed.developmentBest?.score||seed.candidate.policy.startsWith('learned-hand'))continue;
            await prepare(seed.candidate);
            const t=engine.trial(seed.developmentBest.seed,seed.candidate.policy,false,true);
            if(!t.plan?.length)continue;
            const modes=lane===5?['priority','turn'] as const:ordinaryAttack?['turn'] as const:['priority'] as const;
            for(const mode of modes){
              if(!offer(withPlan(seed.candidate,t.plan,mode)))continue;
              const r=batch[batch.length-1];
              if(!await draw(r,'development',seed.development.scores.length))break rounds;
              top.push(r);
            }
          }
        }else if(leader.developmentBest?.score&&round>=2&&!stop()&&!leader.candidate.policy.startsWith('learned-hand')){
          await prepare(leader.candidate);
          const t=engine.trial(leader.developmentBest.seed,leader.candidate.policy,false,true);
          if(t.plan?.length){
            const c=withPlan(leader.candidate,t.plan,round%2===0?'turn':bs?'flexible':'priority');
            if(offer(c)){
              const r=batch[batch.length-1];
              if(!await draw(r,'development',20))break rounds;
              top.push(r);
            }
          }
        }
        s.pool=breedingPool([...top,...s.pool],input.attempts);
        const winners=shortlist(top,round%2===0||includeLinks||dedicated?2:1,attempts,stable);
        const dry=!winners[0].developmentBest?.score;
        for(const row of winners.slice(0,dry?1:2)){
          if(!dry&&!row.developmentBest?.score)continue;
          await verify(row,320);
          if(stop())break rounds;
          if(closing())break;
        }
        for(const row of s.finalists)if(row.validation.scores.length<320&&(!guestDefence||row.validationBest?.score))await verify(row,320);
        const best=s.finalists[0];
        if(bs&&best&&!stop()&&!closing()){
          const cards=best.candidate;
          const key=identity(withPolicy(cards,'effects-tail'));
          if(!testedHands.has(key)){
            testedHands.add(key);
            for(const m of ['effects-finish-5','effects-finish-4'] as const){
              const variant=withPolicy(cards,m);
              if(s.finalists.some(t=>identity(t.candidate)===identity(variant)))continue;
              const r=makeRow(variant);
              if(!await draw(r,'development',48))break rounds;
              if((r.developmentBest?.score??0)<(best.validationBest?.score??0)*.982)continue;
              await verify(r,320);
            }
          }
        }
        s.round++;
      }
      boundary=end;
      if(rescue&&!s.finalists[0]?.validationBest?.score&&!stop()){
        const near=closeCall();
        if(near){
          // Preserve the complete validation prefix when revisiting a row.
          const probe=s.finalists.find(r=>r.candidate.id===near.candidate.id)??near;
          await verify(probe,768,true);
        }
      }
      if(ordinaryAttack&&lane===3&&attempts>=300&&!stop()&&end-performance.now()>980){
        const lead=this.migrant??previousLeader;
        if(lead&&legal(lead)){
          const peers=s.finalists.filter(r=>r.validationBest?.score).map(r=>r.candidate);
          const combined=crossAttackTeams9(scoped,catalog,lead,peers,stop);
          // Do not require a rare early knockout in a small first screen.
          // Leave time for the incumbent and publish only complete batches.
          boundary=end-650;
          try{
            for(const c of combined){
              if(stop()||boundary-performance.now()<280)break;
              if(s.finalists.some(r=>r.candidate.id===c.id))continue;
              await verify(accept(c),1536,true);
            }
          }finally{boundary=end;}
        }
      }
      if(guestAttack&&lane===3&&!stop()&&end-performance.now()>1540&&attempts>=300){
        // Exchange candidates from the most recent leader. The main
        // exchange worker may have seen a different team several seconds
        // earlier. Leave time for this worker's usual final validation.
        const incoming=this.migrant??previousLeader;
        const base=incoming&&legal(incoming)?incoming:s.finalists[0]?.candidate;
        if(base){
          boundary=end-620;
          try{
            const proposals=unlockTeams9(scoped,catalog,stop)(base,8);
            const rows:SearchResult[]=[];
            if(proposals.length)s.round++;
            for(const [i,c] of proposals.entries()){
              const variants=i<4?[c,withPolicy(c,'learned-hand-v9-guard')]:[c];
              for(const option of variants){
                if(stop()||!fresh(option))continue;
                const r=accept(option);
                if(await draw(r,'development',56))rows.push(r);
              }
            }
            const top=shortlist(rows,3,attempts);
            for(const row of top)if(!await draw(row,'development',224))break;
            const best=shortlist(top,1,attempts)[0];
            if(best?.developmentBest?.score&&!stop())await verify(best,1024,true);
            if(!stop()&&boundary-performance.now()>310){
              const parents=[base,...s.finalists.filter(t=>t.validationBest?.score).slice(0,5).map(t=>t.candidate)];
              const extra=immuneStrike9(scoped,catalog,parents,stop);
              if(extra.length)s.round++;
              for(const option of extra){
                if(stop()||!fresh(option))continue;
                const r=accept(option);
                if(!await draw(r,'development',176))break;
                if(r.developmentBest?.score)await verify(r,1024,true);
              }
            }
          }finally{boundary=end;}
        }
      }
      if(df&&!guestDefence&&lane===2&&input.preset.enemyElement==='無'&&end-performance.now()>880){
        // A strong defensive lineup can be hidden by its opening policy.
        // Revisit two different validated decks from this worker even when
        // neither has yet become the global leader.
        const decks=new Set<string>(),probes:SearchResult[]=[];
        s.round++;
        for(const parent of s.finalists){
          if(stop()||decks.size>=2)break;
          const cards=parent.candidate;
          if(!parent.validationBest?.score||decks.has(lineup(cards)))continue;
          decks.add(lineup(cards));
          for(const p of ['learned-hand-v9-window','learned-hand-v9-guard','balanced'] as const){
            const c=withPolicy(cards,p);
            if(!fresh(c))continue;
            const r=accept(c);
            if(!await draw(r,'development',112))break;
            probes.push(r);
          }
        }
        for(const r of shortlist(probes,2,attempts)){
          if(stop()||end-performance.now()<550||!r.developmentBest?.score)break;
          await verify(r,800,true);
        }
      }
      if(lane===5&&!stop()&&end-performance.now()>880&&s.finalists.length){
        const incoming=this.migrant??previousLeader;
        const parent=incoming&&legal(incoming)?incoming:s.finalists[0].candidate;
        await rehearse9(parent,{input:scoped,nonce,engine,s,prepare,pause,stop,fresh,accept,draw,verify});
      }
      // A late finisher can miss every draw of the short first round. Give
      // one targeted counterproposal per worker a full batch from scratch.
      // No scores, seeds or private battle state migrate with the parent.
      const lateWorker=ordinaryAttack?lane===3||lane===4:df&&lane===(guestDefence?4:3);
      if(!stop()&&lateWorker&&end-performance.now()>370){
        const incoming=this.migrant??previousLeader;
        const home=s.finalists[0]?.candidate;
        const parent=incoming&&legal(incoming)?incoming:home;
        if(parent){
          let options:Candidate[];
          if(ordinaryAttack&&lane===4){
            // A card exchange can become competitive only if its new buff
            // and repeated DUO are considered together. Revisit a handful
            // of exchanges without relying on their original screen ranks.
            const moves=attackMoves(scoped,catalog,stop)(parent,0);
            const teams=new Set<string>();
            options=[];
            for(const m of moves){
              if(stop()||teams.size>=4)break;
              const key=lineup(m);
              if(key===lineup(parent)||teams.has(key)||!hasAttackBridge(m,catalog))continue;
              teams.add(key);
              options.push(...attackOrders(scoped,catalog,canonicalFormation(m),rng).slice(0,2));
            }
          }else if(ordinaryAttack){
            options=hasAttackBridge(parent,catalog)?attackOrders(scoped,catalog,parent,rng):[];
          }else if(!guestDefence){
            if(lane===3)options=ordinaryDefenceMoves(scoped,catalog,parent);
            else options=parent.preferredPlan?[withPolicy(parent,'effects-score')]:[];
          }else{
            options=lateDefenceOrders(scoped,catalog,parent);
            if(lane===4&&parent.policy!=='learned-hand-v9-rush'){
              const scored=withPolicy(parent,'learned-hand-v9-rush');
              options.unshift(parent.preferredPlan?withPlan(scored,parent.preferredPlan,parent.preferredPlanMode??'turn'):scored);
            }else if(lane===4&&!options.length&&swap){
              const change=swap(parent,0).find(c=>lineup(c)!==lineup(parent));
              if(change)options.push(change);
            }
          }
          // A screened team may be reconsidered once, but keep any existing
          // validation and never overwrite it with a smaller lucky sample.
          if(df&&!guestDefence)options=options.map(canonicalFormation);
          options=options.filter(c=>legal(c)&&!s.finalists.some(r=>identity(r.candidate)===identity(c)));
          if(options.length&&!stop()){
            const batch:SearchResult[]=[];
            for(const c of ordinaryAttack&&lane===4?options:[options[0]]){
              const row=accept(c);
              if(!await draw(row,'development',40))break;
              batch.push(row);
            }
            const probe=shortlist(batch,1,attempts)[0];
            if(probe&&!stop()){
              const contender=probe.developmentBest?.score??0;
              const high=s.finalists[0]?.validationBest?.score??0;
              if(ordinaryAttack)await verify(probe,1216,true);
              else if(contender>=.92*high){
                // Test the proposal against its own parent on common draws.
                // Use a fresh stream for validation, even when revisiting an
                // incumbent. This control is not a newly generated candidate.
                const control=makeRow(parent);
                const draws=320;
                if(await draw(control,'development',draws,false)&&await draw(probe,'development',draws)&&
                    expectedBestScore(probe.development,attempts)>expectedBestScore(control.development,attempts))
                  await verify(probe,960,true);
              }
            }
          }
        }
      }
      // Extra validation is separate from this island's own finalists. A
      // cross-check can have no successes and still changes the estimate.
      // Do not publish it as a competing second copy of the same candidate.
      const confirm=async(until:number)=>{
        const c=this.contender;
        if(!c||!legal(c)||stop()||performance.now()+50>=until)return;
        const rows=s.crossCheck9??=[];
        const prior=rows.find(r=>r.candidate.id===c.id);
        const r=prior??makeRow(c);
        boundary=Math.min(end,until);
        try{
          const limit=guestAttack?4608:3072;
          if(r.validation.scores.length<limit){
            await draw(r,'validation',limit);
            if(r.validation.scores.length){
              r.validationTarget=r.validation.scores.length;
              if(!prior)s.crossCheck9=[r,...rows].slice(0,3);
            }
          }
        }finally{boundary=end;}
      };
      const remaining=end-performance.now();
      if(lane<3&&remaining>450&&s.finalists[0]?.validation.scores.length>=320)
        await confirm(end-remaining*(bs?.705:.61));
      // Re-rank on fresh draws in small atomic batches. A lucky single
      // success should not lock out a more reliable runner-up at the deadline.
      while(!stop()&&s.finalists.length){
        const best=s.finalists[0];
        if(!best.validationBest?.score)break;
        const limit=guestAttack?5440:ordinaryAttack?4480:3840;
        // The same leading candidate can also be sent by a different
        // worker. If its estimate there has more draws, our runner-up may
        // be promoted by the merge. Check close contenders before that.
        let row=best,target=limit;
        if(input.displayGoal==='expected'&&best.validation.scores.length>=1536){
          const lead=this.summary(best).validationSummary!.displayValue!;
          const range=guestAttack?1020:ordinaryAttack?128:bs?550:315;
          for(const other of s.finalists.slice(1,4)){
            const gap=lead-this.summary(other).validationSummary!.displayValue!;
            if(!(gap<=range)||!other.validationBest?.score)continue;
            const min=guestAttack?2304:gap<range*.35?1536:960;
            if(other.validation.scores.length<min){
              row=other;
              target=min;
              break;
            }
          }
        }
        const n=row.validation.scores.length;
        if(n>=target)break;
        const chunk=end-performance.now()<140?64:n<960?192:384;
        await verify(row,Math.min(target,n+chunk),true);
      }
      await confirm(end);
      if(allocate && !this.stopped){
        boundary=deadline;
        comparingTraining=true;
        const parents=[...s.finalists,...s.pool].map(row=>row.candidate).filter(legal);
        s.finalists=combine();
        retained.length=0;
        // An interrupted batch may have published only the first validation
        // pass. Resume its sample sequence before trying new allocations.
        for(const r of s.finalists){
          if(stop())break;
          if(hasTraining9(r.candidate)&&r.validation.scores.length<1536)
            await verify(r,Math.min(1536,r.validation.scores.length+192),true);
        }
        await searchTraining9({
          input,catalog,lane,nonce,parents,stop,pause,
          screen:async(candidate,trials)=>{
            const c=normalize(candidate);
            if(seen.has(c.id))return;
            const row=accept(c);
            if(await draw(row,'development',trials))return row;
          },
          verify:async(row,n)=>{
            const previous=s.finalists.find(t=>t.candidate.id===row.candidate.id);
            await verify(previous??row,n,true);
          },
        });
      }
    }finally{
      s.finalists=combine();
      specialist?.return(undefined);
      elastic?.return(undefined);
      triples?.return(undefined);
      chains?.return(undefined);
      combinations?.return(undefined);
      teacher.return(undefined);
      s.seen=[...seen].slice(-4096);
      s.elapsed+=performance.now()-start;
      publish({phase:this.stopped?'stopped':'done',elapsedMs:s.elapsed,generated:s.generatedCount??0,
        evaluated:s.evaluatedCount??0,tasksDone:s.cursor,tasksTotal:0,results:s.finalists});
    }
  }
}
