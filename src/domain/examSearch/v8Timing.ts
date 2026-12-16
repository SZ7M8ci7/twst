import { parseMagicBuffsFromEtc } from '@/utils/buffParser';
import { getBuddyStatusForCharacter, getBuddyStatusSummary } from '@/utils/buddyEffects';
import { recalculateATK, recalculateHP } from '@/utils/calculations';
import type { Candidate, SearchInput } from './types';
import type { Catalog } from './candidateGenerator';
import { withPlan, withPolicy } from './variants';
import { defenceMagic, defenceScenario } from './v8Defence';

type Field = ReturnType<typeof defenceScenario>;

function describe(c: Candidate, catalog: Catalog, field: Field) {
  const characters = c.cards.map(card => catalog[card.name].chara);
  return c.cards.flatMap((card, slot) => {
    const raw = catalog[card.name];
    const buffs = parseMagicBuffsFromEtc(raw, { allowM3: true });
    const hp = recalculateHP(raw, card.level, card.totsu === 4) / 1000;
    const atk = recalculateATK(raw, card.level, card.totsu === 4) / 1000;
    let freeze = field.freeze, curse = field.curse, burn = field.burn;
    const buddies: ReturnType<typeof getBuddyStatusSummary>[] = [];
    for (let i = 1; i <= 3; i++) {
      if (!characters.some((who, j) => slot !== j && who === raw['buddy' + i + 'c'])) continue;
      const status = getBuddyStatusForCharacter(raw, i, { isActive: true, totsu: card.totsu });
      buddies.push(getBuddyStatusSummary(status, card.buddyLevels[i - 1]));
      if (status.includes('凍結無効')) freeze = 0;
      if (status.includes('呪い無効')) curse = 0;
      if (status.includes('やけど無効')) burn = 0;
    }
    return card.selectedMagic.map(m => {
      const spell = defenceMagic(card, m, raw, buffs, field);
      const duo = m === 2 && raw.rare === 'SSR' && card.magicLevels[1] >= 5 ? raw.duo : '';
      let attack = 1, strength = 0, crit = 1;
      for (const buddy of buddies) {
        attack += buddy.atkRate;
        strength += buddy.damageRate + (buddy.attributeDamageRates[spell.attr] ?? 0);
        crit = Math.max(crit, buddy.criticalMultiplier);
      }
      const scale = atk * spell.match.damage * (attack + spell.atk) * Math.max(crit, spell.crit);
      const damage = scale * spell.hits * (spell.base + strength + spell.bonus);
      const duoGain = duo && characters.includes(duo)
        ? Math.max(0, scale * 2.4 * (spell.duo + strength + spell.bonus) - damage) : 0;
      return { id: slot + '-M' + m, slot, who: characters[slot], spell, duo, duoGain, damage,
        heal: atk * spell.heal, regen: hp * spell.regen, freeze, curse, burn: burn * hp };
    });
  });
}

type Action = ReturnType<typeof describe>[number];

// The first spell's effects are applied before its partner's heal and
// regeneration. A selected ally can lose freeze or curse in that window.
// A temporary ward permits an instant heal but doesn't unlock later ticks.
function timing(a: Action, b: Action, turn: number, second: boolean, style: number, kill: number) {
  const x = a.spell, y = b.spell;
  const paired = a.slot === b.slot;
  const clear = x.clear > 0 || (second && (y.clear > 1 || (paired && y.clear > 0)));
  const frozen = !clear && turn <= a.freeze;
  const ward = (x.ward && !frozen) || (second && y.ward && (y.ward > 1 || paired) &&
    (turn > b.freeze || y.clear > 0));
  const cursed = !clear && !ward && turn <= a.curse;
  const instant = cursed || turn === 1 ? 0 : a.heal * (turn === 2 ? .93 : 1);
  // A team unlikely to clear the target still gets a fifth healing tick
  // if it stays alive to the end of the final turn.
  const ticks = Math.min(3, 6 - turn - kill);
  const released = clear || y.clear > 1 || (paired && y.clear > 0);
  const lost = released ? 0 : Math.min(ticks, Math.max(0, a.curse - turn + 1));
  const regen = frozen ? 0 : a.regen * (ticks - lost + (ward ? Math.min(1, lost) : 0)) / 3;
  const protection = frozen ? -x.frozenGuard - .6 * x.frozenMitigation : 0;
  const lasting = x.lasting * Math.min(1, (5 - turn) / 2) * .15;
  const cleanse = x.clear * (5 - turn) * (a.burn * .16 + a.freeze * .12 + a.curse * .09);

  const duo = a.duo && !paired && a.duo === b.who ? a.duoGain : 0;
  const shared = (!y.sharedAttribute || y.sharedAttribute === x.attr) &&
    (turn > b.freeze || y.clear > 0 || (!second && x.clear > 1)) ? y.shared : 0;
  const damage = (a.damage + duo) * (1 + shared);
  // Effects and heals occur before both attacks. On a first-spell KO in
  // turn five the team takes neither hit, even if slot two is off element.
  const reserve = turn === 5 ? kill * (x.match.cost * (second ? .92 : .62) +
    damage * (second ? -.18 : .16) - .33 * x.mitigation) : 0;
  const chain = (duo + a.damage * shared) * (style === 1 ? .20 : .50);
  const opening = style === 2 ? damage * (5 - turn) * .055 : 0;
  return (instant + regen + protection + lasting + cleanse) * (style === 2 ? .7 : 1) +
    reserve * (style === 2 ? .3 : 1) + chain + opening;
}

