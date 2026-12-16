/** The inference inputs describe the public effects of spells. IDs are used only to return the action. */
export interface HandSpell {
  id: string;
  mask: number;
  partners: number;
  normal: [number, number];
  duo: [number, number];
  protection: [number, number];
  advantage: [number, number];
  hits: number;
  heal: number;
  regeneration: number;
  setup: number;
  utility: number;
  potency: number;
}

export interface HandDecision {
  visible: HandSpell[];
  /** Public enemy announcement. Only used to match equal observations in training. */
  announced?: string;
  unusedMask: number;
  turn: number;
  enemyHp: number;
  enemyMaxHp: number;
  playerHp: number;
  maxHp: number;
  peakPotency: number;
}

export const handFeatureNames = [
  'damage', 'openingDamage', 'earlyFinisherSpent', 'usableDuo', 'missedDuo',
  'effectiveHeal', 'earlyRegeneration', 'protection', 'lowHpProtection',
  'setup', 'openingBuff', 'utility', 'favourableHits', 'earlyKnockout',
  'lateKnockout', 'openingKnockout', 'overkill', 'damagePace',
] as const;

export function handPolicyPrior(kind: 'BASIC' | 'ATTACK' | 'DEFENCE'): number[] {
  switch (kind) {
    case 'BASIC': return [0.8, .05, -2, .8, -.5, .2, .2, .05, .1, .6, .4, .05, .25, -3, 2, .2, 1, -.9];
    case 'ATTACK': return [1.5, .1, 0, .3, -.8, .5, .35, .1, .5, .6, .5, .15, .1, 2, 2, .5, .2, 0];
    case 'DEFENCE': return [.05, 0, -.1, .1, -.1, 2, 1.6, 1, 1, .15, .05, 1, .1, -3, 1.1, 1, 0, -.2];
  }
}

export const rolloutFeatures = [
  'damage', 'firstDamage', 'duos', 'spentUnusedDuo', 'effectiveHeal', 'regeneration',
  'protection', 'setup', 'setupBeforeDamage', 'utility', 'advantage', 'spentFinisher',
  'nextDuoOptions',
] as const;

export interface RolloutCorrection {
  weights: readonly number[];
  laterScale: number;
}

function popcount(bits: number) {
  let count = 0;
  for (; bits; bits &= bits - 1) count++;
  return count;
}

// Under a uniform draw, the chance of finding a partner in the next two
// cards is 1 - C(non-partners, draws) / C(all, draws). Only the public set
// difference of the original loadout, spent spells and current hand is used.
export function nextDuoOptions(s: HandDecision, a: HandSpell, b: HandSpell): number {
  let kept = 0;
  for (const spell of s.visible) kept |= spell.mask;
  const unseen = s.unusedMask & ~kept;
  const n = popcount(unseen);
  kept &= ~(a.mask | b.mask);
  let expected = 0;
  for (const spell of s.visible) {
    if (!(kept & spell.mask) || !spell.partners) continue;
    if (spell.partners & kept) expected++;
    else {
      const partners = popcount(spell.partners & unseen);
      if (partners) expected += n <= 2 ? 1 : 1 - (n-partners)*(n-partners-1)/(n*(n-1));
    }
  }
  return expected;
}

/** The same action features are used in offline policy improvement and inference. */
export function rolloutAction(s: HandDecision, a: HandSpell, b: HandSpell): number[] {
  const duoA = !!(a.partners & b.mask), duoB = !!(b.partners & a.mask);
  const first = duoA ? a.duo[0] : a.normal[0], second = duoB ? b.duo[1] : b.normal[1];
  return [
    (first+second)/15000, first/15000, Number(duoA)+Number(duoB),
    Number(!duoA && !!(a.partners & s.unusedMask))+Number(!duoB && !!(b.partners & s.unusedMask)),
    Math.min(a.heal+b.heal, Math.max(0,s.maxHp-s.playerHp))/6000,
    (a.regeneration+b.regeneration)*Math.max(0,Math.min(3,5-s.turn))/6000,
    a.protection[0]+b.protection[1], (a.setup+b.setup)/s.turn, a.setup*second/15000,
    a.utility+b.utility, a.advantage[0]+b.advantage[1],
    s.turn < 4 ? (Math.max(a.potency,b.potency)/Math.max(1,s.peakPotency))**3 : 0,
    nextDuoOptions(s,a,b),
  ];
}

/** All available ordered actions share one turn encoding and one linear value function. */
export function chooseLearnedHand(s: HandDecision, w: readonly number[], correction?: RolloutCorrection): [string, string] | null {
  const early = s.turn < 4, incomingHpRisk = 1 - Math.min(1, s.playerHp / Math.max(1, s.maxHp));
  const remainingHp = Math.max(0, s.maxHp - s.playerHp);
  let best = -Infinity, action: [string, string] | null = null;
  for (const a of s.visible) for (const b of s.visible) {
    if (a === b) continue;
    const duoA = !!(a.partners & b.mask), duoB = !!(b.partners & a.mask);
    const first = duoA ? a.duo[0] : a.normal[0], second = duoB ? b.duo[1] : b.normal[1];
    const damage = first + second, kill = damage >= s.enemyHp;
    const spent = Math.max(a.potency, b.potency) / Math.max(1, s.peakPotency);
    const unusedDuo = Number(!duoA && !!(a.partners & s.unusedMask)) + Number(!duoB && !!(b.partners & s.unusedMask));
    const protect = a.protection[0] + b.protection[1];
    const score =
      w[0] * damage / 15000 + w[1] * first / 15000 +
      w[2] * (early ? spent ** 3 : 0) + w[3] * (Number(duoA) + Number(duoB)) + w[4] * unusedDuo +
      w[5] * Math.min(a.heal + b.heal, remainingHp) / 6000 +
      w[6] * (a.regeneration + b.regeneration) * Math.max(0, Math.min(3, 5-s.turn)) / 6000 +
      w[7] * protect + w[8] * protect * incomingHpRisk +
      w[9] * (a.setup + b.setup) / s.turn + w[10] * a.setup * second / 15000 +
      w[11] * (a.utility + b.utility) + w[12] * (a.advantage[0] * (duoA ? 3 : a.hits) + b.advantage[1] * (duoB ? 3 : b.hits)) / 3 +
      w[13] * Number(kill && early) + w[14] * Number(kill && !early) +
      w[15] * Number(first >= s.enemyHp) + w[16] * Math.max(0, (first >= s.enemyHp ? first : damage) - s.enemyHp) / 15000 +
      w[17] * (early ? Math.abs(damage - s.enemyHp / (4.5 - s.turn)) / Math.max(10000, s.enemyMaxHp / 4) : 0);
    let adjusted = score;
    if (correction && (s.turn === 1 || correction.laterScale)) {
      const x = rolloutAction(s,a,b);
      let delta = 0;
      for (let i=0;i<x.length;i++) delta += correction.weights[i]*x[i];
      adjusted += (s.turn === 1 ? 1 : correction.laterScale)*delta;
    }
    if (adjusted > best) { best = adjusted; action = [a.id, b.id]; }
  }
  return action;
}
