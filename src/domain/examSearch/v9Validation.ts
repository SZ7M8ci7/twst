import type {SessionCheckpoint} from './scheduler';
import type {SearchResult} from './types';
import {emptySamples} from './types';

// A trial belongs to exactly one worker and one phase. Pool identical
// validated policies only at the coordinator, keeping each original child
// checkpoint intact so that resume/refine cannot count a draw twice.
export function poolValidation9(children:SessionCheckpoint[],shortlist:SearchResult[]):SearchResult[]{
  if(children.length<2||children.some(c=>c.searchMode!=='v7'||c.parallel||
    c.experimentVersion!==children[0].experimentVersion))return shortlist;
  if(new Set(children.map(c=>c.nonce)).size!==children.length)return shortlist;
  const trials=new Map<string,SearchResult[]>();
  for(const child of children){
    for(const row of [...child.finalists,...(child.crossCheck9??[])]){
      if(row.provisional||!row.validation.scores.length)continue;
      const k=row.candidate.id;
      let group=trials.get(k);
      if(!group){group=[];trials.set(k,group);}
      group.push(row);
    }
  }
  return shortlist.map(r=>{
    const group=trials.get(r.candidate.id);
    if(!group||group.length<2)return r;
    const sample=emptySamples();
    let best=r.validationBest;
    for(const x of group){
      const v=x.validation;
      // This can be a long resumed run. Avoid spreading the scores as
      // function arguments, which can overflow a browser's call stack.
      for(const score of v.scores)sample.scores.push(score);
      sample.turns+=v.turns;sample.retired+=v.retired;
      sample.fitnessSum=(sample.fitnessSum??0)+(v.fitnessSum??0);
      if(x.validationBest&&(!best||x.validationBest.score>best.score))best=x.validationBest;
    }
    return {...r,validation:sample,validationTarget:sample.scores.length,validationBest:best,
      validationSummary:undefined};
  });
}
