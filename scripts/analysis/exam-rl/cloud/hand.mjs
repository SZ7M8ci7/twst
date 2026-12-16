// Warm-start each reachable V9 hand actor. Antithetic perturbations have
// common draws within a pair. The original weights are always an option.
import assert from 'node:assert/strict';
import {categories} from '../v9-training.mjs';
import {random} from '../policy.mjs';
import {baseline,original,digest} from './model.mjs';
import {config,runner,pooled,write,read,mean,clip,rounded} from './io.mjs';
const {steps,pairs,batch,perGroup,offset}=config.training;
assert(steps>=4&&steps<=256&&pairs>0&&pairs<=8&&batch>0&&batch<=32);
const g=Number(process.argv[2]),role=categories[g];
assert(role);
const start=performance.now();
const receipts=[];
const slates=(g===5?[5,6]:[g]).flatMap(i=>{
  const {receipt,rows}=read('collection/teams-'+i+'.json.gz');
  assert.equal(receipt.baseline,baseline);
  assert.deepEqual(receipt.training,config.training);
  assert.equal(receipt.g,i);assert.equal(rows.length,perGroup);
  assert.equal(digest(rows.map(r=>r.meta.hash)),receipt.inputs);
  assert(rows.every((r,j)=>r.meta.category===role&&r.meta.index===84*offset+j*7+i&&r.meta.calibration===(j%6===5)));
  receipts.push(receipt.inputs);
  return rows;
});
const branches=Object.keys(original.hand.models).filter(k=>k===role||k.startsWith(role+'/')).sort();
const gaussian=r=>Math.sqrt(-2*Math.log(1-r()))*Math.cos(2*Math.PI*r());
const patches={},full={},info={};
let train=0,calibration=0;
await pooled(async run=>{
  for(const branch of branches){
    const rows=slates.filter(x=>Object.hasOwn(x.handRoutes,branch));
    const fit=rows.filter(x=>!x.meta.calibration),check=rows.filter(x=>x.meta.calibration);
    assert(fit.length&&check.length,'No data for '+branch);
    const seed='v9-extra-hands/'+offset+'/'+branch;
    const init=original.hand.models[branch],scale=init.map(w=>Math.min(.5,.10+.105*Math.abs(w)));
    const m=init.map(()=>0),v=m.slice(),states=[init],curve=[];
    let w=init.slice(),games=0;
    function one(row,nth,fast,prefix,weights,n){
      const {meta:{index,hash},teams,handRoutes}=row;
      const suffix=handRoutes[branch];
      const alt={'-cover':'-window','-aim':'-rush','-guard':'-tail','-flow':'-surge','':'-save'};
      const policy='learned-hand-v9'+(fast?alt[suffix]:suffix);
      return {type:'hands',index,hash,candidate:teams[nth%teams.length],branch,weights,n,policy,prefix:seed+'/'+prefix+'/'};
    }
    let order;
    const sample=t=>{
      const pos=t%fit.length;
      if(!pos){
        const draw=random(seed+'/order/'+Math.floor(t/fit.length));
        order=fit.map(row=>[draw(),row]).sort((a,b)=>a[0]-b[0]).map(x=>x[1]);
      }
      return order[pos];
    };
    for(let i=0;i<steps;i++){
      const r=random(seed+'/iter/'+i),phase=i/steps,sigma=1.1-.72*phase;
      const n=phase<.375?72:phase<.75?144:300;
      const noise=[],jobs=[];
      for(let j=0;j<batch;j++){
        const z=Array.from({length:pairs},()=>w.map(()=>gaussian(r)));
        const weights=z.flatMap(noise=>[1,-1].map(s=>w.map((x,k)=>x+s*sigma*scale[k]*noise[k])));
        noise.push(z);
        jobs.push(one(sample(i*batch+j),Math.floor(5*r()**2),r()<.5,'grad/'+i+'/'+j,weights,n));
      }
      const result=await run(jobs);
      games+=n*batch*pairs*2;
      const grad=w.map(()=>0),gaps=[];
      for(const [j,row] of result.entries()){
        const scores=row.map(e=>e.reward),mu=mean(scores);
        const spread=Math.max(role.endsWith('ATTACK')?22:role.endsWith('DEFENCE')?58:124,mean(scores.map(x=>Math.abs(x-mu))));
        for(let p=0;p<pairs;p++){
          const delta=scores[p*2]-scores[p*2+1];
          const adv=clip(delta/spread,-2,2)/(batch*pairs*2*sigma);
          gaps.push(Math.abs(delta));
          for(let k=0;k<w.length;k++)grad[k]+=adv*noise[j][p][k];
        }
      }
      w=w.map((x,k)=>{
        const z=grad[k]-.009*(x-init[k])/scale[k];
        m[k]=.85*m[k]+.15*z;v[k]=.96*v[k]+.04*z*z;
        const d=.108*(1-.76*phase)*(m[k]/(1-.85**(i+1)))/(Math.sqrt(v[k]/(1-.96**(i+1)))+1e-6);
        return init[k]+scale[k]*clip((x-init[k])/scale[k]+d,-2.5,2.5);
      });
      curve.push(rounded(mean(gaps)));
      if(i+1===Math.floor(steps/2)||i+1===steps){
        states.push(w.map(rounded));
        console.log(branch,i+1,'updates',games,'battles');
      }
    }
    // Select by independent per-account best-of-300 comparisons, with
    // a cap on the influence of any single rare finish.
    const jobs=check.flatMap(row=>[0,2].map(j=>one(row,j,!!j,'check/'+row.meta.index+'/'+j,states,600)));
    const result=await run(jobs);
    const stats=states.map((_,k)=>{
      const delta=check.map((row,j)=>mean([0,1].map(t=>result[j*2+t][k].peak-result[j*2+t][0].peak)));
      const safe=delta.map(x=>clip(x,-1400,1400));
      const avg=mean(safe),se=Math.sqrt(mean(safe.map(x=>(x-avg)**2))/safe.length);
      return {k,avg:rounded(mean(delta)),robust:rounded(avg),se:rounded(se),criterion:rounded(avg-.45*se),
        wins:delta.filter(x=>x>0).length,losses:delta.filter(x=>x<0).length};
    });
    const best=stats.filter(x=>x.avg>=0).sort((a,b)=>b.criterion-a.criterion)[0];
    if(best.k>0)patches[branch]=states[best.k];
    full[branch]=states.at(-1);
    const checks=600*states.length*jobs.length;
    train+=games;calibration+=checks;
    info[branch]={fit:fit.length,check:check.length,games,checks,stats,chosen:best.k,meanGap:rounded(mean(curve))};
    console.log('V9_HAND',branch,JSON.stringify(info[branch]));
  }
});
write('fitted/hand-'+g+'.json',{g,baseline,runner:runner(),receipts,patches,full,info,train,calibration,seconds:(performance.now()-start)/1000});
