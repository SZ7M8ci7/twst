import model from '@/assets/examModels/formation-v9.json';
import { getMaxLevelAtLimitBreak } from '@/constants/levels';
import type { Catalog } from './candidateGenerator';
import { additionalLevelCost, levelAllocationSteps } from './levelAllocation';
import { expectedBestScore } from './statistics';
import { actorFor9, formation9 } from './v9Formation';
import { allocationCards, candidateSatisfiesConstraints, cardVariants, upgradeCost, upgradeTargets, withPlan, withPolicy } from './variants';
import type { Candidate, SearchInput, SearchResult } from './types';

export function canTrain9(input: SearchInput, catalog: Catalog): boolean {
  if (!input.budget && !input.additionalLevelCap) return false;
  return input.roster.some(card => {
    const rare = catalog[card.name].rare;
    return (!!input.additionalLevelCap && card.level < getMaxLevelAtLimitBreak(rare, card.totsu))
      || upgradeTargets(card, rare, input.budget, input.itemsPerLimitBreak).length > 0;
  });
}

export function hasTraining9(c: Candidate) {
  return c.cost > 0 || additionalLevelCost(c.cards) > 0;
}

// Keep both the current roster and a verified example of each feasible cost.
// A purely cost-sorted slice could discard every investment before display.
export function trainingFinalists9(ranked: SearchResult[]): SearchResult[] {
  const bands = new Map<string, SearchResult[]>();
  const investments = new Set<string>();
  for (const row of ranked) {
    const c = row.candidate;
    // The table folds policies and magic pairs for the same investment.
    const investment = JSON.stringify(c.cards.map(x => [x.name, x.support, x.totsu, x.level]));
    if (investments.has(investment)) continue;
    investments.add(investment);
    const key = hasTraining9(c) ? String(c.cost) : 'original';
    const band = bands.get(key) ?? [];
    band.push(row);
    bands.set(key, band);
  }
  const keep = new Set<SearchResult>();
  for (let i = 0; keep.size < Math.min(8, investments.size); i++) {
    for (const band of bands.values()) {
      if (band[i]) keep.add(band[i]);
      if (keep.size === 8) break;
    }
  }
  return ranked.filter(row => keep.has(row));
}

interface TrainingContext {
  input: SearchInput;
  catalog: Catalog;
  lane: number;
  nonce: string;
  parents: Candidate[];
  stop: () => boolean;
  pause: () => Promise<void>;
  screen: (candidate: Candidate, trials: number) => Promise<SearchResult | undefined>;
  verify: (row: SearchResult, trials: number) => Promise<void>;
}

// A new M3 can replace a spell referenced by the old play order. Only keep
// the plan when the same two spells are still equipped on every card.
function equip(input: SearchInput, parent: Candidate, cards: Candidate['cards']) {
  const team = withPolicy({ ...parent, cards, cost: upgradeCost(input, cards) }, parent.policy);
  return parent.preferredPlan && cards.every((c, i) =>
    c.selectedMagic.join() === parent.cards[i].selectedMagic.join())
    ? withPlan(team, parent.preferredPlan, parent.preferredPlanMode ?? 'turn') : team;
}

/** Generate nominations at each card's potential, then rebuild the team from
 * the real collection. Only a legal allocation can reach the battle engine. */
function* potentialTeams(ctx: TrainingContext) {
  const { input, catalog, nonce, lane, stop } = ctx;
  const owned = new Map(input.roster.map(card => [card.name, card]));
  const breakRoom = new Map<string, number>();
  const roster = input.roster.map(card => {
    const rare = catalog[card.name].rare;
    const targets = upgradeTargets(card, rare, input.budget, input.itemsPerLimitBreak);
    if (targets.length) breakRoom.set(card.name, targets.length);
    const { level, totsu } = cardVariants(card, rare, false, targets.at(-1), input.additionalLevelCap)[0];
    return { ...card, level, totsu };
  });
  const preview = { ...input, roster };
  const actor = formation9(preview, catalog, actorFor9(model.models, preview, lane % 2 === 1), nonce, stop, breakRoom);
  for (const proposal of actor.propose(lane)) {
    const cards = proposal.cards.map(card => {
      if (card.support) return card;
      const options = cardVariants(owned.get(card.name)!, catalog[card.name].rare);
      return options.find(c => c.selectedMagic.join() === card.selectedMagic.join()) ?? options[0];
    });
    yield equip(input, proposal, cards);
  }
}

