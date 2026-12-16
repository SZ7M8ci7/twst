import assert from 'node:assert/strict';
import {config,pooled,runner,write} from './io.mjs';
import {baseline,digest} from './model.mjs';
const g=Number(process.argv[2]),{perGroup,offset}=config.training;
assert(Number.isInteger(g)&&g>=0&&g<7);
assert(perGroup>0&&perGroup<=1200&&perGroup%12===0&&offset>=2001);
const list=Array.from({length:perGroup},(_,i)=>({
  index:84*offset+7*i+g,sequence:i,calibration:i%6===5
}));
const start=performance.now();
let trials=0;
const rows=await pooled(run=>run(list,(n,r)=>{
  trials+=r.meta.calls;
  if(n%36===0||n===1)console.log(g,n,'/',list.length,trials,'battles',Math.round((performance.now()-start)/1000),'s');
}));
const receipt={baseline,training:config.training,runner:runner(),g,trials,seconds:(performance.now()-start)/1000,
  inputs:digest(rows.map(r=>r.meta.hash))};
write('collection/teams-'+g+'.json.gz',{receipt,rows:rows.map(({meta,teams,handRoutes})=>({meta,teams,handRoutes}))});
write('collection/features-'+g+'.json.gz',{receipt,rows:rows.map(({meta,routes,data})=>({meta,routes,data}))});
console.log('V9_COLLECTION',JSON.stringify(receipt));
