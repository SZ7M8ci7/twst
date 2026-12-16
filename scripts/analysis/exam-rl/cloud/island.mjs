import {parentPort,workerData} from 'node:worker_threads';
import {api,install,outcome} from './model.mjs';
const key=install(workerData.patch);
let calls=0,best=0;
const records=[];
globalThis.__traceV9=host=>{
  const draw=host.trial;
  host.trial=(...args)=>{
    const t=draw.apply(host,args);
    calls++;
    const v=outcome(t);
    if(v>best){
      best=v;
      records.push([performance.timeOrigin-workerData.origin+performance.now()-workerData.start,v]);
    }
    return t;
  };
  return host;
};
const runtime=api.createIslandRuntime(message=>{
  if(message.checkpoint)message.proof={calls,records,key,nonce:message.checkpoint.nonce};
  parentPort.postMessage(message);
});
parentPort.on('message',request=>runtime.handle(request));
