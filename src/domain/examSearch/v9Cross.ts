import type {Candidate, SearchCard, SearchInput} from './types';
import type {Catalog} from './candidateGenerator';
import {candidateSatisfiesConstraints, cardVariants, examUsesSupport, withPolicy} from './variants';
import {canonicalFormation} from './v9Identity';

// Two attacks can have three identical cards, different costumes for the
// fourth character, and unrelated fifth characters. Retain the shared
// leader's costume and try the other worker's fifth card. Recompute the
// hand decisions for this team without copying either parent's plan.
export function crossAttackTeams9(input: SearchInput, catalog: Catalog, leader: Candidate,
  peers: readonly Candidate[], stop: () => boolean): Candidate[] {
  if (input.preset.kind !== 'ATTACK' || examUsesSupport(input.preset) || input.supports.length ||
      input.budget || input.additionalLevelCap || stop()) return [];
  const eligible = (c: Candidate) => !c.cost && !c.challengeIds.length && c.cards.length === 5 &&
    c.cards.every(x => !x.support && !x.additionalLevels && !!catalog[x.name]?.chara) &&
    new Set(c.cards.map(x => x.name)).size === 5;
  if (!eligible(leader)) return [];
  const char = (x: SearchCard) => catalog[x.name].chara;
  const parents = new Set(leader.cards.map(x => x.name));
  const options = new Map<string, Candidate>();
  for (const other of peers) {
    if (stop() || options.size >= 2) break;
    if (!eligible(other)) continue;
    const extra = other.cards.filter(x => !parents.has(x.name));
    if (extra.length !== 2) continue;
    const absent = leader.cards.filter(x => !other.cards.some(y => x.name === y.name));
    const change = extra.filter(x => !absent.some(y => char(y) === char(x)));
    const remove = absent.filter(x => !extra.some(y => char(y) === char(x)));
    if (change.length !== 1 || remove.length !== 1) continue;
    const card = change[0];
    // Read the replacement's levels and unlocked pair from this input.
    const owned = input.roster.find(x => x.name === card.name);
    if (!owned) continue;
    const copy = cardVariants(owned, catalog[card.name].rare).find(x =>
      x.selectedMagic[0] === card.selectedMagic[0] && x.selectedMagic[1] === card.selectedMagic[1]);
    if (!copy) continue;
    const cards = leader.cards.map(x => x === remove[0] ? copy : x);
    const child = canonicalFormation(withPolicy({...leader, cards, estimate: 0}, 'learned-hand-v9-tail'));
    if (candidateSatisfiesConstraints(input, child, catalog)) options.set(child.id, child);
  }
  return [...options.values()];
}
