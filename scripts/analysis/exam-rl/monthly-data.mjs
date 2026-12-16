import path from 'node:path';
import fs from 'node:fs';
import {root,digest} from './runtime.mjs';
import {buildManifest} from './augmented-presets.mjs';
import {eventOf,random} from './policy.mjs';

export const directory=path.join(root,'artifacts','exam-rl-monthly-rosters');
export const bootstrap='2025-10';
export const tiers=['small','mixed','deep'];
export const collectionTiers=['majority','complete','completeMax'];
export const trainingTiers=[...tiers,...collectionTiers];
export const streams=['domain/examSearch/learnedFormation','constants/levels'];
const manifest=buildManifest();
export const real=manifest.real;
const fixtures=new Map(manifest.fixtures.map(f=>[f.preset.id,f]));
export const exams=[...real.map(p=>({preset:p,parents:[p.id]})),...manifest.splits.full.children
  .map(k=>fixtures.get(k)).filter(f=>f.slot===0)];
export const allowedFor=held=>new Set(manifest.splits[held??'full'].real);
export const events=[...new Set(real.map(p=>eventOf(p.id)))];
export const release=c=>/^\d{4}\/\d{2}\/\d{2}$/.test(c.implementation_date)?c.implementation_date.slice(0,7).replace('/','-'):null;
export const availableMonth=(rt,c)=>release(c)??rt.observedMonths?.[c.name]??null;
export const protocolHash=digest(['monthly-data.mjs','monthly-update.mjs'].map(n=>fs.readFileSync(new URL('./'+n,import.meta.url),'utf8'))
  .concat(['domain/examSearch/learnedFormation.ts','views/examSimulator.vue','utils/buddyEffects.ts','utils/calculations.ts',
    'utils/buffParser.ts','domain/examSearch/variants.ts','constants/levels.ts','utils/criticalRates.ts','utils/totsu.ts',
    'workers/resourceBattleHost.ts'].map(n=>fs.readFileSync(path.join(root,'src',n),'utf8'))));
function shuffle(items,rng){
  const a=[...items];
  for(let i=a.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[a[i],a[j]]=[a[j],a[i]];}
  return a;
}
// Historical hands only contain cards known by the cutoff. The current
// catalogue panel also includes cards whose implementation date is missing.
export function collectionHand(rt,month,tier,seed) {
  if(!collectionTiers.includes(tier))throw Error('Unknown collection size: '+tier);
  const pool=Object.values(rt.catalog).filter(c=>month===null||(availableMonth(rt,c)&&availableMonth(rt,c)<=month))
    .sort((a,b)=>a.name.localeCompare(b.name,'en'));
  const ordered=shuffle(pool,random(seed+'|ownership'));
  const count=tier==='majority'?Math.ceil(ordered.length*.6):ordered.length;
  const owned=new Set(ordered.slice(0,count).map(c=>c.name));
  function state(card,support) {
    const rng=random([seed,support?'support':'owned',card.name].join('|'));
    const maxed=support||tier==='completeMax';
    const totsu=maxed?4:Math.floor(rng()*5);
    const cap=rt.api.getMaxLevelAtLimitBreak(card.rare,totsu);
    const level=maxed?cap:Math.round(cap*(.35+.65*rng()));
    const skill=()=>maxed?10:1+Math.floor(rng()*10);
    return {name:card.name,totsu,level,magicLevels:[skill(),skill(),skill()],buddyLevels:[skill(),skill(),skill()],allowUpgrade:false};
  }
  return {roster:pool.filter(c=>owned.has(c.name)).map(c=>state(c,false)),supports:pool.map(c=>state(c,true))};
}
export function makeHand(rt,month,tier,seed) {
  if(collectionTiers.includes(tier))return collectionHand(rt,month,tier,seed);
  if(!tiers.includes(tier))throw Error('Unknown hand tier: '+tier);
  const rank=tiers.indexOf(tier),rng=random(seed),eligible=Object.values(rt.catalog)
    .filter(c=>availableMonth(rt,c)&&availableMonth(rt,c)<=month).sort((a,b)=>a.name.localeCompare(b.name,'en'));
  const recent=eligible.filter(c=>availableMonth(rt,c)===month);
  function pick(count,support) {
    const chosen=new Map();
    const add=c=>{if(c&&chosen.size<count)chosen.set(c.name,c);};
    // New releases are available to sample but never mandatory in the team.
    shuffle(recent,rng).slice(0,support?1:2).forEach(add);
    const rarities=support?[.9,.1]:[[.22,.46],[.47,.39],[.76,.19]][rank];
    const pools=Object.fromEntries(['SSR','SR','R'].map(r=>[r,shuffle(eligible.filter(c=>c.rare===r),rng)]));
    add(pools.SSR.pop());
    while(chosen.size<count&&Object.values(pools).some(a=>a.length)){
      const u=rng(),key=u<rarities[0]?'SSR':u<rarities[0]+rarities[1]?'SR':'R';
      add((pools[key].length?pools[key]:Object.values(pools).find(a=>a.length)).pop());
    }
    return [...chosen.values()].map(c=>{
      const u=rng(),totsu=support?Math.min(4,2+Math.floor(u*3)):
        rank===0?Math.floor(u*2.3):rank===1?Math.floor(u*5):Math.min(4,Math.floor(u*4)+1);
      const cap=rt.api.getMaxLevelAtLimitBreak(c.rare,totsu);
      const minimum=support ? .77 : [.43,.58,.76][rank], spread=support ? .23 : [.45,.40,.24][rank];
      const level=Math.max(1,Math.min(cap,Math.round(cap*(minimum+rng()*spread))));
      const skill=()=>Math.min(10,Math.max(1,Math.round((support?6:[1,3,6][rank])+rng()*(support?4:[8,7,4][rank]))));
      return {name:c.name,totsu,level,magicLevels:[skill(),skill(),skill()],buddyLevels:[skill(),skill(),skill()],allowUpgrade:false};
    });
  }
  return {roster:pick([9,20,38][rank],false),supports:pick([4,8,14][rank],true)};
}
export function inputFor(rt,p,hand) {
  return {...rt.inputs[0],...hand,preset:{difficulty:1.5,...p},challengeLocks:Object.fromEntries((p.specialChallenges??[]).map(c=>[c.id,'on']))};
}
export const priors={
  BASIC:[.5,.9,.2,.15,.12,.08,.06,.04,.07,.8,.3,.06,.06,.04,.03,.1,.05,.03,.02],
  ATTACK:[1.2,.3,.3,.15,.10,.10,.10,.06,.10,1.3,.35,.06,.08,.07,.06,.12,.10,.07,.03],
  DEFENCE:[.12,.05,.05,1.25,.9,.4,.02,.15,.08,.18,.65,.15,.08,.04,.15,.08,.04,.12,.04],
};
