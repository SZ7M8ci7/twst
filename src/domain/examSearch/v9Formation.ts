import {compile9,field9,type Active9,type Card9} from './v9Board';
import {formationFeatures9,formationNames9} from './v9FormationFeatures';
import {cardVariants,candidateSatisfiesConstraints,challengeVariants,withPolicy} from './variants';
import {createCompletionCheck} from './completion';
import {formationRandom} from './learnedFormation';
import type {Catalog} from './candidateGenerator';
import type {SearchInput,Candidate,SearchCard,PolicyKind} from './types';

export interface FormationActor9 {
  center:number[];scale:number[];hidden:number[];bias:number[];output:number[];linear:number[];
}
export function actorFor9(models:Record<string,FormationActor9>,input:SearchInput,counter=false){
  const {kind}=input.preset;
  const role=(input.supports.length?'unified/':'normal/')+kind;
  if(counter&&role==='unified/DEFENCE'&&models[role+'/counter/wood']){
    const actions=input.preset.enemies.flatMap(a=>a.actions);
    if(actions.length&&actions.every(a=>(a.element??input.preset.enemyElement)==='木'))return models[role+'/counter/wood'];
  }
  return (counter?models[role+'/counter']:undefined)??models[role]??models[kind];
}
export function compileActor9(model:FormationActor9,dimensions:number=formationNames9.length){
  const {center,scale,hidden,bias,output,linear}=model;
  const d=dimensions,h=bias.length;
  if(center.length!==d||scale.length!==d||hidden.length!==d*h||output.length!==h||linear.length!==d)
    throw new Error('Incompatible formation actor.');
  const x=new Float64Array(d),inverse=scale.map(v=>1/v);
  return (features:readonly number[])=>{
    let value=0;
    for(let i=0;i<d;i++){
      const z=x[i]=Math.min(4,Math.max(-4,(features[i]-center[i])*inverse[i]));
      value+=z*linear[i];
    }
    for(let j=0,k=0;j<h;j++){
      let sum=bias[j];
      for(let i=0;i<d;i++)sum+=hidden[k++]*x[i];
      value+=Math.tanh(sum)*output[j];
    }
    return value;
  };
}
type Row={team:Card9[];score:number};
const order=(a:Row,b:Row)=>b.score-a.score;
const cardKey=(a:Card9)=>a.card.name+(a.card.support?'#':'@')+a.card.selectedMagic.join('');
const teamKey=(t:Card9[])=>t.map(cardKey).sort().join('/');
const lineup=(t:Card9[])=>t.map(a=>a.card.name+Number(a.card.support)).sort().join('/');
const policy:Record<SearchInput['preset']['kind'],PolicyKind>={DEFENCE:'effects-score',ATTACK:'effects-duo',BASIC:'effects-tail'};

