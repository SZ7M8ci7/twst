// The unit of inference is an account. Seeds and replay blocks for a
// single account are never counted as independent users.
import assert from 'node:assert/strict';
import {random} from '../policy.mjs';
import {mean} from './io.mjs';

export const rnd=(n,k=4)=>n===null?null:Math.round(n*10**k)/10**k;
export const ratio=(a,b)=>a>0?(b/a-1)*100:null;
export const score=(audit,horizon=300)=>audit.games?mean(horizon===300?audit.peaks:audit.peaks30):0;
export function label(a,b){
  assert(a>=0&&b>=0);
  if(!a&&!b)return 'empty';
  const threshold=.005*a;
  if(b-a>threshold+1e-8)return 'win';
  if(a-b>threshold+1e-8)return 'loss';
  return 'tie';
}
export function counts(pairs){
  const tally={win:0,tie:0,loss:0,empty:0};
  for(const {a,b} of pairs)tally[label(a,b)]++;
  return tally;
}
const quantile=(x,p)=>x[Math.min(x.length-1,Math.floor(p*x.length))];
export function summary(pairs){
  assert(pairs.length);
  const a=mean(pairs.map(e=>e.a)),b=mean(pairs.map(e=>e.b));
  const delta=pairs.map(e=>e.b-e.a).sort((x,y)=>x-y);
  const med=(delta[(delta.length-1)>>1]+delta[delta.length>>1])/2;
  return {n:pairs.length,a:rnd(a),b:rnd(b),delta:rnd(b-a),relative:rnd(ratio(a,b)),median:rnd(med),
    meanAbs:rnd(mean(delta.map(Math.abs))),p10:rnd(quantile(delta,.1)),p90:rnd(quantile(delta,.9)),...counts(pairs)};
}
export const group=(list,key)=>Object.groupBy(list,key);
export function interval(pairs,key,B=10000){
  const r=random('v9-bootstrap/'+key);
  const strata=Object.values(group(pairs,p=>p.meta.slot));
  if(strata.every(s=>s.length===1))return {replicates:0,points:null,percent:null};
  const points=[],pct=[];
  for(let rep=0;rep<B;rep++){
    let a=0,b=0;
    for(const s of strata)for(let i=0;i<s.length;i++){
      const p=s[Math.floor(r()*s.length)];a+=p.a;b+=p.b;
    }
    points.push((b-a)/pairs.length);
    if(a>0)pct.push(ratio(a,b));
  }
  function bounds(values){
    if(values.length!==B)return null;
    values.sort((a,b)=>a-b);
    return [.025,.975].map(p=>rnd(quantile(values,p)));
  }
  return {replicates:B,points:bounds(points),percent:bounds(pct)};
}
export function byAccount(rows,arm,horizon=300,base='base'){
  const pairs=rows.filter(r=>r.audits[arm]&&r.audits[base]).map(r=>({
    a:score(r.audits[base],horizon),b:score(r.audits[arm],horizon),seed:r.seed,meta:r.meta
  }));
  return Object.values(group(pairs,r=>r.meta.id)).map(p=>{
    const a=mean(p.map(e=>e.a)),b=mean(p.map(e=>e.b));
    return {a,b,meta:p[0].meta,seeds:p,result:label(a,b)};
  });
}
export function compare(rows,arm,base='base',horizon=300){
  const p=byAccount(rows,arm,horizon,base);
  const direct=p.flatMap(e=>e.seeds);
  const stable=p.filter(e=>e.seeds.length>1&&e.seeds.every(z=>label(z.a,z.b)!=='empty'));
  return {...summary(p),ci:interval(p,arm+'/'+base+'/'+horizon),perSeed:counts(direct),
    stable:{n:stable.length,bothAtLeast:stable.filter(e=>e.seeds.every(z=>label(z.a,z.b)!=='loss')).length,
      anyLoss:stable.filter(e=>e.seeds.some(z=>label(z.a,z.b)==='loss')).length,
      allLoss:stable.filter(e=>e.seeds.every(z=>label(z.a,z.b)==='loss')).length},
    perSeedAbs:rnd(mean(direct.map(e=>Math.abs(e.b-e.a))))};
}
export function splitBy(rows,arm,fn){
  const p=byAccount(rows,arm);
  return Object.fromEntries(Object.entries(group(p,x=>fn(x.meta))).map(([k,x])=>[k,summary(x)]));
}
export function pairedChecks(){
  assert.equal(label(20000,20100),'tie');assert.equal(label(20000,19900),'tie');
  assert.equal(label(20000,20101),'win');assert.equal(label(20000,19899),'loss');
  assert.equal(label(0,0),'empty');assert.equal(label(0,1),'win');assert.equal(label(1,0),'loss');
  const mock=(a,b,seed)=>({seed,meta:{id:12,slot:9},audits:{base:{games:600,peaks:[a,a]},new:{games:600,peaks:[b,b]}}});
  const p=byAccount([mock(80,82,0),mock(120,118,1)],'new');
  assert.equal(p.length,1);assert.equal(p[0].result,'tie');assert.equal(p[0].a,100);
  assert.equal(interval(p,'unit-test',100).points,null);
  assert.deepEqual(interval([...p,...p],'unit-test',100).points,[0,0]);
}
