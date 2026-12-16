import bundled from '@/assets/examModels/formation-ranking-v2.json';
import { createCompletionCheck } from './completion';
import { formationFeatures, formationRandom, formationSpace } from './learnedFormation';
import { candidateSatisfiesConstraints, cardVariants, challengeVariants, examUsesSupport } from './variants';
import type { Catalog } from './candidateGenerator';
import type { Candidate, SearchCard, SearchInput } from './types';

export type RankingMode = 'fixed' | 'trained';
export const rankingFeatures = [...formationFeatures, 'damageVsHp', 'hpVsPressure', 'effectiveReserve', 'burstWithDuo'];
export interface FormationModel {
  rate: number[];
  upper: number[];
}
export interface FormationOption {
  candidate: Candidate;
  x: number[];
  fixed: number;
}

export function formationCategory(input: SearchInput) {
  return (examUsesSupport(input.preset) ? 'unified/' : 'normal/') + input.preset.kind;
}

// Score a *complete* formation. Neither card IDs nor exam names enter the fit.
// Additional levels and limit breaks remain the ordinary scheduler's job.
export function formationEvaluator(input: SearchInput, catalog: Catalog, ids: string[]) {
  const space = formationSpace(input, catalog, ids);
  const exam = input.preset;
  const effects = (exam.specialChallenges ?? []).filter(c => ids.includes(c.id)).flatMap(c => c.effects);
  const enemyHp = effects.reduce((v, e) => e.kind === 'enemyMaxHp' && e.value ? e.value : v, exam.enemyHp);
  const actions = exam.enemies.flatMap(e => e.actions);
  const damage = actions.reduce((sum, a) => sum + a.estimatedDamage, 0) / Math.max(1, actions.length);
  const pressure = effects.reduce((v, e) => v + (e.kind === 'enemyAttackUp' || e.kind === 'playerDamageTakenUp'
    ? (e.value ?? 0) * Math.min(5, e.duration ?? 1) / 500 : 0), 1);
  const healing = effects.reduce((v, e) => v + (e.kind === 'enemyContinueHeal' ? (e.value ?? 0) * (e.duration ?? 1) : 0), 0);
  function describe(cards: SearchCard[]) {
    const x = space.describe(cards);
    const attack = Math.min(3, x[0] * 100000 / Math.max(1, enemyHp + healing));
    const survival = Math.min(3, (x[3] * 80000 + x[4] * 20000) / Math.max(12000, damage * 9 * pressure));
    return [...x, attack, survival, survival * (1 + .4 * x[15]), x[1] * x[2]];
  }
  // Three views keep a survivable team and a high-ceiling team in the same pool.
  function value(x: number[], view = 0) {
    const defence = x[3] + .24 * x[4] + .15 * x[5] + .20 * x[15] + .22 * x[21];
    const attack = x[0] + .20 * x[8] + .12 * x[16] + .12 * x[2] + .14 * x[19];
    const resistance = .08 * (x[11] + x[12] + x[13] + x[14]) + .04 * x[17];
    const burst = .85 * x[1] + .18 * x[22] + .16 * x[16] + .14 * x[8];
    if (view === 1) return defence + .29 * attack + resistance;
    if (view === 2) return attack + .17 * defence + .32 * burst + resistance;
    if (exam.kind === 'DEFENCE') return defence + .17 * Math.min(1, x[19]) + .12 * x[0] + resistance;
    if (exam.kind === 'ATTACK') return attack + .44 * defence + resistance;
    return burst + .39 * x[2] + .36 * Math.min(1.2, x[19]) + .09 * defence + resistance;
  }
  function option(cards: SearchCard[]): FormationOption {
    const x = describe(cards);
    return { candidate: space.candidate(cards), x, fixed: value(x) };
  }
  return { describe, value, option };
}

