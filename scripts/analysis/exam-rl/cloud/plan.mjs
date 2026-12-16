// Limit the supported presets explicitly; no command text comes from run.json.
import assert from 'node:assert/strict';
import {appendFileSync,existsSync} from 'node:fs';
import {config} from './io.mjs';
const {stage,comparison:x,training:t}=config;
assert(['compare','all','check'].includes(stage));
assert(/^[a-z0-9-]{5,70}$/.test(x.namespace));
assert([4,8,16].includes(x.partitions));
assert([1,2,3,4].includes(x.seeds));
if(process.env.V9_FOCUSED==='yes'){
  assert(stage==='compare'&&x.focus===true&&x.rounds===4&&x.partitions===16);
  assert(!x.classic&&!x.ablation&&x.seeds===2);
}else{
  assert(!x.focus&&[1,2].includes(x.rounds));
}
assert(typeof x.classic==='boolean'&&typeof x.ablation==='boolean');
for(const n of [x.blocks,x.rareBlocks])assert(Number.isInteger(n)&&n>=2&&n<=300);
assert(Number.isInteger(t.offset)&&t.offset>=2001&&t.offset<10000000);
assert(Number.isInteger(t.perGroup)&&t.perGroup>=120&&t.perGroup<=1200&&t.perGroup%12===0);
for(const [n,v,hi] of [[t.batch,1,32],[t.pairs,1,8],[t.steps,4,256]])assert(Number.isInteger(n)&&n>=v&&n<=hi);
if(stage==='compare'){
  assert(/^[a-f0-9]{64}$/.test(config.frozen));
  assert(existsSync(new URL('./v9-extra.json',import.meta.url)));
}
const matrix=Array.from({length:stage==='check'?4:x.partitions},(_,i)=>i);
console.log('V9_PLAN',JSON.stringify(config));
appendFileSync(process.env.GITHUB_OUTPUT,'stage='+stage+'\nparts='+JSON.stringify(matrix)+'\n');
