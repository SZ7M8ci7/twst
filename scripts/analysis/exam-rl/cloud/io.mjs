import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {gzipSync,gunzipSync} from 'node:zlib';
import os from 'node:os';
import {dirname,join} from 'node:path';

export const config=JSON.parse(readFileSync(new URL(process.env.V9_FOCUSED==='yes'?'./focus.json':'./run.json',import.meta.url)));
export const root='artifacts/v9-cloud';
export const clip=(n,a,b)=>Math.min(b,Math.max(a,n));
export const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
export const rounded=n=>Math.round(n*1e7)/1e7;
export const runner=()=>({commit:process.env.GITHUB_SHA,job:process.env.GITHUB_JOB,run:process.env.GITHUB_RUN_ID,
  attempt:process.env.GITHUB_RUN_ATTEMPT,cpu:os.cpus()[0].model,cpus:os.availableParallelism(),node:process.version});
export function write(name,object){
  const file=join(root,name);
  mkdirSync(dirname(file),{recursive:true});
  const text=JSON.stringify(object,(_,x)=>{
    if(typeof x==='number')assert(Number.isFinite(x),'invalid result');
    return x;
  });
  writeFileSync(file,name.endsWith('.gz')?gzipSync(text,{level:3}):text+'\n');
}
export function read(name){
  const bytes=readFileSync(join(root,name));
  return JSON.parse(name.endsWith('.gz')?gunzipSync(bytes):bytes);
}

// Fixed ordering once the workers report, including after runner rescheduling.
export async function pooled(callback,limit=4,worker="./train-worker.mjs"){
  const threads=Array.from({length:Math.min(os.availableParallelism(),limit)},()=>
    new Worker(new URL(worker,import.meta.url)));
  const run=async(list,progress=()=>{})=>{
    const results=[];
    let next=0,done=0;
    await Promise.all(threads.map(w=>new Promise((ok,fail)=>{
      let index;
      const clean=()=>{w.off('error',fail);w.off('message',record);w.off('exit',exit);};
      const exit=code=>fail(Error('Worker stopped with '+code));
      const send=()=>{
        if(next>=list.length){clean();ok();return;}
        index=next++;w.postMessage(list[index]);
      };
      const record=result=>{
        try{results[index]=result;progress(++done,result);send();}catch(e){fail(e);}
      };
      w.on('error',fail).on('message',record).on('exit',exit);send();
    })));
    assert.equal(results.length,list.length);
    return results;
  };
  try{return await callback(run);}
  finally{await Promise.allSettled(threads.map(w=>w.terminate()));}
}
