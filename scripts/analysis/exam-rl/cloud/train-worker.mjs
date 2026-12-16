// A candidate's proposal stream never has access to the verification draws.
import assert from 'node:assert/strict';
import {parentPort} from 'node:worker_threads';
import {trainingJob} from '../v9-training.mjs';
import {checkCandidate,keys} from '../hybrid-bench-protocol.mjs';
import {api,rt,original,outcome,digest} from './model.mjs';
import {rounded} from './io.mjs';

const host=api.createResourceBattleHost(true);
const never=()=>false;
let active;
globalThis.__observeV9=controller=>{active=controller;};

function play(policy,prefix,n){
  let a=0,b=0,c=0,total=0,near=0,peak=0,block=0;
  for(let j=0;j<n;j++){
    const result=host.trial(prefix+j,policy),v=outcome(result);
    total+=v;near=Math.max(near,result.fitness??v);
    if(v>a){c=b;b=a;a=v;}else if(v>b){c=b;b=v;}else if(v>c)c=v;
    block=Math.max(block,v);
    if(j%300===299){peak+=block;block=0;}
  }
  const reward=a?.76*a+.16*b+.065*c+.015*total/n:Math.min(1800,.065*near);
  assert(Number.isFinite(reward));
  return {reward,peak:n%300===0?peak/(n/300):a};
}
const modelKey=(models,w)=>Object.keys(models).find(k=>models[k]===w);
async function slate({index,sequence,calibration}){
  const job=trainingJob(rt,index),{input,seed,category}=job;
  assert(!api.validateInput(input,rt.catalog));
  if(!calibration)assert.equal(job.split,'train');
  const ids=api.challengeVariants(input)[0],field=api.field9(input,ids);
  const {kind,unified,mixed}=field,df=kind==='DEFENCE',bs=kind==='BASIC';
  const lane=Number.parseInt(digest([seed,'lane']).slice(0,4),16)%2;
  const formation=original.formation.models;
  const routes=[...new Set([false,true].map(b=>modelKey(formation,api.actorFor9(formation,input,b))))];
  assert(routes.every(Boolean));
  const actor=api.formation9(input,rt.catalog,formation[routes[sequence%routes.length]],seed+'/extend',never);
  const group=api.groupProposals9(input,rt.catalog,never,[sequence%4]);
  const compile=api.compile9(field,rt.catalog);
  const proposals=df?api.defenceProposals:bs?api.basicProposals:api.attackProposals;
  const policies=df?unified?['-window','-tail','-cover','-aim','']:['','-push','-guard']:
    bs?['','-flow','-surge','-aim']:unified?['-save','-flow','-tail','-surge']:['-aim','-surge','-tail',''];
  const selected='learned-hand-v9'+policies[parseInt(digest([seed,'plan']).slice(0,6),16)%policies.length];
  const seen=new Set(),entries=[];
  function take(generator,n){
    let offered=0;
    for(const c of generator){
      if(++offered>48)break;
      if(!c||c.cost||c.challengeIds.length!==ids.length||ids.some(id=>!c.challengeIds.includes(id)))continue;
      const action=api.withPolicy(c,selected),id=keys(action).loadout;
      if(seen.has(id))continue;
      checkCandidate(rt,input,action);
      seen.add(id);entries.push({action});
      if(!--n)break;
    }
  }
  take(actor.propose(lane),7);
  take(proposals(input,rt.catalog,seed+'/baseline',never,lane),6);
  take(group,4);
  let calls=0;
  async function measure(entry,verify=false){
    const {action}=entry;
    await host.prepare(input,action);
    const n=verify?(unified&&field.attacking?600:300):(unified&&field.attacking?96:54);
    const v=play(action.policy,seed+(verify?'/hold/':'/scan/'),n);
    entry[verify?'hold':'scan']=v.reward;
    calls+=n;
  }
  for(const e of entries)await measure(e);
  const rank=()=>entries.slice().sort((a,b)=>b.scan-a.scan);
  const first=rank();
  assert(first.length>=2);
  const move=(df?api.defenceMoves:bs?api.basicMoves:api.attackMoves)(input,rt.catalog,never);
  for(const [i,e] of first.slice(0,2).entries()){
    take(actor.improve(e.action,(sequence+i)%4),4);
    take(move(e.action,(sequence+i)%8),4);
  }
  if(field.attacking)take(api.partnerMoves9(input,rt.catalog,never)(first[0].action,sequence%4,6),4);
  for(const e of entries.slice(first.length))await measure(e);
  const finalists=rank().slice(0,7);
  for(const e of finalists)await measure(e,true);
  const teams=finalists.sort((a,b)=>b.hold-a.hold).map(e=>e.action);
  const data=entries.map(e=>{
    const cards=e.action.cards.map(compile);
    const x=api.formationFeatures9(field,cards);
    const units=cards.map((_,i)=>api.unitFeatures9(field,api.resolve9(cards,i)).map(rounded));
    assert.equal(x.length,api.formationNames9.length);
    assert(units.every(u=>u.length===api.groupNames9.length));
    return {x:x.map(rounded),units,scan:rounded(e.scan),hold:e.hold===undefined?null:rounded(e.hold)};
  });
  const handRoutes={};
  for(const suffix of ['', '-aim','-guard',df?'-cover':'-flow']){
    const w=api.actorWeights9(api.hand,{field},'learned-hand-v9'+suffix);
    const route=modelKey(api.hand.models,w);
    if(!Object.hasOwn(handRoutes,route))handRoutes[route]=suffix;
  }
  const meta={index,category,hash:job.hash,calibration,parents:job.parents,ssrs:job.ssrs,mixed,
    wood:field.elements9.length>0&&field.elements9.every(x=>x==='木'),calls,n:entries.length};
  return {meta,routes,teams,handRoutes,data};
}

async function hands({index,hash,candidate,branch,weights,policy,prefix,n}){
  const job=trainingJob(rt,index);
  assert.equal(job.hash,hash);
  const c=api.withPolicy(candidate,policy);
  active=null;
  await host.prepare(job.input,c);
  assert(active);
  assert.equal(api.actorWeights9(api.hand,active.b,policy),api.hand.models[branch],branch);
  return weights.map(w=>{active.update(w);return play(policy,prefix,n);});
}

parentPort.on('message',async task=>{
  parentPort.postMessage(await (task.type==='hands'?hands(task):slate(task)));
});
