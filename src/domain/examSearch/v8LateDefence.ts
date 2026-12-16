import { parseMagicBuffsFromEtc } from '@/utils/buffParser';
import type { Catalog } from './candidateGenerator';
import type { Candidate, SearchInput } from './types';
import { withPlan } from './variants';
import { defenceMagic, defenceScenario } from './v8Defence';

type Pair = [string, string];
interface Spell {
  slot: number;
  character: string;
  duo?: string;
  hold: number;
}

/**
 * Reconsider the timing of a reciprocal DUO on an established team.
 * These are soft turn preferences. Neither spell is forced if the hand
 * or the public battle state suggests a better pair.
 */
export function lateDefenceOrders(input: SearchInput, catalog: Catalog, parent: Candidate): Candidate[] {
  const original = parent.preferredPlan;
  if (input.preset.kind !== 'DEFENCE' || parent.cards.length !== 5 || original?.length !== 5 ||
      parent.policy.startsWith('learned-hand') || original.some(pair => pair.length !== 2)) return [];
  const ids = original.flat();
  if (new Set(ids).size !== 10) return [];

  const field = defenceScenario(input, parent.challengeIds);
  const spells = new Map<string, Spell>();
  for (let slot = 0; slot < parent.cards.length; slot++) {
    const card = parent.cards[slot];
    const raw = catalog[card.name];
    if (!raw) return [];
    const buffs = parseMagicBuffsFromEtc(raw, { allowM3: true });
    for (const m of card.selectedMagic) {
      const x = defenceMagic(card, m, raw, buffs, field);
      // A turn-five KO can skip both incoming hits. Reserve high exposure
      // and low offensive value, while keeping early cleanse and regeneration.
      const exposure = x.match.cost / Math.max(.1, field.loss);
      const strength = x.hits * (x.base + x.bonus) * x.match.damage;
      const hold = exposure - .12 * strength - 2 * Number(x.clear > 0 || x.regen > 0);
      const duo = m === 2 && raw.rare === 'SSR' && card.magicLevels[1] >= 5 ? raw.duo : undefined;
      spells.set(slot + '-M' + m, { slot, character: raw.chara, duo, hold });
    }
  }
  if (!ids.every(id => spells.has(id))) return [];
  const mutual = original.findIndex(([i, j]) => {
    const a = spells.get(i)!, b = spells.get(j)!;
    return a.slot !== b.slot && !!a.duo && !!b.duo && a.duo === b.character && b.duo === a.character;
  });
  if (mutual < 0 || mutual === 4) return [];

  const delayed: Pair[] = original.map(([a, b]) => [a, b]);
  // Turn four is beyond opening effects and still precedes the finisher.
  if (mutual !== 3) delayed.splice(3, 0, delayed.splice(mutual, 1)[0]);
  const hold = (id: string) => spells.get(id)!.hold;
  const free = hold(delayed[4][0]) > hold(delayed[4][1]) ? 1 : 0;
  let highest = hold(delayed[4][free]);
  let fromTurn = -1, fromSlot = -1;
  for (const turn of [1, 2]) for (const slot of [0, 1]) {
    const value = hold(delayed[turn][slot]);
    if (value > highest) { highest = value; fromTurn = turn; fromSlot = slot; }
  }

  const candidates: Candidate[] = [];
  if (fromTurn >= 0) {
    const revised: Pair[] = delayed.map(([a, b]) => [a, b]);
    const source = revised[fromTurn];
    [source[fromSlot], revised[4][free]] = [revised[4][free], source[fromSlot]];
    candidates.push(withPlan(parent, revised, 'priority'));
  }
  if (mutual !== 3 || parent.preferredPlanMode !== 'priority') {
    candidates.push(withPlan(parent, delayed, 'priority'));
  }
  return candidates;
}
