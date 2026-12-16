import { groupProposals9 } from './v9Groups';
import { closingTeams9 } from './v9Closers';
import { equipment9,type Equipment9 } from './v9Sequence';
import { expectedBestScore } from './statistics';
import { changeEquipment } from './v4Proposals';
import { withPlan,withPolicy } from './variants';
import { breedingPool } from './v5Proposals';
import type { Candidate, PolicyKind,SearchResult } from './types';
import type { Focus9 } from './v9Focus';

const aim:PolicyKind='learned-hand-v9-aim',rush:PolicyKind='learned-hand-v9-rush';
const tail:PolicyKind='learned-hand-v9-tail',guard:PolicyKind='learned-hand-v9-guard';
const v9:PolicyKind='learned-hand-v9',save:PolicyKind='learned-hand-v9-save';
const sorted=(rows:SearchResult[],attempts:number)=>rows.map(r=>{
  const draw=r.development,n=draw.scores.length;
  const value=expectedBestScore(draw,Math.min(attempts,Math.max(1,n*2)));
  return {r,value,fit:(draw.fitnessSum??0)/Math.max(1,n)};
}).sort((a,b)=>b.value-a.value||b.fit-a.fit).map(v=>v.r);
const roster=(c:Candidate)=>c.cards.map(a=>a.name+Number(a.support)).sort().join('/');

function* proposals(ctx:Focus9){
  const {input,catalog,stop}=ctx;
  const support=!!input.supports.length;
  const atk=input.preset.kind==='ATTACK';
  const df=input.preset.kind==='DEFENCE';
  const passes=atk?support?[3,1,0,2]:[0,2,1,3]:df?[0,2,1,3]:[0,1,2,3];
  const source=groupProposals9(input,catalog,stop,passes);
  if(!atk){
    if(df){yield* source;return;}
    let issued=0,assigned=false;
    for(const c of source){
      if(stop())return;
      yield c;
      if(++issued===6){
        assigned=true;
        yield* closingTeams9(input,catalog,stop);
      }
    }
    if(!assigned)yield* closingTeams9(input,catalog,stop);
    return;
  }
  const select=equipment9(input,catalog,stop);
  const unique=new Set<string>();
  const entries:Equipment9[]=[];
  const raw:Candidate[]=[];
  const offer=(c:Candidate)=>{
    const key=roster(c);
    if(unique.has(key))return;
    unique.add(key);
    raw.push(c);
    entries.push(...select(c));
  };
  const ranked=function*(){
    const seen=new Set<string>();
    for(const row of entries.sort((a,b)=>b.points-a.points)){
      const c=row.raw;
      if(seen.has(c.id))continue;
      seen.add(c.id);
      yield row;
    }
  };
  if(!support){
    for(const c of source){
      offer(c);
      if(stop())return;
    }
    let n=0;
    for(const {proposal,raw:c} of ranked()){
      if(stop())return;
      yield withPolicy(c,tail);
      if(n<5)yield withPlan(withPolicy(c,tail),proposal.preferredPlan!,'turn');
      if(n<4)yield c;
      if(n<3)yield proposal;
      if(n++>=22)break;
    }
    for(const c of raw.slice(0,6))yield withPolicy(c,guard);
    return;
  }
  // A mixed attack deck may perish before the projected finish, so keep
  // independent proposals aimed at survival alongside the fast finishes.
  const visited=new Set<string>();
  let batch=0;
  for(const c of source){
    offer(c);
    if(stop())return;
    batch++;
    if(batch<12)continue;
    batch=0;
    let n=0;
    for(const {raw:lineup} of ranked()){
      if(visited.has(lineup.id))continue;
      visited.add(lineup.id);
      if(n<3)yield lineup;
      if(n<2)yield withPolicy(lineup,guard);
      yield withPolicy(lineup,save);
      if(++n===5)break;
    }
    for(const team of raw.slice(0,5))yield withPolicy(team,v9);
    entries.length=0;raw.length=0;
  }
}

