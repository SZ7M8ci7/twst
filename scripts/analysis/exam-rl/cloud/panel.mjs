import assert from 'node:assert/strict';
import {makeMany} from '../many-hands.mjs';
import {random,eventOf} from '../policy.mjs';
import {rules} from '../v3-protocol.mjs';
import {api,rt,digest} from './model.mjs';

// Every block of 192 contains 16 ownership/growth cells x 12 exam
// slots. Both unified ATK slots map to the one held-out ATK preset.
// Choose hand size from the least used compatible sizes before any play.
export function panel(spec){
  const {namespace,rounds}=spec;
  assert(/^[a-z0-9-]{5,70}$/.test(namespace)&&Number.isInteger(rounds)&&rounds>=1&&rounds<=8);
  const rng=random(namespace+'/design'),list=[];
  const used=Array(101).fill(0),perRole=Array.from({length:6},()=>Array(101).fill(0));
  for(let round=0;round<rounds;round++){
    for(let cell=0;cell<16;cell++)for(let slot=0;slot<12;slot++){
      const g=slot%6,half=Math.floor(slot/6);
      const choices=[];
      for(let d=0;d<=100;d++){
        const rep=(13*(cell-7*d-6*g)%16+16)%16;
        if((rep+Math.floor(d/2)+g)%2!==half)continue;
        choices.push({d,rep,key:used[d]*1000+perRole[g][d]*10+rng()});
      }
      const {d,rep}=choices.sort((a,b)=>a.key-b.key)[0];
      used[d]++;perRole[g][d]++;
      const growth=Math.floor(cell/4),style=cell%4;
      const idx=606*rep+6*d+g;
      const setting=(growth+style+g+2*half+round)%4;
      const budget=setting%2?4:0,levels=setting>=2?10:0;
      const tag=namespace+'-r'+round;
      list.push({id:list.length,index:idx,tag,round,slot,g,cell,style,growth,ssr:100+d,budget,levels});
    }
  }
  assert.equal(new Set(list.map(e=>e.tag+'/'+e.index)).size,list.length);
  assert.equal(new Set(list.map(e=>e.ssr)).size,101);
  return list;
}

export function account(spec,entry){
  const row=makeMany(rt,entry.index,entry.tag);
  const {input,ssr,style,growth,id,category,newer}=row;
  input.budget=entry.budget;input.additionalLevelCap=entry.levels;input.displayGoal='expected';
  assert.equal(id,rules.design[entry.slot][0]);
  assert(rules.held.includes(eventOf(id)));
  assert(newer.length&&ssr===entry.ssr&&input.roster.filter(c=>rt.catalog[c.name].rare==='SSR').length===ssr);
  assert(!input.seedTeams.length&&input.attempts===300);
  assert(!api.validateInput(input,rt.catalog),api.validateInput(input,rt.catalog)??'');
  const meta={...entry,exam:id,category,style,growth,newer:newer.length,roster:digest(input.roster),hash:digest(input)};
  return {meta,input};
}
export const sparse=meta=>meta.category==='unified/ATTACK';