// This actor is also used as a proposal distribution for full-deck block
// updates. A replaced slot changes all the other cards' affiliations.
export function formation9(input:SearchInput,catalog:Catalog,weights:FormationActor9,nonce:string,stop:()=>boolean,
  breakRoom?:ReadonlyMap<string,number>){
  const ids=challengeVariants(input)[0];
  const e=field9(input,ids),compile=compile9(e,catalog);
  const rng=formationRandom(nonce+'/action9');
  const evaluate=compileActor9(weights);
  const excluded=new Set(input.excludedSupportNames);
  const support=e.unified?input.supports.filter(c=>!excluded.has(c.name)):[];
  const complete=createCompletionCheck(input,catalog,input.roster,support,input.requiredCards,breakRoom);
  const own:Card9[]=[],guests:Card9[]=[];
  const features:number[]=[],active:Active9[]=[];
  const df=e.kind==='DEFENCE',bs=e.kind==='BASIC';
  const priorIndex=formationNames9.indexOf(df?'defencePrior':bs?'basicPrior':'attackPrior');
  const scored=(team:Card9[],trust:number,style:number)=>{
    const x=formationFeatures9(e,team,features,active);
    const full=team.length===5;
    let score=x[priorIndex]*(df?.156:bs?.125:.039);
    if(df){
      if(style===1)score+=.07*x[51]+.05*x[53]-.05*x[52];
      if(style===2)score+=.04*x[59]+.035*x[60];
      if(style===3)score+=.065*x[54]+.085*x[58];
    }else if(bs){
      if(style===1)score+=.20*x[27]+.12*x[23];
      if(style===2)score+=.06*x[47]+.17*x[32];
      if(style===3)score+=.06*x[54]+.10*x[27];
    }else{
      if(style===1)score+=.78*x[66]+.12*x[29];
      if(style===2)score+=.065*x[65]+.24*x[11];
      if(style===3)score+=.06*x[43]+.08*x[27];
    }
    if(!full){
      // Center missing slots on the typical training hand. This partial
      // utility is used for seeding only. All complete actions get re-scored.
      const frac=team.length/5;
      for(let k=0;k<x.length;k++){
        if(k>=69&&k<=74)continue;
        x[k]=x[k]+(1-frac)*weights.center[k];
      }
      trust*=.45;
    }
    return trust*evaluate(x)+(1-trust)*score;
  };
  let ready=false;
  const prepare=()=>{
    if(ready)return true;
    for(const [source,isSupport] of [[input.roster,false],[support,true]] as const){
      for(const card of source){
        if(stop())return false;
        const destination=isSupport?guests:own;
        for(const v of cardVariants(card,catalog[card.name].rare,isSupport))destination.push(compile(v));
      }
    }
    ready=true;return true;
  };
  function candidate(team:Card9[],score:number){
    const cards=team.map(a=>a.card).sort((a,b)=>Number(a.support)-Number(b.support)||a.name.localeCompare(b.name));
    if(!candidateSatisfiesConstraints(input,{cards},catalog))return;
    const mode=policy[e.kind];
    return withPolicy({cards,challengeIds:ids,cost:0,estimate:score,policy:mode,id:''},mode);
  }
  // Return a small ranked set, with an optional Gumbel draw for exploration.
  function fill(partial:Card9[],borrow:boolean,trust:number,style:number,heat:number,width:number){
    const pool=borrow?guests:own,out:Row[]=[];
    const used=new Set(partial.filter(p=>!p.card.support).map(a=>a.card.name));
    const team=partial.slice();
    let low=-Infinity;
    for(let i=0;i<pool.length;i++){
      if((i&31)===0&&stop())return [];
      const a=pool[i];
      if(!borrow&&used.has(a.card.name))continue;
      team[partial.length]=a;
      if(complete&&!complete(team.map(t=>t.card)))continue;
      let score=scored(team,trust,style);
      if(heat)score-=heat*Math.log(-Math.log(Math.max(1e-8,rng())));
      if(score<=low)continue;
      out.push({team:team.slice(),score});out.sort(order);
      if(out.length>width)out.pop();
      if(out.length===width)low=out[width-1].score;
    }
    return out;
  }
  function* propose(lane:number):Generator<Candidate>{
    if(!prepare())return;
    const emitted=new Set<string>();
    for(let iteration=0;iteration<48&&!stop();iteration++){
      const style=(iteration+lane)%4;
      const trust=[.78,.48,.88,.35][(iteration+lane)%4];
      const guestAt=e.unified?(iteration===0&&lane===0?4:(iteration*3+lane)%5):-1;
      let team:Card9[]=[];
      const heat=iteration<2?0:.18+.09*(iteration%4);
      for(let slot=0;slot<5&&!stop();slot++){
        const win=fill(team,slot===guestAt,trust,style,heat*(4-slot)/4,1)[0];
        if(!win)break;
        team=win.team;
      }
      if(team.length!==5||stop())return;
      const alternatives:Row[]=[{team,score:scored(team,trust,style)}];
      // Sequential policy improvement revisits the first picks after all
      // intended buddies have become known. Keep competing full teams.
      const slots=team.slice();
      for(let z=0;z<slots.length&&!stop();z++){
        const a=slots[(z+iteration)%5];
        const next=fill(team.filter(c=>c!==a),a.card.support,trust,style,0,4);
        alternatives.push(...next);
        if(next.length)team=next[0].team;
      }
      const counts=new Map<string,number>();
      let sent=0;
      for(const row of alternatives.sort(order)){
        const key=teamKey(row.team),family=lineup(row.team);
        if(emitted.has(key)||(counts.get(family)??0)>=2)continue;
        const c=candidate(row.team,row.score);
        if(!c)continue;
        emitted.add(key);counts.set(family,(counts.get(family)??0)+1);
        yield c;
        if(++sent>=(iteration<3?7:4))break;
      }
    }
  }
  function improve(parent:Candidate,step:number){
    if(!prepare()||parent.challengeIds.length!==ids.length||ids.some(id=>!parent.challengeIds.includes(id)))return [];
    const team=parent.cards.map(compile),set=new Set([teamKey(team)]);
    const rows:Row[]=[];
    const orderByStep=[4,2,0,1,3];
    for(let j=0;j<5&&!stop();j++){
      const slot=orderByStep[(j+step)%5];
      const a=team[slot];
      rows.push(...fill(team.filter((_,i)=>i!==slot),a.card.support,.72,step%4,0,5));
    }
    const result:Candidate[]=[];
    for(const row of rows.sort(order)){
      const k=teamKey(row.team);if(set.has(k))continue;
      set.add(k);
      const c=candidate(row.team,row.score);if(c)result.push(c);
      if(result.length>=12)break;
    }
    return result;
  }
  const rate=(cards:SearchCard[])=>scored(cards.map(compile),1,0);
  return {propose,improve,rate};
}