// Exact maximum of the additive, ordered pair proxy over all five turns.
// A bit in the mask denotes a spell already scheduled. The number of
// remaining spells determines the turn, so there are only 512 reachable
// masks and 5,760 unordered pair transitions per style.
function schedule(actions: Action[], style: number, kill: number, rng: () => number) {
  const amplitude = [.04, .26, .54][style];
  const jitter = actions.map(() => (rng() - .5) * amplitude);
  const values = new Float64Array(500);
  for (let turn = 1; turn <= 5; turn++) {
    for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) {
      if (i === j) continue;
      values[(turn - 1) * 100 + i * 10 + j] =
        timing(actions[i], actions[j], turn, false, style, kill) +
        timing(actions[j], actions[i], turn, true, style, kill) +
        (turn - 3) * (jitter[i] + jitter[j]);
    }
  }
  const scores = new Float64Array(1024).fill(-Infinity);
  const choice = new Uint8Array(1024);
  scores[0] = 0;
  for (let mask = 0; mask < 1023; mask++) {
    if (scores[mask] === -Infinity) continue;
    let offset = 0;
    for (let bits = mask; bits; bits &= bits - 1) offset += 50;
    for (let i = 0; i < 9; i++) {
      if (mask & (1 << i)) continue;
      for (let j = i + 1; j < 10; j++) {
        if (mask & (1 << j)) continue;
        const next = mask | (1 << i) | (1 << j);
        const forward = i * 10 + j, reverse = j * 10 + i;
        const order = values[offset + forward] >= values[offset + reverse] ? forward : reverse;
        const value = scores[mask] + values[offset + order];
        if (value > scores[next]) { scores[next] = value; choice[next] = order; }
      }
    }
  }
  const plan: [string, string][] = [];
  let mask = 1023;
  for (let turn = 4; turn >= 0; turn--) {
    const i = Math.floor(choice[mask] / 10), j = choice[mask] % 10;
    plan[turn] = [actions[i].id, actions[j].id];
    mask ^= (1 << i) | (1 << j);
  }
  return plan;
}

/** Propose timing based only on public exam conditions and the equipped
 * spells. The simulator always checks visibility and legality at play time. */
export function defenceOrders(c: Candidate, catalog: Catalog, rng: () => number, input?: SearchInput): Candidate[] {
  const field = defenceScenario(input, c.challengeIds);
  const actions = describe(c, catalog, field);
  if (actions.length !== 10) return [];
  const potential = actions.reduce((s, a) => s + a.damage + a.duoGain * .8, 0);
  const kill = field.goal > 0 ? Math.max(0, Math.min(1, (potential / field.goal - .95) / .2)) : .5;
  const parent = withPolicy(c, 'effects-score');
  return [0, 1, 2].map(style => {
    const plan = schedule(actions, style, kill, rng);
    // An exact pair is useful for a cleanse and its beneficiary. A priority
    // plan also works when just one of the two intended spells is visible.
    return withPlan(parent, plan, style === 0 ? 'turn' : 'priority');
  });
}
