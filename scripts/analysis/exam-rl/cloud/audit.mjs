import assert from 'node:assert/strict';
import {read,write,runner,pooled} from './io.mjs';
import {digest} from './model.mjs';
import {spec,model,precheck,rowsFor,replicates,arms,nonce,fingerprints} from './experiment.mjs';
import {sparse} from './panel.mjs';
const g=Number(process.argv[2]);
const data=read('search/search-'+g+'.json.gz');
const {rows}=data;
const start=performance.now();
assert.equal(data.frozen,digest(model));assert.deepEqual(data.spec,spec);
assert.equal(data.g,g);assert.deepEqual(data.fingerprints,fingerprints);
assert.equal(rows.length,rowsFor(g).length*replicates);
const requests=[],refs=[];
for(const r of rows){
  const {meta,seed,scores}=r;
  assert.deepEqual(r.order,arms(meta,seed));
  assert.equal(r.nonce,nonce(meta,seed));
  r.audits={};
  const blocks=precheck?3:sparse(meta)?spec.rareBlocks:spec.blocks;
  assert(Number.isInteger(blocks)&&blocks>=2&&blocks<=1000);
  for(const arm of [...r.order,...(precheck?[]:['fixed','fixedAll'])]){
    const candidate=scores[arm]?.candidate??(arm.startsWith('fixed')?scores.base.candidate:null);
    requests.push({meta,seed,candidate,arm,blocks});
    refs.push([r,arm]);
  }
}
const result=await pooled(run=>run(requests,(n)=>{if(n%10===0)console.log('Audited',n,'/',requests.length);}),4,'./audit-worker.mjs');
for(const [i,res] of result.entries()){
  const [r,arm]=refs[i];
  assert.equal(res.key,fingerprints[arm]);
  assert.equal(res.action,digest(requests[i].candidate));
  assert.equal(res.peaks.length,requests[i].candidate?requests[i].blocks:0);
  if(!arm.startsWith('fixed'))assert.deepEqual(res.route,r.scores[arm].route);
  r.audits[arm]=res;
}
for(const r of rows){
  const audits=Object.values(r.audits);
  assert.equal(new Set(audits.map(a=>a.prefix)).size,1);
  for(const arm of ['fixed','fixedAll']){
    const counter=r.audits[arm];
    if(!counter)continue;
    assert.equal(counter.action,r.audits.base.action);
    if(!counter.route?.changed)assert.deepEqual(counter.peaks,r.audits.base.peaks);
  }
  for(const a of audits)for(const b of audits){
    if(a.action===b.action&&a.key===b.key)assert.deepEqual(a.peaks,b.peaks);
  }
}
const report={...data,rows,auditor:runner(),auditSeconds:(performance.now()-start)/1000};
write('rows/part-'+g+'.json.gz',report);
console.log('V9_AUDIT',rows.length,'pairs',result.reduce((s,r)=>s+r.games,0),'games',report.auditSeconds,'s');
