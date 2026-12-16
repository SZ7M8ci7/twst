// This snapshot carries only the trainable vectors. Recover fixed feature
// transforms from V9 and regenerate the historical input hashes in the cloud.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {config,write,read} from './io.mjs';
import {original,baseline,digest,install,rt} from './model.mjs';
import {trainingJob} from '../v9-training.mjs';

const map=(obj,f)=>Object.fromEntries(Object.entries(obj).map(([k,v])=>[k,f(v,k)]));
function project(patch,expand=false){
  return map(patch,(branches,kind)=>kind==='hand'?branches:map(branches,(net,key)=>{
    const {linear,output}=net;
    return expand?{...original[kind].models[key],linear,output}:{linear,output};
  }));
}
function pack(data){
  const {hashes,patches,full}=data;
  return {sha256:digest(data),model:{...data,hashes:digest(hashes),patches:project(patches),full:project(full)}};
}
function restore(archive,training=config.training){
  const {model,sha256}=archive;
  assert.deepEqual(model.config,training);assert.equal(model.summary.keys.base,baseline);
  const hashes=[];
  const {perGroup,offset}=model.config;
  assert(Number.isInteger(perGroup)&&perGroup>0&&perGroup<=1200&&perGroup%12===0&&offset>=2001);
  for(let g=0;g<7;g++){
    const part=Array.from({length:perGroup},(_,i)=>trainingJob(rt,84*offset+7*i+g).hash);
    assert.equal(digest(part),model.receipts[g].inputs);
    hashes.push(...part);
  }
  assert.equal(digest(hashes),model.hashes);
  const result={...model,hashes,patches:project(model.patches,true),full:project(model.full,true)};
  assert.equal(digest(result),sha256);
  assert.equal(install(result.patches),model.summary.keys.both);
  assert.equal(install(result.full),model.summary.keys.full);
  assert.equal(install(),baseline);
  console.log('V9_RESTORED',sha256,hashes.length);
  return result;
}
if(process.argv[2]==='pack'){
  const data=read('model/experiment.json');
  const snapshot=pack(data);
  assert.deepEqual(restore(snapshot),data);
  write('snapshot/v9-extra.json',snapshot);
  const txt=JSON.stringify(snapshot);
  // Keep each chunk individually parseable and avoid multibyte splitting.
  for(let i=0;i<txt.length;i+=3200)console.log('V9_ARCHIVE',JSON.stringify(txt.slice(i,i+3200)));
  console.log('V9_ARCHIVE_DIGEST',digest(snapshot),txt.length);
}else if(process.argv[2]==='diagnostic'){
  const snapshot=JSON.parse(readFileSync(new URL('./v9-extra.json',import.meta.url)));
  const fixed=JSON.parse(readFileSync(new URL('./fixed.json',import.meta.url)));
  assert.equal(snapshot.sha256,fixed.frozen);
  write('model/experiment.json',restore(snapshot,snapshot.model.config));
}else{
  assert.equal(config.stage,'compare');
  const snapshot=JSON.parse(readFileSync(new URL('./v9-extra.json',import.meta.url)));
  assert.equal(snapshot.sha256,config.frozen);
  write('model/experiment.json',restore(snapshot));
}
