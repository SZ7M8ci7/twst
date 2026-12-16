// Freeze both a historical-calibration selection and an unfiltered final
// iterate. Never consult a held-out score to decide which weights to save.
import assert from 'node:assert/strict';
import {write,read,runner,config} from './io.mjs';
import {original,baseline,install,digest,parts} from './model.mjs';
import {rules} from '../v3-protocol.mjs';
import {eventOf} from '../policy.mjs';
const f=read('fitted/formation.json');
assert.equal(f.baseline,baseline);
const {patches,full,info,receipts,manifest}=f;
const inputs=receipts.map(x=>x.inputs);
patches.hand={};full.hand={};info.hand={};
let handTrain=0,handCheck=0;
const timing=[];
for(let g=0;g<6;g++){
  const h=read('fitted/hand-'+g+'.json');
  assert.equal(h.baseline,baseline);
  assert.deepEqual(h.receipts,g===5?inputs.slice(5):[inputs[g]]);
  Object.assign(patches.hand,h.patches);
  Object.assign(full.hand,h.full);Object.assign(info.hand,h.info);
  handTrain+=h.train;handCheck+=h.calibration;
  timing.push({g,seconds:h.seconds,runner:h.runner});
}
const handKeys=Object.keys(original.hand.models).filter(k=>k.includes('/'));
assert.deepEqual(Object.keys(full.hand).sort(),handKeys.sort());
const formationSets=[false,true].map(cal=>manifest.filter(x=>x.calibration===cal));
const shape=rows=>({accounts:rows.length,actions:rows.reduce((n,r)=>n+r.n,0),battles:rows.reduce((n,r)=>n+r.calls,0)});
const [fit,calibration]=formationSets.map(shape);
const parents=[...new Set(manifest.flatMap(x=>x.parents))].sort();
assert(!parents.some(id=>rules.held.includes(eventOf(id))));
const hashes=manifest.map(x=>x.hash);
assert.equal(new Set(hashes).size,hashes.length);
const keys={base:baseline,formation:install({formation:patches.formation,groups:patches.groups}),
  hand:install({hand:patches.hand}),both:install(patches),full:install(full)};
assert.equal(install(),baseline);
const changed=Object.fromEntries(parts.map(k=>[k,Object.keys(patches[k])]));
const summary={keys,changed,train:{formation:fit,hand:handTrain,total:fit.battles+handTrain},
  calibration:{formation:calibration,hand:handCheck,total:calibration.battles+handCheck},
  cutoff:rules.cutoff,held:rules.held,parents:parents.length,
  durations:{collection:receipts.map(r=>r.seconds),hand:timing.map(t=>t.seconds),formation:f.seconds}};
const artifact={schema:1,config:config.training,runner:runner(),summary,receipts,timing,parents,hashes,patches,full,info};
write('model/experiment.json',artifact);
write('model/training-manifest.json',manifest);
console.log('V9_TRAINING',JSON.stringify(summary));
console.log('V9_FROZEN_SHA256',digest(artifact));
