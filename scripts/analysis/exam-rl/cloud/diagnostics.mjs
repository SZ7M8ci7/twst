import assert from 'node:assert/strict';
import {mean} from './io.mjs';
import {group,summary,interval,compare,score,label} from './paired.mjs';

// Use complete pairs, including zero scores. Aggregate seeds before
// resampling at the level of the independent collection.
function paired(rows,arm,metric,tag){
  const grouped=Object.values(group(rows.filter(r=>r.scores[arm]),r=>r.meta.id));
  const pairs=grouped.map(group=>({meta:group[0].meta,
    a:mean(group.map(r=>metric(r.scores.base))),b:mean(group.map(r=>metric(r.scores[arm])))}));
  return {...summary(pairs),ci:interval(pairs,tag+'/'+arm)};
}
function sensitivity(rows,arm){
  const pairs=Object.values(group(rows,r=>r.meta.id));
  let same=0,reversal=0,sameOrder=0,nonempty=0;
  for(const group of pairs){
    const verdict=[0,1,2].map(half=>{
      function estimate(name){
        return mean(group.map(r=>{
          const a=r.audits[name],xs=a.peaks,mid=Math.floor(xs.length/2);
          return !xs.length?0:half===0?mean(xs.slice(0,mid)):half===1?mean(xs.slice(mid)):score(a);
        }));
      }
      return label(estimate('base'),estimate(arm));
    });
    same+=Number(verdict[0]===verdict[1]);
    reversal+=Number(verdict.includes('win')&&verdict.includes('loss'));
    if(group.length>1){
      const verdicts=group.map(r=>label(score(r.audits.base),score(r.audits[arm])));
      if(!verdicts.includes('empty')){
        nonempty++;sameOrder+=Number(new Set(verdicts).size===1);
      }
    }
  }
  return {n:pairs.length,halvesAgree:same,halvesOpposite:reversal,eligibleSeeds:nonempty,seedsAgree:sameOrder};
}
export function diagnostics(rows){
  const list=['both','full'];
  const measures={};
  for(const name of list){
    measures[name]={
      calls:paired(rows,name,t=>t.calls,'throughput'),
      peak:paired(rows,name,t=>t.peak[3],'peak'),
      ms:paired(rows,name,t=>t.ms,'ms'),
      sensitivity:sensitivity(rows,name),
      wood:compare(rows.filter(r=>r.meta.exam.endsWith('統一木DF')),name)
    };
  }
  const common=rows.filter(r=>r.scores.hand&&r.scores.formation&&r.scores.repeat);
  const controls={};
  if(common.length){
    assert(common.every(r=>r.seed===0));
    for(const name of ['both','full','hand','formation','repeat'])controls[name]=compare(common,name);
  }
  return {measures,controls};
}