// Independent worker for the factorized actor. Every timed action is
// re-evaluated in the ordinary simulator, including any learned plan hints.
export async function groupSearch9(ctx:Focus9){
  const {s,input,stop,engine,prepare,catalog,verify,pause}=ctx;
  const support=!!input.supports.length;
  const attack=input.preset.kind==='ATTACK';
  const sparse=attack&&support,ordinary=attack&&!support;
  const df=input.preset.kind==='DEFENCE',bs=input.preset.kind==='BASIC';
  const order=(rows:SearchResult[])=>sorted(rows,input.attempts);
  const teams=proposals(ctx);
  const tried=new Set<string>();
  let done=false;
  try{
    while(!stop()){
      const batch:SearchResult[]=[];
      const offer=(c:Candidate)=>{
        if(!stop()&&ctx.fresh(c))batch.push(ctx.accept(c));
      };
      const size=!s.round?1:sparse?10:ordinary?10:12;
      for(let i=0;!done&&!stop()&&batch.length<size&&i<100;i++){
        const action=teams.next();
        if(action.done){done=true;break;}
        const c=action.value;
        offer(c);
        if(!s.round||attack)continue;
        if(df&&support&&i<4)offer(withPolicy(c,i%2===1?'learned-hand-v9-push':v9));
        if(bs&&c.preferredPlan){
          if(i%2===0)offer(withPolicy(c,v9));
          if(i<4)offer(withPlan(withPolicy(c,'effects-tail'),c.preferredPlan,'flexible'));
        }else if(bs&&i%2===0)offer(withPolicy(c,support?'effects-finish-4':v9));
      }
      if(!s.round&&batch.length){
        const first=batch[0];
        await verify(first,24,true);
        const next=s.finalists.find(r=>r.candidate.id===first.candidate.id);
        if(next)await verify(next,ordinary?960:sparse?768:384,true);
        s.round++;await pause();continue;
      }
      const leader=s.finalists[0];
      if(leader?.validationBest?.score&&leader.validation.scores.length>=320)ctx.reserve();
      if(leader&&s.round>1){
        const parent=leader.candidate,base=withPolicy(parent,v9);
        if(!tried.has(base.id)){
          tried.add(base.id);
          const options:PolicyKind[]=df?[v9,tail,'learned-hand-v9-push','effects-score']:
            bs?[tail,v9,'effects-tail','effects-score','effects-finish-4','effects-finish-5']:
            sparse?[v9,save,tail,guard,'effects-duo']:[tail,aim,guard,rush,'effects-duo'];
          for(const name of options)offer(withPolicy(base,name));
          for(const change of changeEquipment(parent,catalog)){
            if(stop())return;
            offer(withPolicy(change,ordinary||df&&support?tail:parent.policy));
          }
        }
      }
      if(!batch.length){
        if(done)return;
        s.round++;await pause();continue;
      }
      const screen=async(rows:SearchResult[],n:number)=>{
        for(const r of rows)if(!await ctx.draw(r,'development',n))return false;
        return true;
      };
      if(!await screen(batch,sparse?48:ordinary?58:df?18:16))break;
      const shortlist=order(batch).slice(0,6);
      if(!await screen(shortlist,attack?128:66))break;
      const choices=order(shortlist);
      const leading=choices[0];
      if(leading.developmentBest?.score){
        const more:SearchResult[]=[];
        for(const row of choices.slice(0,2)){
          const c=row.candidate;
          if(stop()||!row.developmentBest?.score)break;
          await prepare(c);
          const plan=engine.trial(row.developmentBest.seed,c.policy,false,true).plan;
          if(!plan?.length)continue;
          const plans:PolicyKind[]=df?[support?tail:v9,'effects-score']:
            bs?['effects-tail','effects-score',support?aim:guard]:sparse?['effects-duo',save]:[tail,aim,'effects-duo'];
          for(const p of plans){
            const a=withPlan(withPolicy(c,p),plan,bs?'flexible':df?'priority':'turn');
            if(!stop()&&ctx.fresh(a))more.push(ctx.accept(a));
          }
        }
        if(!await screen(more,sparse?112:ordinary?128:64))break;
        choices.push(...more);
        const contenders=order(choices).slice(0,4);
        if(!await screen(contenders,attack?200:128))break;
        for(const r of order(contenders).slice(0,2)){
          if(stop()||!r.developmentBest?.score)break;
          await verify(r,sparse?896:ordinary?800:448);
        }
      }
      s.pool=breedingPool([...choices,...s.pool],input.attempts);
      s.round++;
      await pause();
    }
  }finally{teams.return(undefined);}
}
