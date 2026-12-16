import model from '@/assets/examModels/formation-v9.json';
import action from '@/assets/examModels/hand-v9.json';
import {formation9,actorFor9} from './v9Formation';
import {groupStamp9} from './v9Groups';
import {withPlan,withPolicy,jointSpellCandidates} from './variants';
import type {Catalog} from './candidateGenerator';
import type {BattleEngine,Candidate,PolicyKind,SearchInput,SearchResult} from './types';
import type {SessionCheckpoint} from './scheduler';
import {breedingPool} from './v5Proposals';
import {changeEquipment} from './v4Proposals';

export const revision9=['v9.8',model.stamp,action.stamp,groupStamp9].join('/');
const aim:PolicyKind='learned-hand-v9-aim',rush:PolicyKind='learned-hand-v9-rush';
const windowHand:PolicyKind='learned-hand-v9-window',cover:PolicyKind='learned-hand-v9-cover';
const flow:PolicyKind='learned-hand-v9-flow',surge:PolicyKind='learned-hand-v9-surge';
const guard:PolicyKind='learned-hand-v9-guard',tail:PolicyKind='learned-hand-v9-tail';
const regular:PolicyKind='learned-hand-v9',fast:PolicyKind='learned-hand-v9-push',safe:PolicyKind='learned-hand-v9-save';
const planOf=(c:Candidate,policy:PolicyKind)=>{
  const v=withPolicy(c,policy);
  return c.preferredPlan?withPlan(v,c.preferredPlan,c.preferredPlanMode??'turn'):v;
};
export function alternative9(c:Candidate,kind:SearchInput['preset']['kind'],support:boolean){
  return planOf(c,kind==='ATTACK'&&!support||kind==='DEFENCE'&&support?tail:regular);
}
export interface Focus9 {
  input:SearchInput;catalog:Catalog;nonce:string;lane:number;engine:BattleEngine;s:SessionCheckpoint;
  take:()=>Candidate|undefined;
  prepare:(c:Candidate)=>Promise<void>;
  stop:()=>boolean;pause:()=>Promise<void>;reserve:()=>void;
  fresh:(c:Candidate)=>boolean;
  accept:(c:Candidate)=>SearchResult;
  draw:(r:SearchResult,phase:'development',target:number,countNew?:boolean)=>Promise<boolean>;
  verify:(r:SearchResult,n:number,exact?:boolean)=>Promise<void>;
}
// Screening and decision are separate. Try several loadouts per team and
// spread short simulations over more teams first. A draw used to propose
// a hand template never enters its independent validation.
function rank(rows:SearchResult[],size:number,sparse:boolean){
  return rows.map(row=>{
    const {scores,fitnessSum}=row.development;
    let first=0,second=0,third=0,won=0;
    for(const v of scores){
      won+=Number(v>0);
      if(v>first){third=second;second=first;first=v;}
      else if(v>second){third=second;second=v;}
      else if(v>third)third=v;
    }
    const n=Math.max(1,scores.length);
    const utility=first+(Math.min(.4,n/300)*.8)*(second-first)+Math.min(.12,n/600)*(third-first);
    return {row,utility:sparse&&won<2?utility*.89:utility,fitness:(fitnessSum??0)/n};
  }).sort((a,b)=>b.utility-a.utility||b.fitness-a.fitness).slice(0,size).map(v=>v.row);
}
const groupOf=(c:Candidate)=>c.cards.map(x=>x.name+Number(x.support)+x.selectedMagic.join('')).sort().join('|');

