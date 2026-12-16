import { parseMagicBuffsFromEtc } from '@/utils/buffParser';
import { getBuddyStatusForCharacter, getBuddyStatusSummary } from '@/utils/buddyEffects';
import { recalculateATK, recalculateHP } from '@/utils/calculations';
import type { Catalog } from './candidateGenerator';
import type { Candidate, SearchCard, SearchInput } from './types';
import { candidateSatisfiesConstraints, cardVariants, examUsesSupport, withPlan, withPolicy } from './variants';
import { defenceOrders } from './v8Timing';
import { defenceMagic, defenceScenario } from './v8Defence';

type Field = ReturnType<typeof defenceScenario>;
type Value = { card: SearchCard; damage: number; defence: number; duo: number; cost: number };
type Unit = { id: number; character: string; links: Map<string, number>; values: Value[][] };

function evaluate(cards: SearchCard[], catalog: Catalog, field: Field, id: number): Unit {
  const card = cards[0], raw = catalog[card.name];
  const buffs = parseMagicBuffsFromEtc(raw, { allowM3: true });
  const hp = recalculateHP(raw, card.level, card.totsu === 4) / 1000;
  const atk = recalculateATK(raw, card.level, card.totsu === 4) / 1000;
  const links = new Map<string, number>();
  const link = (name: string, bit: number) => {
    if (name) links.set(name, (links.get(name) ?? 0) | bit);
  };
  const buddies = [1, 2, 3].map(i => {
    link(raw['buddy' + i + 'c'], 1 << (i - 1));
    const status = getBuddyStatusForCharacter(raw, i, { totsu: card.totsu, isActive: true });
    return getBuddyStatusSummary(status, card.buddyLevels[i - 1]);
  });
  if (raw.rare === 'SSR' && card.magicLevels[1] >= 5) link(raw.duo, 8);
  const magic = [1, 2, 3].map(m => {
    const x = defenceMagic(card, m, raw, buffs, field);
    const broad = buffs.some(b => b.magicOption === 'M' + m &&
      (b.buffOption === 'ATKDOWN' || b.buffOption === 'ダメージDOWN') &&
      (b.targetType === 'opponentSelected' || b.targetType === 'opponentAll'));
    const block = x.mitigation * (broad ? 1.45 : .58);
    return { x, defence: hp * x.regen * 1.12 + atk * x.heal + block + x.guard * .58 - x.match.cost * .76 };
  });
  const values: Value[][] = [];
  for (let mask = 0; mask < 16; mask++) {
    let bulk = hp, attack = 1, bonus = 0;
    for (let j = 0; j < 3; j++) if (mask & (1 << j)) {
      const b = buddies[j];
      bulk += hp * (b.hpRate + 4 * b.continueHealRate);
      attack += b.atkRate;
      bonus += b.damageRate;
    }
    values.push(cards.map(option => {
      let defence = bulk, damage = 0, duo = 0, cost = 0;
      for (const slot of option.selectedMagic) {
        const m = magic[slot - 1], x = m.x;
        const paired = slot === 2 && !!(mask & 8);
        const mult = paired ? 2.4 * (x.duo + bonus + x.bonus) : x.hits * (x.base + bonus + x.bonus);
        damage += atk * (attack + x.atk) * mult * x.crit * x.match.damage;
        defence += m.defence;
        cost += x.match.cost;
        if (paired) duo++;
      }
      return { card: option, damage, defence, duo, cost };
    }));
  }
  return { id, character: raw.chara, links, values };
}

function active(unit: Unit, team: Unit[]) {
  let mask = 0;
  for (const other of team) if (other !== unit) mask |= unit.links.get(other.character) ?? 0;
  return unit.values[mask];
}

// The battle simulator still decides whether to keep any of these. A bad
// element can be a worthwhile trade for healing, evasion or a needed DUO.
export function ordinaryDefenceMoves(input: SearchInput, catalog: Catalog, parent: Candidate): Candidate[] {
  if (input.preset.kind !== 'DEFENCE' || examUsesSupport(input.preset) || parent.cards.length !== 5 ||
      parent.cards.some(c => c.support || !catalog[c.name])) return [];
  const field = defenceScenario(input, []);
  const team = parent.cards.map((c, i) => {
    const variants = cardVariants(c, catalog[c.name].rare);
    return evaluate(variants.map(v => ({ ...c, selectedMagic: v.selectedMagic })), catalog, field, i);
  });
  const options = team.map(unit => active(unit, team));
  const chosen = options.map((choices, i) => choices.find(x =>
    x.card.selectedMagic.join() === parent.cards[i].selectedMagic.join())!);
  if (chosen.some(c => !c)) return [];
  const damage = chosen.reduce((s, c) => s + c.damage, 0);
  const moves: { score: number; candidate: Candidate }[] = [];
  for (let i = 0; i < team.length; i++) {
    const old = chosen[i];
    for (const item of options[i]) {
      if (old === item) continue;
      const improvement = item.defence - old.defence;
      const lost = Math.max(0, Math.min(damage, field.goal * 1.06) - (damage + item.damage - old.damage));
      const score = improvement - .52 * lost + 1.15 * (item.duo - old.duo);
      if (score < .5 || item.cost >= old.cost || improvement < .5 * (old.cost - item.cost)) continue;
      const cards = parent.cards.slice();
      cards[i] = item.card;
      moves.push({ score, candidate: withPolicy({ ...parent, cards }, 'effects-score') });
    }
  }
  const result = moves.sort((a, b) => b.score - a.score).slice(0, 2).map(m => m.candidate);
  // If the team is unlikely to finish in ten spells, favour survival
  // through the last two hits instead of prioritising the finisher.
  if (damage < field.goal * .93 && parent.policy !== 'balanced') result.unshift(withPolicy(parent, 'balanced'));
  return result;
}

