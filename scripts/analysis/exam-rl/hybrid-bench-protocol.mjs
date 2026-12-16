import assert from 'node:assert/strict';
import {parseArgs} from 'node:util';
import {bands,makeSsrHand} from './ssr-hands.mjs';
import {collectionHand,release} from './monthly-data.mjs';
import {digest} from './runtime.mjs';

export const modes={A:'heuristic',B:'early',C:'fixed',D:'hybrid',E:'learned',F:'adaptive'};
export const exams={
  atk:'2026/11-2木ATK', df:'2026/12-1無DF', bs:'2026/11-1水BS',
  uatk:'第19回統一全ATK', udf:'第19回統一木DF', ubs:'第19回統一火BS',
  neutral:'第19回統一無DF', water:'2026/12-1水ATK',
};
const thresholds=[1000,3000,5000,30000,60000,120000,180000];
const positive=(n,min,max)=>{const v=Number(n);assert(Number.isInteger(v)&&v>=min&&v<=max,String(n));return v;};
const list=s=>{const items=s.split(',');assert(items.every(Boolean)&&new Set(items).size===items.length);return items;};

export function settings(args) {
  const defaults={run:'smoke',modes:'AB',exams:'atk',accounts:'10',history:'empty',seconds:'5',blocks:'2',
    repeats:'1',accountSeed:'0',breaks:'0',levels:'0',supports:'all',challenges:'all',cutoff:'2025-11'};
  const {values:o}=parseArgs({args,options:{...Object.fromEntries(Object.entries(defaults)
    .map(([k,value])=>[k,{type:'string',default:value}])),interact:{type:'boolean',default:false},
    fromApp:{type:'string'},includeCard:{type:'string'},endOnly:{type:'boolean'}}});
  assert(/^[\w-]{1,80}$/.test(o.run),'Invalid run name');
  if(o.fromApp!==undefined) assert(/^[\w-]{1,80}$/.test(o.fromApp),'Invalid app run name');
  const order=Array.from(o.modes);
  assert(order.length && new Set(order).size===order.length && order.every(k=>Object.hasOwn(modes,k)),'Use ABCDEF');
  const ids=list(o.exams).map(k=>Object.hasOwn(exams,k)?exams[k]:k);
  assert.equal(ids.length,new Set(ids).size);
  const accounts=list(o.accounts);
  for(const account of accounts) if(!['allMax','complete'].includes(account)) positive(account,10,150);
  const histories=list(o.history);
  assert(histories.every(v=>['empty','saved'].includes(v)));
  assert(['all','lastOff'].includes(o.challenges));
  assert(/^\d{4}-(?:0[1-9]|1[0-2])$/.test(o.cutoff));
  const blocks=positive(o.blocks,1,40);
  assert([1,2,20,40].includes(blocks),'Use 1 or 2 for smoke and 20 or 40 for independent scoring');
  const limitMs=positive(o.seconds,1,180)*1000;
  if(o.endOnly) assert(limitMs<180000,'Endpoint-only pilot requires an early deadline');
  const deadlines=o.endOnly?[limitMs]:[...new Set([...thresholds.filter(t=>t<=limitMs),limitMs])];
  return {run:o.run,order,ids,accounts,histories,limitMs,deadlines,blocks,
    repeats:positive(o.repeats,1,100),accountSeed:positive(o.accountSeed,0,999999),
    breaks:positive(o.breaks,0,4),levels:positive(o.levels,0,100),
    supports:o.supports==='all'?null:positive(o.supports,1,150),challenges:o.challenges,
    cutoff:o.cutoff,interact:o.interact,attempts:300,developmentOnly:true,releaseDecision:null,
    ...(o.fromApp?{fromApp:o.fromApp}:{}),...(o.includeCard?{includeCard:o.includeCard}:{}),
    ...(o.endOnly?{endOnly:true}:{})};
}