export function formationPool(input: SearchInput, catalog: Catalog, seed: string, stop: () => boolean): FormationOption[] {
  if (stop()) return [];
  const unified = examUsesSupport(input.preset), count = unified ? 4 : 5;
  const excluded = new Set(input.excludedSupportNames);
  const supports = unified ? input.supports.filter(c => !excluded.has(c.name)) : [];
  if (input.roster.length < count || (unified && !supports.length)) return [];
  const canFinish = createCompletionCheck(input, catalog, input.roster, supports);
  const ids = challengeVariants(input)[0];
  const evaluator = formationEvaluator(input, catalog, ids);
  const rng = formationRandom(seed);
  const isRequired = (c: SearchCard) => input.requiredCards?.includes(c.name)
    || input.requiredCharacters?.includes(catalog[c.name].chara);
  function index(roster: SearchInput['roster'], guest: boolean) {
    const points: { card: SearchCard; views: number[] }[] = [];
    for (const entry of roster) {
      if (stop()) break;
      for (const card of cardVariants(entry, catalog[entry.name].rare, guest)) {
        const x = evaluator.describe([card]);
        points.push({card, views: [0, 1, 2].map(view => evaluator.value(x, view))});
      }
    }
    return [0, 1, 2].map(view => {
      const cards = points.slice().sort((a, b) => b.views[view] - a.views[view]).map(p => p.card);
      const names = new Map<string, SearchCard>(), characters = new Map<string, SearchCard>();
      for (const card of cards) {
        if (!names.has(card.name)) names.set(card.name, card);
        const character = catalog[card.name].chara;
        if (!characters.has(character)) characters.set(character, card);
      }
      const base = [...new Set([...cards.slice(0, 12), ...[...names.values()].slice(0, 10),
        ...[...names.values()].filter(isRequired)])];
      return { base, names, characters, cards };
    });
  }
  const own = index(input.roster, false), guests = index(supports, true);
  const pool = new Map<string, FormationOption>();
  function remember(cards: SearchCard[]) {
    if (cards.length !== 5 || !candidateSatisfiesConstraints(input, { cards }, catalog)) return;
    const ordered = [...cards].sort((a, b) => Number(a.support) - Number(b.support));
    const key = JSON.stringify(ordered.map(c => [c.support, c.name, c.selectedMagic]).sort());
    if (!pool.has(key)) pool.set(key, evaluator.option(ordered));
  }
  // Reuse saved high-scoring names, but reconstruct every card from the current roster.
  for (const names of (input.seedTeams ?? []).slice(0, 2)) {
    if (names.length !== 5 || new Set(names.slice(0, count)).size !== count) continue;
    const cards = names.map((name, i) => (i < count ? own : guests)[0].names.get(name));
    if (cards.every((c): c is SearchCard => !!c)) remember(cards);
  }
  function fill(base: SearchCard[], view: number, supportFirst: boolean, offset: number) {
    const cards = base.slice();
    while (cards.length < 5 && !stop()) {
      const guest = unified && !cards.some(c => c.support) && (supportFirst || cards.length === count);
      const index = (guest ? guests : own)[view], choices = new Set(index.base);
      for (const card of cards) {
        const raw = catalog[card.name];
        for (const name of [raw.duo, raw.buddy1c, raw.buddy2c, raw.buddy3c]) {
          const link = index.characters.get(name);
          if (link) choices.add(link);
        }
      }
      for (let j = 0; j < 4; j++) choices.add(index.cards[Math.floor(rng() * index.cards.length)]);
      const row: {card: SearchCard; value: number}[] = [];
      for (const card of choices) {
        if (!guest && cards.some(c => !c.support && c.name === card.name)) continue;
        const team = [...cards, card];
        if (canFinish && !canFinish(team)) continue;
        row.push({card, value: evaluator.value(evaluator.describe(team), view)});
      }
      if (!row.length) return;
      row.sort((a, b) => b.value - a.value);
      cards.push(row[Math.min(offset, row.length - 1)].card);
      offset = 0;
    }
    if (!stop()) remember(cards);
  }
  for (let i = 0; i < 10 && !stop(); i++) fill([], i % 3, i % 2 === 0, Math.floor(i / 3));
  // Keep neighbours of strong formations, including equipment variations, in
  // the same pre-ranked pool. The full spell search is shared with the baseline.
  const parents = [...pool.values()].sort((a, b) => b.fixed - a.fixed).slice(0, 2);
  for (const { candidate } of parents) {
    if (stop()) break;
    const cards = candidate.cards, pos = Math.floor(rng() * count);
    fill(cards.filter((_, i) => i !== pos), 0, false, 1);
    fill(cards.filter((_, i) => i !== pos && i !== 4), 1, true, 0);
    for (const [i, card] of cards.entries()) {
      if (stop()) break;
      for (const other of cardVariants(card, catalog[card.name].rare, card.support)) {
        if (other.selectedMagic.join() !== card.selectedMagic.join()) remember(cards.map((c, j) => j === i ? other : c));
      }
    }
  }
  const unique = new Map<string, FormationOption>();
  for (const option of [...pool.values()].sort((a, b) => b.fixed - a.fixed)) {
    const key = JSON.stringify(option.candidate.cards.map(c => [c.support, c.name]).sort());
    if (!unique.has(key)) unique.set(key, option);
  }
  return [...unique.values()].slice(0, 8);
}

export function rankFormationPool(pool: FormationOption[], model?: FormationModel): Candidate[] {
  if (!model) return pool.map(p => p.candidate);
  // Both heads are within-hand contrasts. Standardize within this pool only,
  // so a large-scale prediction for one exam cannot swamp the other signal.
  const standardize = (values: number[]) => {
    const mean = values.reduce((s, x) => s + x, 0) / values.length;
    const scale = Math.sqrt(values.reduce((s, x) => s + (x - mean) ** 2, 0) / values.length);
    return values.map(x => (x - mean) / Math.max(1e-6, scale));
  };
  const head = (w: number[]) => standardize(pool.map(row => row.x.reduce((s, x, i) => s + x * w[i], 0)));
  if (pool.length < 2 || ![model.rate, model.upper].every(w => w?.length === rankingFeatures.length && w.every(Number.isFinite)))
    return pool.map(p => p.candidate);
  const rate = head(model.rate), upper = head(model.upper), fixed = standardize(pool.map(p => p.fixed));
  return pool.map((row, i) => ({candidate: row.candidate, score: .25 * fixed[i] + .30 * rate[i] + .45 * upper[i]}))
    .sort((a, b) => b.score - a.score).map(row => row.candidate);
}

export function rankedFormationProposals(input: SearchInput, catalog: Catalog, mode: RankingMode, seed: string,
  stop: () => boolean): Candidate[] {
  const pool = formationPool(input, catalog, seed, stop);
  const ready = mode === 'trained' && bundled.schema === 2 && bundled.features.join() === rankingFeatures.join();
  const models: Record<string, FormationModel> = bundled.models;
  return rankFormationPool(pool, ready ? models[formationCategory(input)] : undefined);
}
