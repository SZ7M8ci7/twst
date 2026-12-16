import assert from 'node:assert/strict';
import {eventOf} from './policy.mjs';
import {release} from './monthly-data.mjs';
import {settings,fixture,checkInput} from './hybrid-bench-protocol.mjs';
import {digest} from './runtime.mjs';

export const held=['2026/11-1','2026/11-2','2026/12-1','第19回統一'];
export const cutoff='2025-11';
export const checkpoints=[1000,3000,5000,30000,60000,120000,180000];
export const design=[
  ['2026/11-1水BS',10],['2026/12-1水ATK',65],['2026/11-1火DF',120],
  ['第19回統一火BS',90],['第19回統一全ATK',150],['第19回統一木DF',35],
  ['2026/11-2全BS',120],['2026/11-2木ATK',35],['2026/12-1無DF','allMax'],
  ['第19回統一水BS',65],['第19回統一全ATK',90],['第19回統一無DF','complete'],
];
export const rules={
  version:'rl-3-20261212',held,cutoff,design,checkpoints,attempts:300,blocks:20,
  arms:['heuristic','v3'],primary:'actionable top row at click-relative deadlines, audited on disjoint 300-draw blocks',
  selection:'app standard',generation:100,screen:128,history:'empty',trainingBudget:0,
  notShown:'missing',nonRegression:0,automaticPromotion:false,
};

export function panel(rt){
  const cards=Object.values(rt.catalog);
  const after=cards.filter(c=>c.rare==='SSR' && release(c)>cutoff).map(c=>c.name).sort();
  assert(after.length>=6);
  const counts={};
  const rows=design.map(([id,n],i)=>{
    assert(held.includes(eventOf(id)));
    const account=String(n);
    const config=settings(['--accountSeed=31212','--includeCard='+after[[10,35,65,90,120,150,'complete','allMax'].indexOf(n)%after.length]]);
    const fx=fixture(rt,config,id,account,'empty');
    const roster=account==='allMax' ? cards.map(c=>rt.api.fullyTrainedCard(c))
      : Object.values(fx.owned).map(c=>rt.api.maxSkillsCard(c.cardName,c.level,c.totsu));
    const supports=rt.api.examUsesSupport(fx.setup.preset)?cards.map(c=>rt.api.fullyTrainedCard(c)):[];
    const input={...fx.setup,roster,supports,seedTeams:[]};
    checkInput(rt,fx,input);
    if (supports.length) assert(Object.keys(input.challengeLocks).length && Object.values(input.challengeLocks).every(v=>v==='on'));
    const {ssr,category}=fx;
    assert(fx.postCutoff.some(name=>rt.catalog[name].rare==='SSR'));
    if(typeof n==='number') assert.equal(ssr,n);
    counts[category]=(counts[category]??0)+1;
    return {caseId:'p'+String(i+1).padStart(2,'0'),id,category,ssr,account,input,fx,
      seed:rules.version+'/'+digest([id,account,fx.owned]),newCards:fx.postCutoff};
  });
  assert.equal(Object.keys(counts).length,6);
  assert(Object.values(counts).every(n=>n===2));
  return rows;
}
