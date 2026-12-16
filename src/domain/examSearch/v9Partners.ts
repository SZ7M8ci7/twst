import model from '@/assets/examModels/groups-v9.json';
import {compile9,field9,resolve9,type Card9} from './v9Board';
import {compileActor9,type FormationActor9} from './v9Formation';
import {groupNames9,unitFeatures9} from './v9GroupFeatures';
import {candidateSatisfiesConstraints,cardVariants,challengeVariants,withPolicy} from './variants';
import type {Catalog} from './candidateGenerator';
import type {Candidate,SearchInput} from './types';

// Keep the current buddy and DUO graph but reconsider every version of
// each character. This complements mutations that change a single card:
// two or more equipment choices may jointly fix a survival or KO boundary.
type Peer={unit:Card9;score:number[]};
const key=(c:Candidate)=>c.cards.map(v=>v.name+'#'+v.selectedMagic.join('')+Number(v.support)).sort().join('/');
export function partnerMoves9(input:SearchInput,catalog:Catalog,stop:()=>boolean){
  const ids=challengeVariants(input)[0],e=field9(input,ids),compile=compile9(e,catalog);
  const actor=compileActor9((model.models as Record<string,FormationActor9>)[e.role],groupNames9.length);
  const exclude=new Set(input.excludedSupportNames);
  const pool=new Map<string,Card9[]>();
  const variants=(u:Card9)=>{
    const k=u.who+'#'+Number(u.card.support);
    const cached=pool.get(k);
    if(cached)return cached;
    const out:Card9[]=[];
    const guest=u.card.support;
    for(const v of guest?input.supports:input.roster){
      const def=catalog[v.name];
      if(String(def?.chara)!==u.who||guest&&exclude.has(v.name))continue;
      for(const a of cardVariants(v,def.rare,guest))out.push(compile(a));
    }
    pool.set(k,out);
    return out;
  };
  const ratings=new WeakMap<object,number[]>();
  function peer(list:Card9[],slot:number,unit:Card9):Peer{
    const old=list[slot];
    list[slot]=unit;
    const a=resolve9(list,slot);
    list[slot]=old;
    let score=ratings.get(a);
    if(!score){
      const x=unitFeatures9(e,a),v=actor(x);
      // An activated buff is worth 120 points, but may be suppressed by
      // Freeze. Carry a more conservative and a high power estimate.
      const hit=x[42]+x[60]*12+.33*x[34],ready=x[20]-x[21];
      const earned=x[30]*3.5+1.58*x[27]+2*x[7];
      const swing=x[36]+.22*x[49]+.12*x[42]+earned;
      score=e.unified?
        [hit+earned+ready*.85+1.9*v,swing+.52*ready+.85*v,
          hit+1.46*ready+1.1*v+earned*.6,hit+.91*ready+3.25*earned+1.6*v]:
        [hit+earned+2*v,hit+.18*x[49]+.5*earned+v,x[42]+x[60]*15+x[66]*.4+earned,
          x[42]+2.4*earned+x[27]*2.2+.45*v];
      ratings.set(a,score);
    }
    return {unit,score};
  }
  return (parent:Candidate,phase:number,limit=12)=>{
    if(e.kind!=='ATTACK'||stop()||parent.cost||ids.length!==parent.challengeIds.length||
      parent.cards.some(c=>c.support&&exclude.has(c.name))||
      ids.some(v=>!parent.challengeIds.includes(v)))return [];
    const list=parent.cards.map(compile);
    const choices=list.map((u,i)=>variants(u).map(v=>peer(list,i,v)));
    const baseline=list.map((u,i)=>peer(list,i,u));
    const used=new Set([key(parent)]);
    const out:Candidate[]=[];
    const offer=(rows:Peer[])=>{
      if(out.length>=limit||stop())return;
      const cards=rows.map(x=>x.unit.card);
      if(new Set(cards.filter(x=>!x.support).map(x=>x.name)).size!==cards.filter(x=>!x.support).length)return;
      const c=withPolicy({...parent,cards},'effects-duo');
      const k=key(c);
      if(used.has(k)||!candidateSatisfiesConstraints(input,c,catalog))return;
      used.add(k);
      out.push(c);
    };
    for(let step=0;step<4&&!stop()&&out.length<limit;step++){
      const mode=(3+phase+step)%4;
      const diff=(a:Peer,b:Peer)=>b.score[mode]-a.score[mode];
      for(const rows of choices)rows.sort(diff);
      const gear=baseline.map((u,i)=>choices[i].find(r=>r.unit.card.name===u.unit.card.name)??u);
      const replacements=baseline.map((u,i)=>choices[i].find(r=>r.unit.card.name!==u.unit.card.name&&
        (r.unit.card.support||!baseline.some(p=>!p.unit.card.support&&p.unit.card.name===r.unit.card.name))));
      const top=baseline.map((u,i)=>choices[i][0]??u);
      offer(gear);
      offer(top);
      const positions=[0,1,2,3,4].filter(i=>replacements[i]).sort((a,b)=>
        replacements[b]!.score[mode]-gear[b].score[mode]-(replacements[a]!.score[mode]-gear[a].score[mode]));
      for(const i of positions.slice(0,step===0?4:2)){
        const rows=gear.slice();
        rows[i]=replacements[i]!;
        offer(rows);
        if(step===0){
          const swap=baseline.slice();
          swap[i]=rows[i];offer(swap);
        }
      }
    }
    return out;
  };
}