// A fixed account is reused over all exams and repetitions. Repeat changes
// search and scoring draws only. Change accountSeed to sample a new collection.
export function fixture(rt,config,id,account,history) {
  const preset=rt.api.examPresetDefinitions.find(p=>p.id===id);
  assert(preset,'Unknown preset: '+id);
  const unified=rt.api.examUsesSupport(preset);
  const challenges=preset.specialChallenges??[];
  assert(!unified || challenges.length,'Unified exam requires challenges');
  const seed=['hybrid-app-account-v1',account,config.accountSeed].join('/');
  const all=account==='allMax'||account==='complete';
  const {roster,supports}=all?collectionHand(rt,null,account==='allMax'?'completeMax':account,seed)
    :makeSsrHand(rt,null,bands.findIndex(([lo,hi])=>+account>=lo&&+account<=hi),seed,{count:+account});
  const catalog=Object.values(rt.catalog);
  if(config.includeCard) {
    const card=rt.catalog[config.includeCard];
    assert(card?.rare==='SSR','Expected a catalog SSR name');
    if(!roster.some(c=>c.name===card.name)) {
      const replaced=roster.find(c=>rt.catalog[c.name].rare==='SSR');
      replaced.name=card.name; // Same rarity and registered level, no compulsory selection.
    }
  }
  // Date is a cohort label only. Do not silently classify undated cards as new.
  const later=c=>release(rt.catalog[c.name])>config.cutoff;
  const owned=Object.fromEntries(roster.map(c=>[c.name,{cardName:c.name,isOwned:true,level:c.level,totsu:c.totsu}]));
  const allSupports=catalog.filter(c=>c.rare==='SSR');
  const limited=new Set([...supports,...allSupports].map(c=>c.name).slice(0,config.supports??0));
  const excludedSupportNames=unified&&config.supports?catalog.filter(c=>!limited.has(c.name)).map(c=>c.name):[];
  const challengeLocks=Object.fromEntries(challenges.map((c,i)=>[c.id,
    config.challenges==='lastOff' && i===challenges.length-1?'off':'on']));
  if(unified) assert(Object.values(challengeLocks).includes('on'),'Only challenge would be disabled');
  const setup={preset:{difficulty:1.5,...preset},roster:[],supports:[],rosterSource:account==='allMax'?'allMax':'owned',
    excludedSupportNames,challengeLocks,maxRemoved:1,attempts:config.attempts,budget:config.breaks,
    additionalLevelCap:config.levels,itemsPerLimitBreak:1,target:0,desiredProbability:0.05,tolerance:0};
  const names=roster.slice().sort((a,b)=>b.level-a.level).slice(0,5).map(c=>c.name);
  if(unified) names[4]=supports[0].name;
  return {setup,owned,history:history==='saved'?[names]:[],
    postCutoff:roster.filter(later).map(c=>c.name),undated:roster.filter(c=>!release(rt.catalog[c.name])).length,
    ssr:roster.filter(c=>rt.catalog[c.name].rare==='SSR').length,
    category:(unified?'unified':'normal')+'/'+preset.kind};
}

export function checkInput(rt,fixture,input) {
  const {setup,owned,history}=fixture;
  assert.equal(input.preset.id,setup.preset.id);
  for(const key of ['attempts','rosterSource','budget','additionalLevelCap','challengeLocks','target','desiredProbability'])
    assert.deepEqual(input[key],setup[key],key);
  assert.deepEqual(input.seedTeams,history);
  assert.equal(input.displayGoal,fixture.interact?'expected':undefined);
  assert.equal(rt.api.validateInput(input,rt.catalog),null);
  assert.equal(input.roster.length,Object.keys(owned).length);
  for(const card of input.roster) {
    const expected=owned[card.name];
    assert(expected,'Unexpected owned card '+card.name);
    assert.deepEqual(card,rt.api.maxSkillsCard(card.name,expected.level,expected.totsu));
  }
  const supports=rt.api.examUsesSupport(input.preset)?Object.values(rt.catalog)
    .filter(c=>!setup.excludedSupportNames.includes(c.name)).map(c=>rt.api.fullyTrainedCard(c)):[];
  assert.deepEqual(input.supports,supports);
}

