// Equal budgets for proposals and simulation. This isolated experiment
// does not run the timed scheduler or use an updated hand policy.
import assert from 'node:assert/strict';
import {parentPort} from 'node:worker_threads';
import {api,rt,baseline,install,digest,outcome} from './model.mjs';
import {checkCandidate} from '../hybrid-bench-protocol.mjs';
import {account,sparse} from './panel.mjs';
import {read,mean} from './io.mjs';
const model=read('model/experiment.json');
const host=api.createResourceBattleHost(false),stop=()=>false;
const sets={base:{},selected:model.patches,full:model.full};
const sources=['primary','counter','group'];
function sample(input,stream,policy){
  const picked=[];
  for(const c of stream){
    const test=api.withPolicy(c,policy);
    checkCandidate(rt,input,test);
    const id=digest([test.cards,test.policy,test.challengeIds,test.preferredPlan,test.preferredPlanMode]);
    if(!picked.some(e=>e.id===id))picked.push({id,test});
    if(picked.length===6)break;
  }
  assert.equal(picked.length,6);
  return picked;
}
parentPort.on('message',async({spec,entry})=>{
  const {input,meta}=account(spec,{...entry,budget:0,levels:0});
  assert(!model.hashes.includes(meta.hash));
  const {kind}=input.preset,guest=!!input.supports.length;
  const suffix=kind==='ATTACK'?(guest?'-save':'-tail'):kind==='DEFENCE'&&guest?'-tail':'';
  const policy='learned-hand-v9'+suffix;
  const prefix=entry.tag+'/'+entry.index+'/';
  const methods={};
  const decks=new Map();
  for(const [name,p] of Object.entries(sets)){
    install({formation:p.formation??{},groups:p.groups??{}});
    const buckets={};
    for(const t of sources){
      const alternate=t==='counter';
      const stream=t==='group'?api.groupProposals9(input,rt.catalog,stop):
        api.formation9(input,rt.catalog,api.actorFor9(api.formation.models,input,alternate),prefix+'propose/'+t,stop).propose(Number(alternate));
      const picked=sample(input,stream,policy);
      for(const {id,test} of picked)decks.set(id,test);
      buckets[t]=picked.map(x=>x.id);
    }
    methods[name]=buckets;
  }
  // Use the unmodified V9 simulator/hand coefficients for all arms.
  assert.equal(install(),baseline);
  const cache={screen:new Map(),confirm:new Map()};
  const scale=sparse(meta)?3:1;
  let games=0;
  async function score(id,stage){
    if(cache[stage].has(id))return cache[stage].get(id);
    const c=decks.get(id);
    await host.prepare(input,c);
    const n=scale*(stage==='screen'?spec.screen:spec.blocks);
    const peaks=[];
    const tag=prefix+stage+'/';
    for(let b=0;b<n;b++){
      let best=0;
      for(let j=0;j<300;j++)best=Math.max(best,outcome(host.trial(tag+(300*b+j),c.policy)));
      peaks.push(best);
    }
    games+=n*300;
    const v=mean(peaks);assert(Number.isFinite(v));cache[stage].set(id,v);return v;
  }
  for(const id of decks.keys())await score(id,'screen');
  const results={};
  for(const [name,buckets] of Object.entries(methods)){
    results[name]={};
    const pooled=sources.flatMap(k=>buckets[k]);
    for(const [source,ids] of Object.entries({...buckets,pooled})){
      const screen=cache.screen;
      const leader=ids.slice().sort((x,y)=>screen.get(y)-screen.get(x))[0];
      const value=await score(leader,'confirm');
      results[name][source]={leader,value,distinct:new Set(ids).size,ids};
    }
  }
  parentPort.postMessage({meta,policy,games,results,screened:decks.size,confirmed:cache.confirm.size});
});