export async function searchTraining9(ctx: TrainingContext) {
  const { input, catalog, lane, nonce, stop, pause, screen, verify } = ctx;
  const actors = new Map<string, ReturnType<typeof formation9>>();
  const considered = new Set<string>();
  const proposals = potentialTeams(ctx);
  const policy = input.preset.kind === 'ATTACK' ? 'learned-hand-v9-tail' : 'learned-hand-v9';
  // A maxed leader may have no room for growth. Start half the workers
  // (including the single-worker case) with a team that can use the budget.
  // Still compare smaller allocations and the actual leading teams.
  function* parents() {
    if (input.budget && lane % 2 === 0) {
      const first = proposals.next();
      if (!first.done) yield first.value;
    }
    for (const parent of ctx.parents) {
      yield parent;
      const next = proposals.next();
      if (!next.done) yield next.value;
    }
    yield* proposals;
  }
  try {
    for (const parent of parents()) {
      if (stop()) return;
      const family = withPolicy(parent, policy).id;
      if (considered.has(family)) continue;
      considered.add(family);
      const key = JSON.stringify(parent.challengeIds);
      let actor = actors.get(key);
      if (!actor) {
        const challengeLocks = { ...input.challengeLocks };
        for (const c of input.preset.specialChallenges ?? [])
          challengeLocks[c.id] = parent.challengeIds.includes(c.id) ? 'on' : 'off';
        actor = formation9({ ...input, challengeLocks }, catalog, actorFor9(model.models, input, lane % 2 === 1), nonce, stop);
        actors.set(key, actor);
      }
      const { rate } = actor;
      const bands = new Map<number, Candidate[]>();
      let steps = 0;
      for (const cards of allocationCards(input, parent, catalog)) {
        if (++steps % 32 === 0) { await pause(); if (stop()) return; }
        const cost = upgradeCost(input, cards);
        if (!cost && !input.additionalLevelCap) continue;
        const estimate = rate(cards);
        const band = bands.get(cost) ?? [];
        if (band.length === 3 && estimate <= band[2].estimate) continue;
        band.push({ ...equip(input, parent, cards), estimate });
        band.sort((a, b) => b.estimate - a.estimate);
        bands.set(cost, band.slice(0, 3));
      }
      const groups = [...bands.values()].sort((a, b) => b[0].cost - a[0].cost);
      if (lane % 2) groups.reverse();
      const batches: SearchResult[][] = [];
      for (const band of groups) {
        const batch: SearchResult[] = [];
        const offer = async (c: Candidate) => {
          if (stop() || !hasTraining9(c) || !candidateSatisfiesConstraints(input, c, catalog)) return;
          const row = await screen(c, input.preset.kind === 'ATTACK' ? 40 : 20);
          if (row) batch.push(row);
        };
        for (const team of band) {
          if (stop()) return;
          const allocations = levelAllocationSteps(input, team, catalog, rate);
          let next = allocations.next();
          while (!next.done) {
            await pause();
            if (stop()) return;
            next = allocations.next();
          }
          const options = next.value.filter(hasTraining9).sort((a, b) => b.estimate - a.estimate);
          if (!options.length) continue;
          await offer(options[0]);
          await offer(withPolicy(options[0], policy));
          // A partial allocation can avoid a premature BASIC finish. Also
          // try a full allocation even if the actor prefers a smaller one.
          const ordered = options.slice().sort((a,b) => additionalLevelCost(b.cards) - additionalLevelCost(a.cards));
          const other = ordered[0] === options[0] ? ordered.at(-1) : ordered[0];
          if (other && other !== options[0]) await offer(other);
          if (input.additionalLevelCap && team.cost) await offer(team);
        }
        if (!batch.length) continue;
        const quality = (x: SearchResult) => expectedBestScore(x.development, input.attempts)
          || (x.development.fitnessSum ?? 0) / Math.max(1, x.development.scores.length) * .001;
        batch.sort((a, b) => quality(b) - quality(a));
        await verify(batch[0], 128);
        batches.push(batch);
      }
      for (const batch of batches) {
        if (stop()) return;
        await verify(batch[0], input.preset.kind === 'ATTACK' ? 768 : 384);
        if (batch[1]?.developmentBest?.score) await verify(batch[1], 320);
      }
    }
  } finally {
    proposals.return(undefined);
  }
}
