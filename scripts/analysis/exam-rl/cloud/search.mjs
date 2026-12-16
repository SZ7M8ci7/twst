import assert from 'node:assert/strict';
import {Worker as Thread} from 'node:worker_threads';
import {api,install,parts} from './model.mjs';
import {checkCandidate} from '../hybrid-bench-protocol.mjs';
import {rt} from './model.mjs';

globalThis.self=globalThis;
await import('../../../../artifacts/v9-cloud/runtime/coordinator.mjs');
export const lanes=6;
let nextId=0;
export async function search(input,nonce,patch={},durationMs=10000,mode='v7'){
  const key=install(patch);
  // Each arm transfers a complete model of identical shape to the six threads.
  const packed=Object.fromEntries(parts.map(k=>[k,api[k].models]));
  const id=++nextId;
  const display=api.searchDisplayInput(input,mode);
  const timeline=[],children=[],closing=[],proofs=[];
  let finish,fail,timer;
  const operation=new Promise((ok,no)=>{finish=ok;fail=no;});
  const origin=performance.timeOrigin;
  const start=performance.now();
  const finishBy=mode==='v7'?Date.now()+durationMs-(input.supports.length?1050:700):undefined;
  const elapsed=()=>performance.now()-start;
  globalThis.Worker=class{
    constructor(){
      children.push(this);
      this.t=new Thread(new URL('./island.mjs',import.meta.url),{workerData:{patch:packed,origin,start,deadline:durationMs}});
      this.t.on('error',fail);
      this.t.on('message',data=>{
        if(this.closed)return;
        try{
          if(data.error)throw Error(data.error+' '+(data.diagnostic?.stack??''));
          if(data.checkpoint)proofs.push({...data.proof,lane:data.island});
          this.onmessage({data});
        }catch(e){fail(e);}
      });
    }
    postMessage(d){this.t.postMessage(d);}
    terminate(){if(!this.closed){this.closed=true;closing.push(this.t.terminate());}}
  };
  globalThis.postMessage=d=>{
    if(d.id!==id||d.error)return fail(Error(d.error??'Unexpected operation id'));
    if(d.progress){
      const p=d.progress;
      const rows=input.preset.kind==='BASIC'?api.resultsWithBestBattle(p.results,p.bestBattle):p.results;
      const top=api.rankForDisplay(rows,display,mode==='v7'?'score':'cost')[0]?.candidate;
      if(top&&top!==timeline.at(-1)?.candidate)timeline.push({ms:elapsed(),candidate:top});
    }
    if(d.checkpoint)finish(d.checkpoint);
  };
  try{
    timer=setTimeout(()=>fail(Error('Missing worker checkpoint')),durationMs+30000);
    globalThis.onmessage({data:{method:'start',input:structuredClone(input),id,searchMode:mode,
      continuous:false,benchNonce:nonce,benchLanes:lanes,durationMs,finishBy}});
    const ck=await operation;
    const ms=elapsed();
    assert.equal(ck.parallel.baseNonce,nonce);
    assert.equal(children.length,lanes);
    assert.deepEqual(proofs.map(x=>x.lane).sort(),[0,1,2,3,4,5]);
    assert(proofs.every(p=>p.key===key&&p.calls>=0&&p.records.every(([t])=>t>=0&&t<=ms)));
    const records=proofs.flatMap(p=>p.records).filter(([t])=>t<=durationMs).sort((a,b)=>a[0]-b[0]);
    let best=0;
    const peaks=records.filter(([,v])=>v>best&&Boolean(best=v));
    const at=t=>timeline.findLast(e=>e.ms<=t)?.candidate??null;
    const candidate=at(durationMs);
    if(candidate)checkCandidate(rt,input,candidate);
    return {key,nonce,ms,mode,first:timeline[0]?.ms??null,lanes:proofs.length,peaks,
      throughput:(durationMs>10000?[0,1,2,3,4,5,6]:[0,1,2,3]).map(i=>proofs.reduce((s,p)=>s+p.buckets.slice(0,i+1).reduce((a,b)=>a+b,0),0)),
      total:proofs.reduce((s,p)=>s+p.total,0),
      calls:proofs.reduce((s,p)=>s+p.calls,0),candidate,
      recommendations:[1000,3000,5000,10000].filter(t=>t<=durationMs).map(t=>[t,at(t)])};
  }finally{
    clearTimeout(timer);
    for(const c of children)c.terminate();
    await Promise.allSettled(closing);
  }
}
