import {expectedBestScore} from './statistics';
import type {Candidate,SearchResult} from './types';
import type {Focus9} from './v9Focus';

type Context=Pick<Focus9,'nonce'|'s'|'engine'|'prepare'|'pause'|'stop'|'draw'>;

// On a mixed ATK test, simply observing 40 consecutive retirements is
// common. Compare neighboring decks under the same circumstances as the
// better games of their shared parent. This deliberately biased sample
// is private to one screening round. Retain a separate open competition
// because a different formation can win under very different conditions.
export async function favorableDraws9(parent:Candidate,rows:SearchResult[],anchor:Candidate|undefined,ctx:Context){
  const {s,nonce,engine,prepare,stop,pause,draw}=ctx;
  const seed=nonce+'/proposal/'+s.round+'/';
  const parentScores:{seed:string;value:number}[]=[];
  await prepare(parent);
  for(let i=0;i<420;i++){
    if(stop())return [];
    s.trialSerial++;
    const key=seed+i,t=engine.trial(key,parent.policy);
    const value=t.retired||!(t.score>0)?(t.fitness??0):1e6+t.score;
    parentScores.push({seed:key,value});
    if(i%16===15)await pause();
  }
  const seeds=parentScores.sort((a,b)=>b.value-a.value).slice(0,12).map(r=>r.seed);
  const shortlist:{r:SearchResult;value:number}[]=[];
  for(const r of rows){
    // Only the independent, uniformly sampled draws stay in development.
    // Repeated favorable draws do not become parents' observed records.
    if(!await draw(r,'development',28))return [];
    const scores=r.development.scores.slice(0,28);
    let fitness=r.development.fitnessSum??0;
    await prepare(r.candidate);
    for(const k of seeds){
      if(stop())return [];
      const t=engine.trial(k,r.candidate.policy);
      s.trialSerial++;
      const v=t.retired||!(t.score>0)?0:t.score;
      scores.push(v);
      fitness+=t.fitness??v;
    }
    const value=expectedBestScore({...r.development,scores},62)+.08*Math.max(...scores);
    shortlist.push({r,value:value||fitness/1200});
    await pause();
  }
  const prior=new Map(shortlist.map(x=>[x.r,x.value]));
  const cost=(r:SearchResult,draws:number)=>{
    const peak=expectedBestScore(r.development,Math.ceil(1.55*draws))+.08*(r.developmentBest?.score??0);
    return peak||((r.development.fitnessSum??0)/draws/30);
  };
  const take=new Set(shortlist.sort((a,b)=>b.value-a.value).slice(0,5).map(x=>x.r));
  // The open rankings share the first 28 draws, never the selected 12.
  for(const r of rows)if(!await draw(r,'development',40))return [];
  const other=rows.map(r=>({r,value:cost(r,40)})).sort((a,b)=>b.value-a.value);
  for(const x of other.slice(0,2))take.add(x.r);
  const lead=anchor&&rows.find(r=>r.candidate.id===anchor.id);
  if(lead)take.add(lead);
  const final:{r:SearchResult;value:number}[]=[];
  for(const r of take){
    if(!await draw(r,'development',276))return [];
    final.push({r,value:cost(r,276)+.17*prior.get(r)!});
  }
  return final.sort((a,b)=>b.value-a.value).map(x=>x.r);
}
