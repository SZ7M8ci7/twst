import type { HandDecision, HandSpell } from '@/domain/examSearch/handPolicy';

// The first 18 coordinates use the public hand heuristic as a cold start.
export const actionFeaturesV3 = [
  'damage','firstDamage','earlyPotency','duos','missedDuo','heal','regen','guard',
  'guardLowHp','setup','setupBeforeDamage','utility','advantageHits','earlyKill',
  'lateKill','firstKill','overkill','earlyPace','firstHitDuo','secondHitDuo',
  'closeToKill','pace','killMargin','guardBeforeHeal','healWaste','breakPartner',
  'unseenPartner','onPaceDamage','overkillAtRisk','enemySurvives','attackHits',
  'firstGuard','keepFinisher','firstSetup','srAdvantage','mixedDuo',
] as const;
export interface HandModelV3 { turns: readonly (readonly number[])[] }
export type PublicActionV3 = {pair:[string,string]; x:number[]; value:number};

export function initialTurnsV3(prior: readonly number[], limit=5): number[][] {
  return Array.from({length:limit},()=>Array.from({length:actionFeaturesV3.length},(_,i)=>prior[i]??0));
}

/** Only public pre-action predictions, visible cards and the unspent loadout.
 * Never reads a seed, the drawn order, or unrevealed enemy actions. */
export function featuresV3(s:HandDecision,a:HandSpell,b:HandSpell):number[] {
  const duoA=!!(a.partners & b.mask), duoB=!!(b.partners & a.mask);
  const first=duoA?a.duo[0]:a.normal[0], second=duoB?b.duo[1]:b.normal[1];
  const damage=first+second, kill=damage>=s.enemyHp, firstKill=first>=s.enemyHp;
  const nHitsA=duoA?3:a.hits, nHitsB=duoB?3:b.hits;
  const guard=a.protection[0]+b.protection[1],heal=a.heal+b.heal;
  const missing=Math.max(0,s.maxHp-s.playerHp),risk=missing/Math.max(1,s.maxHp);
  const early=s.turn<4, pace=s.enemyHp/Math.max(.5,5.5-s.turn);
  const potency=Math.max(a.potency,b.potency)/Math.max(1,s.peakPotency);
  const missed=Number(!duoA&&!!(a.partners&s.unusedMask))+Number(!duoB&&!!(b.partners&s.unusedMask));
  const over=Math.max(0,(firstKill?first:damage)-s.enemyHp)/15000;
  let breakPartner=0, unseenPartner=0, visible=0;
  for(const c of s.visible) visible|=c.mask;
  for(const c of s.visible) if(c!==a&&c!==b&&c.partners) {
    const kept=c.partners & s.unusedMask & ~(a.mask|b.mask);
    if(!kept && (c.partners&(a.mask|b.mask))) breakPartner++;
    if(kept && !(kept&visible)) unseenPartner++;
  }
  return [
    damage/15000,first/15000,early?potency**3:0,Number(duoA)+Number(duoB),
    missed,Math.min(missing,heal)/6000,(a.regeneration+b.regeneration)*Math.max(0,Math.min(3,5-s.turn))/6000,
    guard,guard*risk,(a.setup+b.setup)/s.turn,a.setup*second/15000,a.utility+b.utility,
    (a.advantage[0]*nHitsA+b.advantage[1]*nHitsB)/3,Number(early&&kill),Number(!early&&kill),
    Number(firstKill),over,early?Math.abs(damage-s.enemyHp/(4.5-s.turn))/Math.max(10000,s.enemyMaxHp/4):0,
    Number(duoA),Number(duoB&&!firstKill),Number(damage>.85*s.enemyHp&&!kill),
    Math.abs(damage-pace)/20000,Math.min(2,(damage-s.enemyHp)/20000),
    a.protection[0]*Math.min(missing,b.heal)/6000,Math.max(0,heal-missing)/6000,breakPartner,unseenPartner,
    Math.min(1,damage/Math.max(1,pace)),over*risk,Number(!kill)*guard,
    (nHitsA+(firstKill?0:nHitsB))/3,a.protection[0],Number(potency<.999),a.setup,
    firstKill?-b.advantage[1]:0,Number(duoA&&duoB),
  ];
}

function score(x:number[],w:readonly number[]) {
  let value=0;
  for(let i=0;i<x.length;i++) value+=x[i]*w[i];
  return value;
}

export function policyActionsV3(s:HandDecision,model:HandModelV3):PublicActionV3[] {
  const w=model.turns[Math.min(model.turns.length-1,s.turn-1)],actions:PublicActionV3[]=[];
  for(const a of s.visible) for(const b of s.visible) if(a.id!==b.id){
    const x=featuresV3(s,a,b);
    actions.push({pair:[a.id,b.id],x,value:score(x,w)});
  }
  return actions;
}

export function chooseHandV3(s:HandDecision,model:HandModelV3):[string,string]|null {
  const w=model.turns[Math.min(model.turns.length-1,s.turn-1)];
  let best=-Infinity, first='',second='';
  for(const a of s.visible) for(const b of s.visible) if(a.id!==b.id){
    const value=score(featuresV3(s,a,b),w);
    if(value>best){best=value;first=a.id;second=b.id;}
  }
  return best===-Infinity?null:[first,second];
}
