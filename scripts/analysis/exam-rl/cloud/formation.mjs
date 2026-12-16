// Finite-action contextual bandit. Evaluate the gradient of expected
// simulated return on each legal slate exactly, with a KL cost to the
// frozen V9 distribution. Update only the two readout vectors.
import assert from 'node:assert/strict';
import {rules} from '../v3-protocol.mjs';
import {eventOf} from '../policy.mjs';
import {random} from '../policy.mjs';
import {api,baseline,original,digest} from './model.mjs';
import {config,read,write,runner,rounded,mean,clip} from './io.mjs';
const start=performance.now();
const {perGroup,offset}=config.training;
const records=[],receipts=[];
for(let g=0;g<7;g++){
  const {receipt,rows}=read('collection/features-'+g+'.json.gz');
  assert.equal(receipt.baseline,baseline);
  assert.deepEqual(receipt.training,config.training);
  assert.equal(receipt.g,g);assert.equal(rows.length,perGroup);
  assert.equal(digest(rows.map(r=>r.meta.hash)),receipt.inputs);
  for(const [j,r] of rows.entries()){
    assert.equal(r.meta.index,84*offset+j*7+g);
    assert.equal(r.meta.calibration,j%6===5);
    assert(r.meta.parents.every(id=>!rules.held.includes(eventOf(id))));
    assert.equal(r.data.length,r.meta.n);
  }
  assert.equal(receipt.trials,rows.reduce((s,r)=>s+r.meta.calls,0));
  records.push(...rows);receipts.push(receipt);
}
assert.equal(new Set(records.map(r=>r.meta.hash)).size,records.length);
const dot=(x,y)=>{let v=0;for(let i=0;i<x.length;i++)v+=x[i]*y[i];return v;};
const softmax=s=>{
  const top=Math.max(...s),z=s.map(x=>Math.exp(x-top)),sum=z.reduce((a,b)=>a+b);
  return z.map(x=>x/sum);
};
function expand(net,x){
  const f=x.map((v,i)=>clip((v-net.center[i])/net.scale[i],-4,4));
  let at=0;
  for(const b of net.bias){
    let v=b;
    for(let i=0;i<x.length;i++)v+=net.hidden[at++]*f[i];
    f.push(Math.tanh(v));
  }
  return f;
}

function fit(kind,route,slates){
  const net=original[kind].models[route];
  const w=net.linear.concat(net.output);
  const native=api.compileActor9(net,net.linear.length);
  const train=[],check=[];
  for(const {meta,data} of slates){
    const rows=data.map(({x,units,hold,scan})=>{
      const source=kind==='formation'?[x]:units;
      const features=source.map(v=>expand(net,v));
      const f=features.length===1?features[0]:w.map((_,j)=>mean(features.map(a=>a[j])));
      const prior=dot(w,f);
      assert(Math.abs(prior-mean(source.map(native)))<1e-6);
      const q=hold===null?scan:.80*hold+.20*scan;
      return {f,prior,q};
    });
    const mu=mean(rows.map(r=>r.q)),dev=Math.max(300,mean(rows.map(r=>Math.abs(r.q-mu))));
    const base=mean(rows.map(r=>r.prior));
    const temp=Math.max(.07,Math.sqrt(mean(rows.map(r=>(r.prior-base)**2)))*.84);
    for(const r of rows){
      r.reward=clip((r.q-mu)/dev,-2.5,2.5);
      r.logit=(r.prior-base)/temp;
    }
    (meta.calibration?check:train).push({rows,temp});
  }
  assert(train.length&&check.length,route);
  const temperatures=train.map(s=>s.temp).sort((a,b)=>a-b);
  const typical=temperatures[Math.floor(train.length/2)];
  const m=w.map(()=>0),v=m.slice(),delta=m.slice();
  const rng=random('v9-extra-formation/'+kind+'/'+route+'/'+offset);
  const iters=160;
  for(let step=0;step<iters;step++){
    const grad=w.map(()=>0);
    const batch=32;
    for(let j=0;j<batch;j++){
      const {rows,temp}=train[Math.floor(rng()*train.length)];
      const correction=rows.map(r=>dot(r.f,delta)/temp);
      const p=softmax(rows.map((r,k)=>r.logit+correction[k]));
      const advantage=rows.map((r,k)=>r.reward-.65*correction[k]);
      const baseline=dot(p,advantage);
      for(let k=0;k<rows.length;k++){
        const factor=p[k]*(advantage[k]-baseline)/batch/temp;
        const x=rows[k].f;
        for(let i=0;i<w.length;i++)grad[i]+=factor*x[i];
      }
    }
    for(let i=0;i<w.length;i++){
      const z=grad[i]-.12*delta[i]/(typical**2);
      m[i]=.88*m[i]+.12*z;
      v[i]=.97*v[i]+.03*z*z;
      delta[i]+=.008*typical*(1-.87*step/iters)*(m[i]/(1-.88**(step+1)))/(Math.sqrt(v[i]/(1-.97**(step+1)))+1e-8);
    }
  }
  const score=(weight,{rows})=>{
    const ranked=rows.map(r=>[dot(r.f,weight),r.q]).sort((a,b)=>b[0]-a[0]);
    const best=n=>Math.max(...ranked.slice(0,n).map(t=>t[1]));
    return {value:.25*best(1)+.25*best(3)+.5*best(5),hit:Number(best(5)===best(ranked.length))};
  };
  const ref=check.map(s=>score(w,s));
  const model=alpha=>({...net,linear:net.linear.map((x,j)=>rounded(x+alpha*delta[j])),
    output:net.output.map((x,j)=>rounded(x+alpha*delta[net.linear.length+j]))});
  const stats=[0,.5,1].map(alpha=>{
    const updated=model(alpha),curr=alpha?updated.linear.concat(updated.output):w;
    const results=check.map(s=>score(curr,s));
    const gaps=results.map((x,i)=>x.value-ref[i].value);
    const safe=gaps.map(x=>clip(x,-1800,1800));
    const avg=mean(safe),se=Math.sqrt(mean(safe.map(x=>(x-avg)**2))/safe.length);
    return {alpha,avg:rounded(mean(gaps)),robust:rounded(avg),se:rounded(se),criterion:rounded(avg-.45*se),
      hit:results.reduce((n,x)=>n+x.hit,0),wins:gaps.filter(x=>x>0).length,losses:gaps.filter(x=>x<0).length};
  });
  const best=stats.filter(s=>s.avg>=0&&s.hit>=stats[0].hit-1).sort((a,b)=>b.criterion-a.criterion)[0];
  const info={train:train.length,check:check.length,iterations:iters,stats,chosen:best.alpha,shift:rounded(Math.hypot(...delta))};
  console.log('V9_FIT',kind,route,JSON.stringify(info));
  return {info,full:model(1),chosen:best.alpha?model(best.alpha):null};
}
const patches={formation:{},groups:{}},full={formation:{},groups:{}},info={formation:{},groups:{}};
for(const kind of Object.keys(patches)){
  for(const route of Object.keys(original[kind].models)){
    const subset=records.filter(r=>kind==='formation'?r.routes.includes(route):r.meta.category===route);
    if(!subset.length){assert(kind==='formation'&&route==='ATTACK');continue;}
    const result=fit(kind,route,subset);
    if(result.chosen)patches[kind][route]=result.chosen;
    full[kind][route]=result.full;
    info[kind][route]=result.info;
  }
}
const manifest=records.map(r=>r.meta);
write('fitted/formation.json',{baseline,runner:runner(),patches,full,info,receipts,manifest,seconds:(performance.now()-start)/1000});