// The first worker generates five cards and the selected two spells with
// the retrained actor. A second worker can receive the current leader and
// reconsider all five slots or the hand policy. Nothing imports a score.
export async function focus9(ctx:Focus9){
  const {input,catalog,lane,s,nonce,stop,pause,prepare,engine,verify}=ctx;
  const kind=input.preset.kind,df=kind==='DEFENCE',bs=kind==='BASIC';
  const support=input.supports.length>0,unifiedAttack=support&&kind==='ATTACK';
  const local=lane===5;
  const source=formation9(input,catalog,actorFor9(model.models,input,local),nonce,stop);
  const teams=source.propose(local?1:0);
  const primary:PolicyKind=df&&support&&local?tail:df||bs?regular:unifiedAttack?safe:'effects-duo';
  const standard:PolicyKind=df?'effects-score':bs?'effects-tail':'effects-duo';
  const learned:PolicyKind=df&&support?tail:kind==='ATTACK'?unifiedAttack?safe:tail:regular;
  const options:PolicyKind[]=df?support?[tail,guard,rush,fast,windowHand,cover,regular,'effects-score']:[regular,fast,safe,'effects-score','effects']:
    bs?[regular,tail,...(support?[aim]:[]),'effects-tail','effects-finish-4','effects-finish-5','learned-hand-v3']:
      unifiedAttack?[safe,regular,guard,tail,flow,surge,'effects-duo','effects-score']:[tail,aim,flow,surge,guard,rush,'effects-duo','effects-score'];
  const tried=new Set<string>();
  let parent:Candidate|undefined;
  let dry=0,done=false;
  try{
    while(!stop()&&dry<5){
      const round=s.round;
      const leader=s.finalists[0];
      if(leader?.validationBest?.score&&leader.validation.scores.length>=320)ctx.reserve();
      const incoming=ctx.take();
      if(incoming)parent=incoming;
      const batch:SearchResult[]=[],forced:SearchResult[]=[];
      const offer=(c:Candidate,pin=false)=>{
        if(stop()||!ctx.fresh(c))return;
        const row=ctx.accept(c);
        batch.push(row);
        if(pin)forced.push(row);
        return row;
      };
      const collect=(n:number)=>{
        const want=batch.length+n;
        for(let k=0;k<n*3+4&&!done&&!stop()&&batch.length<want;k++){
          const next=teams.next();
          if(next.done){done=true;break;}
          const c=next.value;
          offer(withPolicy(c,primary));
          if(round>0&&(k%3===0||!k))offer(withPolicy(c,primary===standard?learned:standard));
        }
      };
      if(!round){
        collect(1);
        if(batch.length&&!stop()){
          const r=batch[0];
          await verify(r,20,true);
          const current=s.finalists.find(x=>x.candidate.id===r.candidate.id);
          if(current&&!stop())await verify(current,320);
        }
        s.round++;
        await pause();
        continue;
      }
      const home=leader?.candidate??s.pool[0]?.candidate;
      const seed=local&&parent&&(incoming||round%3!==0)?parent:home;
      if(seed){
        if(incoming||!tried.has(groupOf(seed))){
          tried.add(groupOf(seed));
          if(seed.preferredPlan){
            offer(planOf(seed,learned),true);
            offer(planOf(seed,regular),true);
            if(df)offer(planOf(seed,'effects-score'));
            if(df&&support)offer(planOf(seed,rush),true);
            if(bs&&support){
              const plan=seed.preferredPlan;
              offer(withPlan(withPolicy(seed,aim),plan,'flexible'),true);
              if(plan.length>=3&&plan.length<=5){
                const target=plan.length===3?'effects-finish-3':plan.length===4?'effects-finish-4':'effects-finish-5';
                offer(withPlan(withPolicy(seed,target),plan,'flexible'),true);
                if(local&&plan.length>=4){
                  const rotated=[plan[1],plan[0],...plan.slice(2)];
                  offer(withPlan(withPolicy(seed,target),rotated,'flexible'));
                }
              }
            }
            if(kind==='ATTACK'&&!support)offer(planOf(seed,aim));
          }
          if(df&&support){
            offer(withPolicy(seed,fast),true);
            offer(withPolicy(seed,tail),true);
            offer(withPolicy(seed,cover),true);
            if(local)offer(withPolicy(seed,windowHand),true);
          }
          if(local&&df&&!support&&input.preset.enemyElement==='無'){
            offer(withPolicy(seed,guard),true);
            offer(withPolicy(seed,windowHand),true);
          }
          if(kind==='ATTACK'&&!support){
            offer(withPolicy(seed,tail),true);
            offer(withPolicy(seed,aim),true);
            offer(withPolicy(seed,local?surge:flow),true);
          }
          if(unifiedAttack&&local){
            offer(withPolicy(seed,guard),true);
            offer(withPolicy(seed,flow),true);
          }
          for(const p of options)offer(withPolicy(seed,p));
        }
        if(local||round%3===0){
          const swaps=source.improve(seed,round);
          for(const c of swaps.slice(0,local?9:4))offer(withPolicy(c,primary));
          for(const c of [...changeEquipment(seed,catalog)].slice(0,6))offer(withPolicy(c,primary));
          if(round%2===0||incoming){
            const spells=jointSpellCandidates(input,seed,catalog).map(c=>({c,v:source.rate(c.cards)}));
            spells.sort((a,b)=>b.v-a.v);
            for(const {c} of spells.slice(0,5))offer(withPolicy(c,primary));
          }
        }
      }
      if(batch.length<4||!local)collect(local?5:9);
      if(!batch.length){dry++;s.round++;await pause();continue;}
      dry=0;
      await pause();
      const screen=async(rows:SearchResult[],n:number)=>{
        for(const row of rows)if(!await ctx.draw(row,'development',n))return false;
        return true;
      };
      if(!await screen(batch,unifiedAttack?20:bs?10:12))break;
      const best=(rows:SearchResult[],n:number)=>rank(rows,n,unifiedAttack);
      const top=[...new Set([...forced,...best(batch,6)])];
      if(!await screen(top,unifiedAttack?72:36))break;
      if(top.some(r=>r.developmentBest?.score)){
        // Mine legal turn orders. Re-evaluate the whole policy against fresh
        // hands, including turns on which neither indicated spell was drawn.
        const ideas:SearchResult[]=[];
        for(const row of best(top,local?2:1)){
          if(stop()||!row.developmentBest?.score)continue;
          if(!await screen([row],unifiedAttack?128:84))return;
          const c=row.candidate;
          await prepare(c);
          const trace=engine.trial(row.developmentBest.seed,c.policy,false,true);
          if(!trace.plan?.length)continue;
          const plan=trace.plan;
          const suggest=(policy:PolicyKind,mode:'turn'|'priority'|'flexible')=>{
            const r=offer(withPlan(withPolicy(c,policy),plan,mode));
            if(r)ideas.push(r);
          };
          suggest(learned,'turn');
          suggest(standard,bs?'flexible':df?'priority':'turn');
          if(local||df)suggest(regular,'turn');
          if(df)suggest(standard,'turn');
          if(df&&support)suggest(fast,'turn');
          if(bs&&support){
            suggest(tail,'turn');
            suggest(aim,'flexible');
            if(local)suggest('effects-score','flexible');
          }
          if(df&&support&&local)suggest(rush,'turn');
          if(local&&kind==='ATTACK'){
            suggest(unifiedAttack?tail:aim,'turn');
            suggest(unifiedAttack?flow:surge,'turn');
          }
          if(bs&&plan.length>=3&&plan.length<=5)suggest(plan.length===5?'effects-finish-5':
            plan.length===4?'effects-finish-4':'effects-finish-3','flexible');
        }
        if(!await screen(ideas,unifiedAttack?72:44))break;
        top.push(...ideas);
      }
      const last=[...new Set([...forced,...best(top,local?5:3)])];
      if(!await screen(last,unifiedAttack?168:104))break;
      s.pool=breedingPool([...last,...top,...s.pool],input.attempts);
      if(!last.some(r=>r.developmentBest?.score)){
        if(!leader?.validationBest?.score)await verify(best(last,1)[0],32,true);
        s.round++;
        continue;
      }
      for(const r of best(last,2)){
        if(stop()||!r.developmentBest?.score)break;
        await verify(r,unifiedAttack?768:384);
      }
      s.round++;
    }
  }finally{teams.return(undefined);}
}