export function checkCandidate(rt,input,candidate) {
  const {cards,challengeIds}=candidate;
  assert.equal(cards.length,5);
  assert.equal(cards.filter(c=>c.support).length,Number(rt.api.examUsesSupport(input.preset)));
  assert.equal(new Set(cards.filter(c=>!c.support).map(c=>c.name)).size,cards.filter(c=>!c.support).length);
  assert.deepEqual([...challengeIds].sort(),Object.keys(input.challengeLocks).filter(id=>input.challengeLocks[id]==='on').sort());
  assert(rt.api.candidateSatisfiesConstraints(input,candidate,rt.catalog));
  let cost=0;
  for(const c of cards) {
    const original=(c.support?input.supports:input.roster).find(row=>row.name===c.name);
    assert(original);
    const rare=rt.catalog[c.name].rare;
    if(c.totsu!==original.totsu) {
      assert(!c.support && rt.api.upgradeTargets(original,rare,input.budget,input.itemsPerLimitBreak).includes(c.totsu));
      cost+=(c.totsu-original.totsu)*input.itemsPerLimitBreak;
    }
    const options=rt.api.cardVariants(original,rare,c.support,c.totsu,c.additionalLevels??0);
    assert(options.some(v=>v.level===c.level&&v.selectedMagic.join()===c.selectedMagic.join()),'Invalid level or locked magic');
    assert.deepEqual(c.magicLevels,original.magicLevels);
    assert.deepEqual(c.buddyLevels,original.buddyLevels);
  }
  assert(cost<=input.budget);
  assert.equal(candidate.cost,cost);
}

export function observations(raw,config) {
  const timeline=raw.timeline.filter(p=>p.ms<=config.limitMs);
  const get=p=>p?.candidate?p:null;
  return {first:get(timeline.find(p=>p.candidate)),firstActionable:get(timeline.find(p=>p.actionable)),
    ...Object.fromEntries(config.deadlines.map(ms=>[ms,get(timeline.findLast(p=>p.ms<=ms))])),
    ...(config.limitMs===180000&&raw.natural?{final:get(raw.timeline.at(-1))}:{})};
}

export function keys(candidate) {
  const cards=magic=>candidate.cards.map(c=>JSON.stringify([c.name,c.support,c.level,c.totsu,
    ...(magic?[c.selectedMagic]:[])])).sort();
  return {roster:digest(cards(false)),loadout:digest(cards(true)),
    plan:digest([candidate.policy,candidate.preferredPlan,candidate.preferredPlanMode])};
}

const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
export function scoreBlocks(scores) {
  assert(scores.length>0 && scores.length%300===0 && scores.every(Number.isFinite));
  const maxima=Array.from({length:scores.length/300},(_,j)=>Math.max(...scores.slice(j*300,(j+1)*300)));
  const scored=scores.filter(x=>x>0).length;
  return {expectedBest300:mean(maxima),mean:mean(scores),scored,n:scores.length,maxima,
    positiveBlocks:maxima.filter(x=>x>0).length,zeroUpper95:scored?null:1-0.05**(300/scores.length)};
}

// Conditional on the two displayed recommendations. This interval never
// quantifies variation over searches, accounts or future exam events.
export function compare(a,b) {
  if(!a||!b) return {status:'missing',missingReference:!a,missingChallenger:!b};
  assert.equal(a.maxima.length,b.maxima.length);
  const d=b.maxima.map((x,i)=>x-a.maxima[i]),n=d.length,delta=mean(d);
  const t=({20:2.093,40:2.023})[n];
  const status=(!a.scored&&!b.scored)?'bothZero':!a.scored?'recovered':!b.scored?'lost':'paired';
  const radius=t && status!=='bothZero'?t*Math.sqrt(d.reduce((s,x)=>s+(x-delta)**2,0)/(n*(n-1))):null;
  return {status,delta,interval95:radius==null?null:[delta-radius,delta+radius],
    differentRoster:a.roster!==b.roster,positiveBlocks:[a.positiveBlocks,b.positiveBlocks]};
}
