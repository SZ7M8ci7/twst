import {parentPort,workerData} from 'node:worker_threads';
import {api,install,outcome} from './model.mjs';
const key=install(workerData.patch);
let calls=0,best=0,total=0;
const times=[1000,3000,5000,10000],buckets=[0,0,0,0];
const skew=performance.timeOrigin-workerData.origin-workerData.start;
const records=[];
globalThis.__traceV9=host=>{
  const draw=host.trial;
  host.trial=(...args)=>{
    const t=draw.apply(host,args);
    total++;
    const time=skew+performance.now();
    if(time<=workerData.deadline){
      calls++;
      const bucket=time<=times[0]?0:time<=times[1]?1:time<=times[2]?2:3;
      buckets[bucket]++;
      const v=outcome(t);
      if(v>best){best=v;records.push([time,v]);}
    }
    return t;
  };
  return host;
};
const runtime=api.createIslandRuntime(message=>{
  if(message.checkpoint)message.proof={calls,total,buckets,records,key,nonce:message.checkpoint.nonce};
  parentPort.postMessage(message);
});
parentPort.on('message',request=>runtime.handle(request));
