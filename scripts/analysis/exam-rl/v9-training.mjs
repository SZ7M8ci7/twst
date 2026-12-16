// Self-play inputs. No recommendation or score from an evaluation account is used here.
import path from 'node:path';
import assert from 'node:assert/strict';
import {root,digest} from './runtime.mjs';
import {eventOf,random} from './policy.mjs';
import {release} from './monthly-data.mjs';
import {rules} from './v3-protocol.mjs';

export const dir=path.join(root,'artifacts','exam-v9');
export const categories=['normal/BASIC','normal/ATTACK','normal/DEFENCE','unified/BASIC','unified/ATTACK','unified/DEFENCE'];
export const count=7*384;
export const split=i=>Math.floor(i/7)%12===11?'calibration':'train';
const pick=(a,r)=>a[Math.floor(r()*a.length)];
const sample=(a,n,r,wt=()=>1)=>a.map(x=>[Math.log(1-r())/wt(x),x]).sort((a,b)=>b[0]-a[0]).slice(0,n).map(x=>x[1]);
const cat=(rt,p)=>(rt.api.examUsesSupport(p)?'unified/':'normal/')+p.kind;
const allowed=c=>!!release(c)&&release(c)<=rules.cutoff;
const fields=['火','水','木','無'];
const cache=new WeakMap();
function pool(rt){
  if(cache.has(rt))return cache.get(rt);
  const cards=Object.values(rt.catalog).filter(allowed).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  const presets=rt.api.examPresetDefinitions.filter(p=>p.enemyHp>0&&!rules.held.includes(eventOf(p.id)));
  const challenges=presets.flatMap(p=>(p.specialChallenges??[]).map(c=>[p.id,c]));
  const data={cards,presets,challenges,ssr:cards.filter(c=>c.rare==='SSR'),sr:cards.filter(c=>c.rare==='SR'),r:cards.filter(c=>c.rare==='R')};
  cache.set(rt,data);
  return data;
}
// Scenario augmentation permutes attributes, scales HP and incoming damage and
// recombines historical challenges. No fields of an excluded event are copied.
export function trainingJob(rt,index){
  assert(Number.isInteger(index)&&index>=0);
  const seed='twst-v9-historical-v1/'+index, r=random(seed);
  const group=Math.min(index%7,5),category=categories[group],unified=group>=3;
  const {cards,presets,challenges,ssr,sr,r:low}=pool(rt);
  const p=structuredClone(pick(presets.filter(p=>category===cat(rt,p)),r));
  const parents=new Set([p.id]);
  const augmented=r()<.80||index%7===6;
  if(augmented){
    const element=index%7===6&&r()<.68?'木':pick([...fields,'全'],r);
    const damage=.81+.37*r();
    p.enemyElement=element;
    p.enemyHp=Math.round(p.enemyHp*(.78+.42*r()));
    for(const e of p.enemies)for(const a of e.actions){
      a.element=element==='全'?pick(fields,r):element;
      a.estimatedDamage=Math.round(a.estimatedDamage*damage);
    }
    if(unified){
      const desired=sample(challenges,challenges.length,r);
      const used=new Set();
      p.specialChallenges=[];
      for(const [id,c] of desired){
        const k=c.effects[0]?.kind;
        if(!k||used.has(k)||k==='enemyMaxHp'||(k==='enemyDamageNull'&&r()<.85))continue;
        const row=structuredClone(c);
        if(row.effects.some(e=>e.duration&&e.duration>5)&&p.kind!=='ATTACK'){
          for(const e of row.effects)if(e.duration)e.duration=Math.min(5,e.duration);
        }
        if(k==='playerFreeze'||k==='playerCurse')row.effects[0].duration=1+Math.floor(r()*5);
        parents.add(id);used.add(k);p.specialChallenges.push(row);
        if(used.size===6)break;
      }
    }
  }
  const ssrs=Math.min(ssr.length,Math.floor(r()<.14?28+r()*71:100+r()*101));
  const type=Math.floor(r()*4), attribute=pick(fields,r),favorites=new Set(sample([...new Set(ssr.map(c=>c.chara))],4,r));
  const weight=c=>type===1&&favorites.has(c.chara)?6:type===2&&(c.magic1atr===attribute||c.magic2atr===attribute)?4:
    type===3&&release(c)<'2024-01'?4:1;
  const owned=[...sample(ssr,ssrs,r,weight),...sample(sr,Math.floor(ssrs*(.65+r()*.75)+6),r,weight),...sample(low,Math.floor(ssrs*.6+10),r)];
  const growth=Math.floor(r()*4);
  const roster=owned.map(c=>{
    const z=r(),focus=favorites.has(c.chara)||r()<.16;
    const base=growth===0?.14+.61*z:growth===1?(focus?.85+.15*z:.14+.52*z):growth===2?.48+.52*z:.78+.22*z;
    const totsu=Math.max(0,Math.min(4,Math.floor(5*(.46*base+.54*r()+(c.rare==='SSR'?-.14:.14)))));
    const cap=rt.api.getMaxLevelAtLimitBreak(c.rare,totsu),level=Math.max(1,Math.min(cap,Math.round(cap*(base+.20*(r()-.5)))));
    return rt.api.maxSkillsCard(c.name,level,totsu);
  });
  const supports=unified?cards.map(c=>rt.api.fullyTrainedCard(c)):[];
  const input={preset:{difficulty:1.5,...p},roster,rosterSource:'owned',supports,excludedSupportNames:[],
    challengeLocks:Object.fromEntries((p.specialChallenges??[]).map(c=>[c.id,'on'])),maxRemoved:1,attempts:300,
    budget:0,additionalLevelCap:0,itemsPerLimitBreak:1,target:0,desiredProbability:.05,tolerance:0,seedTeams:[],displayGoal:'expected'};
  assert.equal(category,cat(rt,p));
  for(const id of parents)assert(!rules.held.includes(eventOf(id)));
  for(const c of [...roster,...supports])assert(allowed(rt.catalog[c.name]));
  return {index,seed,split:split(index),category,augmented,ssrs,growth,parents:[...parents],input,hash:digest(input)};
}
