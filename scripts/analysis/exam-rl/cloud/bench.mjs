import assert from 'node:assert/strict';
import {runner,write} from './io.mjs';
import {digest,rt} from './model.mjs';
import {keys} from '../hybrid-bench-protocol.mjs';
import {search} from './search.mjs';
import {account} from './panel.mjs';
import {spec,model,rowsFor,marks,patches,fingerprints,nonce,replicates,arms,verifyInput,handKey} from './experiment.mjs';
import {release} from '../monthly-data.mjs';
import {rules} from '../v3-protocol.mjs';

const g=Number(process.argv[2]),rows=[],host=runner();
const accounts=rowsFor(g);
assert(accounts.length);
const started=performance.now();
const frozen=digest(model);
const trace={host,g,spec,frozen,fingerprints};
console.log('V9_BENCH',JSON.stringify({...trace,accounts:accounts.length}));
for(const entry of accounts){
  const {input,meta}=account(spec,entry);
  verifyInput(meta);
  for(let seed=0;seed<replicates;seed++){
    const order=arms(entry,seed),runNonce=nonce(entry,seed),scores={};
    for(const name of order){
      const classic=name==='classic';
      const result=await search(input,runNonce,patches[name],classic?180000:10000,classic?'heuristic':'v7');
      const {candidate,first,ms,peaks,lanes,calls,throughput,total,key}=result;
      assert.equal(key,fingerprints[name]);
      assert.equal(lanes,6);assert(calls>0&&calls===throughput.at(-1));
      assert.equal(digest(input),meta.hash);
      const peak=(classic?[...marks,30000,60000,180000]:marks).map(t=>peaks.findLast(([ms])=>ms<=t)?.[1]??0);
      const action=candidate?keys(candidate):null;
      const newCards=candidate?.cards.filter(c=>!c.support&&release(rt.catalog[c.name])>rules.cutoff).length??0;
      scores[name]={candidate,action,first,ms,peak,calls,throughput,total,lanes,key,newCards,
        route:handKey(input,candidate,name),cost:candidate?.cost??null};
    }
    rows.push({meta,seed,order,nonce:runNonce,scores});
    console.log('V9_TIMING',meta.id,seed,order.map(n=>n+'='+scores[n].calls).join(' '),Math.round((performance.now()-started)/1000)+' s');
    write('search/search-'+g+'.json.gz',{...trace,rows,seconds:(performance.now()-started)/1000});
  }
}
