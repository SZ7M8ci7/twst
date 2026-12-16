import assert from 'node:assert/strict';
import {config,read} from './io.mjs';
import {api,baseline,digest,install} from './model.mjs';
import {random} from '../policy.mjs';
import {panel} from './panel.mjs';

export const spec=config.comparison;
export const precheck=config.stage==='check';
export const model=precheck?null:read('model/experiment.json');
const data=model?.patches??{},all=model?.full??{};
if(model){
  assert.equal(model.schema,1);
  assert.equal(model.summary.keys.base,baseline);
  assert.deepEqual(model.config,config.training);
  if(config.stage==='compare')assert.equal(digest(model),config.frozen);
}
export const patches={
  base:{},classic:{},repeat:{},both:data,full:all,
  hand:{hand:all.hand??{}},formation:{formation:all.formation??{},groups:all.groups??{}},
  fixed:{hand:data.hand??{}},fixedAll:{hand:all.hand??{}},
};
export const fingerprints=Object.fromEntries(Object.entries(patches).map(([name,p])=>[name,install(p)]));
assert.equal(install(),baseline);
if(model){
  for(const name of ['both','full'])assert.equal(fingerprints[name],model.summary.keys[name]);
  assert.equal(fingerprints.fixed,model.summary.keys.hand);
  assert.equal(install({formation:data.formation,groups:data.groups}),model.summary.keys.formation);
  install();
}
export const design=panel(spec);
const known=new Set(model?.hashes);
export const verifyInput=meta=>assert(!known.has(meta.hash));
export const marks=[1000,3000,5000,10000];
export const partitions=precheck?4:spec.partitions;
assert(Number.isInteger(partitions)&&partitions>=1&&partitions<=20);
export const selected=entry=>precheck?entry.cell===(3*entry.slot+1)%16:
  spec.focus?[4,5,10].includes(entry.slot):true;
// Keep twelve slots and three 180 s comparisons on each of 16 runners.
// Rotate ownership and growth independently of the measured results.
function assignment(e){
  if(precheck)return e.slot%partitions;
  const setting=Number(e.budget===4)+2*Number(e.levels===10);
  const bucket=(e.slot+setting+e.round)%4+4*((Math.floor(e.cell/4)+e.slot+e.round)%4);
  return bucket%partitions;
}
export const rowsFor=g=>design.filter(e=>selected(e)&&assignment(e)===g);
export const replicates=precheck?1:spec.seeds;
assert([1,2,3,4].includes(replicates));
export function arms(entry,seed){
  const arms=precheck?['base','repeat']:['base','both','full'];
  // The legacy comparator has a cost-first display. Compare only the
  // original no-upgrade conditions so ranking goals remain identical.
  if(spec.classic&&entry.budget===0&&entry.levels===0&&seed===0)arms.push('classic');
  // The extra arms cover half the users in each preset and each
  // budget, using a rule independent of scores and ownership draws.
  const take=(entry.cell%4+Math.floor(entry.cell/8)+entry.g+entry.round)%2===0;
  if(!precheck&&seed===0&&take&&spec.ablation)arms.push('formation','hand','repeat');
  const r=random(entry.tag+'/order/'+entry.index+'/'+seed);
  return arms.map(name=>[r(),name]).sort((a,b)=>a[0]-b[0]).map(x=>x[1]);
}
export const nonce=(entry,seed)=>entry.tag+'/search/'+entry.index+'/'+seed;
export function handKey(input,candidate,kind){
  if(!candidate?.policy?.startsWith('learned-hand-v9'))return null;
  const field=api.field9(input,candidate.challengeIds);
  const w=api.actorWeights9(api.hand,{field},candidate.policy);
  const key=Object.keys(api.hand.models).find(k=>api.hand.models[k]===w);
  assert(key);
  return {key,changed:Object.hasOwn(patches[kind]?.hand??{},key)};
}