type Pick = { score: number; team: Unit[]; cards: SearchCard[] };

// Starting with two reciprocal buddy pairs lets a card with mediocre
// standalone stats activate both pairs in the final slot. Evaluate several
// marginal damage prices so the last card can change the spell selection.
function rate(team: Unit[], field: Field): Pick {
  const options = team.map(unit => active(unit, team));
  const target = field.goal * team.length / 5 * 1.045;
  let best = -Infinity, cards: SearchCard[] = [];
  for (const price of [.08, .37, .80]) {
    let damage = 0, value = 0;
    const chosen: SearchCard[] = [];
    for (const group of options) {
      let peak = -Infinity, pick = group[0];
      for (const x of group) {
        const next = x.defence + price * x.damage + x.duo * .8;
        if (next > peak) { peak = next; pick = x; }
      }
      damage += pick.damage;
      value += pick.defence + pick.duo * .8;
      chosen.push(pick.card);
    }
    value -= Math.max(0, target - damage) * .62 + Math.max(0, damage - target) * .05;
    if (value > best) { best = value; cards = chosen; }
  }
  return { score: best, team, cards };
}

// Prioritise mitigation and regeneration before a linked DUO finish.
// Keep the pairings from the shared timing solver, changing their order
// only when there is a reciprocal pair and a separate finisher.
function pairedOrder(input: SearchInput, catalog: Catalog, candidate: Candidate, field: Field): Candidate {
  const initial = defenceOrders(candidate, catalog, () => .5, input)[0]?.preferredPlan;
  if (!initial || initial.length !== 5) return candidate;
  const info = candidate.cards.flatMap((card, slot) => {
    const raw = catalog[card.name];
    const buffs = parseMagicBuffsFromEtc(raw, { allowM3: true });
    return card.selectedMagic.map(m => ({
      id: slot + '-M' + m, who: raw.chara, spell: defenceMagic(card, m, raw, buffs, field),
      duo: m === 2 && card.magicLevels[1] >= 5 && raw.rare === 'SSR' ? raw.duo : undefined,
    }));
  });
  const pairs = initial.map(([i, j]) => {
    const a = info.find(x => x.id === i)!, b = info.find(x => x.id === j)!;
    const left = a.duo && a.duo === b.who, right = b.duo && b.duo === a.who;
    const mutual = !!(left && right);
    const finish = (left && b.spell.heal > 0) || (right && a.spell.heal > 0);
    const early = a.spell.regen > 0 || b.spell.regen > 0;
    const position = early ? 1 : finish ? 5 : mutual ? 4 : left || right ? 3 : 2;
    const reverse = early ? a.spell.regen > b.spell.regen : finish ? !!right : !!left && !right;
    return { mutual, finish, position, pair: (reverse ? [j, i] : [i, j]) as [string, string] };
  });
  if (!pairs.some(p => p.mutual) || !pairs.some(p => p.finish)) return candidate;
  const order = pairs.sort((a, b) => a.position - b.position).map(p => p.pair);
  return withPlan(candidate, order, 'priority');
}

export function ordinaryDefenceSeeds(input: SearchInput, catalog: Catalog, stop: () => boolean): Candidate[] {
  if (input.preset.kind !== 'DEFENCE' || examUsesSupport(input.preset) || stop()) return [];
  const field = defenceScenario(input, []);
  const units: Unit[] = [];
  // With a strong elemental counter, the ordinary elemental beam already
  // covers these roles better than a reciprocal buddy search.
  if ([...field.match.values()].some(x => x.damage > 1.1)) return [];
  const used = new Set<string>();
  for (const card of input.roster) {
    if (stop()) return [];
    const raw = catalog[card.name];
    if (!raw || used.has(card.name)) continue;
    used.add(card.name);
    units.push(evaluate(cardVariants(card, raw.rare), catalog, field, units.length));
  }
  const pairs: Pick[] = [];
  for (const a of units) {
    if (stop()) return [];
    for (let j = 0; j < a.id; j++) {
      const b = units[j];
      if (a.links.has(b.character) && b.links.has(a.character)) pairs.push(rate([a, b], field));
    }
  }
  const compare = (a: Pick, b: Pick) => b.score - a.score;
  const top = pairs.sort(compare).slice(0, 68);
  const bases: Pick[] = [];
  for (let i = 0; i < top.length; i++) {
    if (stop()) return [];
    const a = top[i].team;
    for (let j = 0; j < i; j++) {
      const b = top[j].team;
      if (!b.some(t => a.includes(t))) bases.push(rate([...a, ...b], field));
    }
  }
  // Keep the shortlist bounded. No need to format identities or validate
  // constraints on a team that already trails eight legal completions.
  const lineups: Pick[] = [];
  for (const { team } of bases.sort(compare).slice(0, 32)) {
    if (stop()) return [];
    for (const slot of units) {
      if ((slot.id & 63) === 0 && stop()) return [];
      if (team.includes(slot)) continue;
      const row = rate([...team, slot], field);
      if (lineups.length === 8 && lineups[7].score >= row.score) continue;
      if (lineups.some(r => r.team.every(u => row.team.includes(u)))) continue;
      if (!candidateSatisfiesConstraints(input, row, catalog)) continue;
      lineups.push(row);
      lineups.sort(compare);
      if (lineups.length > 8) lineups.pop();
    }
  }
  return lineups.slice(0, 4).map(({ score, cards }) => {
    const c = withPolicy({ cards, challengeIds: [], policy: 'effects-score', cost: 0, estimate: score, id: '' }, 'effects-score');
    return stop() ? c : pairedOrder(input, catalog, c, field);
  });
}
