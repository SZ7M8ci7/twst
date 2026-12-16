import type {BattleEngine,SearchInput,SearchResult} from './types';
import {yieldToHost} from '@/utils/yieldToHost';

export interface PairedSample {
  id:string;
  prefix:string;
  attempts:number;
  maxima:number[];
}
export interface PairedDecision {
  winner:string;
  source:'heuristic'|'v6';
  nativeMean:number;
  v6Mean:number;
  lower:number;
  upper:number;
  attempts:number;
  blocks:number;
}
const blocks=10;
const mean=(xs:number[])=>xs.reduce((a,b)=>a+b,0)/xs.length;

/** Never reuse a search trial or update a finalist's validation with selection draws. */
export async function checkLeader(input:SearchInput,leader:SearchResult,engine:BattleEngine,
  prefix:string,stop:()=>boolean):Promise<PairedSample|undefined> {
  const {attempts}=input;
  if(!Number.isInteger(attempts)||attempts<1||attempts>300||stop())return;
  const {candidate}=leader,maxima:number[]=[];
  await engine.prepare(input,candidate);
  let last=performance.now();
  for(let k=0;k<blocks;k++){
    let best=0;
    for(let i=0;i<attempts;i++){
      if(stop())return;
      const t=engine.trial(prefix+(k*attempts+i),candidate.policy);
      if(!t.retired&&Number.isFinite(t.score))best=Math.max(best,t.score);
      if(performance.now()-last>=12){await yieldToHost();last=performance.now();}
    }
    maxima.push(best);
  }
  return {id:candidate.id,prefix,attempts,maxima};
}

/** Paired t interval, two-sided 95%, df=9. Unresolved differences favor the incumbent. */
export function choosePaired(a?:PairedSample,b?:PairedSample):PairedDecision|undefined{
  if(!a||!b||a.prefix!==b.prefix||a.attempts!==b.attempts||
    [a,b].some(x=>x.maxima.length!==blocks||!x.maxima.every(Number.isFinite)))return;
  const diffs=b.maxima.map((v,k)=>v-a.maxima[k]),d=mean(diffs);
  const half=2.262157*Math.sqrt(diffs.reduce((s,x)=>s+(x-d)**2,0)/(blocks*(blocks-1)));
  const lower=d-half,upper=d+half;
  const prefer=a.id!==b.id&&lower>0;
  return {winner:prefer?b.id:a.id,source:prefer?'v6':'heuristic',lower,upper,
    nativeMean:mean(a.maxima),v6Mean:mean(b.maxima),blocks,attempts:a.attempts};
}
