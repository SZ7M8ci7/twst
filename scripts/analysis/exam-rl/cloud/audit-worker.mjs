import {parentPort} from 'node:worker_threads';
import assert from 'node:assert/strict';
import {api,rt,digest,install,outcome} from './model.mjs';
import {patches,fingerprints,handKey,spec} from './experiment.mjs';
import {checkCandidate} from '../hybrid-bench-protocol.mjs';
import {account} from './panel.mjs';

// Full public simulation. Scoring starts only after timed searches have
// terminated. Neither the chosen deck nor its plan can be changed here.
const host=api.createResourceBattleHost(false);
parentPort.on('message',async ({meta,seed,candidate,arm,blocks})=>{
  const key=install(patches[arm]);
  assert.equal(key,fingerprints[arm]);
  const {input}=account(spec,meta);
  assert.equal(digest(input),meta.hash);
  const prefix=meta.tag+'/external/'+meta.index+'/'+seed+'/';
  const peaks=[],peaks30=[];
  let total=0,won=0;
  if(candidate){
    checkCandidate(rt,input,candidate);
    const before=digest(candidate);
    await host.prepare(input,candidate);
    for(let i=0;i<blocks;i++){
      let peak=0;
      for(let j=0;j<300;j++){
        const v=outcome(host.trial(prefix+(300*i+j),candidate.policy));
        assert(Number.isFinite(v));
        total+=v;won+=Number(v>0);peak=Math.max(peak,v);
        if(j===29)peaks30.push(peak);
      }
      peaks.push(peak);
    }
    assert.equal(digest(candidate),before);
  }
  parentPort.postMessage({key,peaks,peaks30,total,won,route:handKey(input,candidate,arm),prefix,
    games:candidate?blocks*300:0,action:digest(candidate)});
});
