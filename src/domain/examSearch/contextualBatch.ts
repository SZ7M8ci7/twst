import type { Catalog } from './candidateGenerator';
import { contextualFeatures, contextualSpace } from './contextualRoster';
import { formationRandom, type FormationWeights } from './learnedFormation';
import type { Candidate, SearchCard, SearchInput } from './types';
import { candidateSatisfiesConstraints, examUsesSupport } from './variants';

type Choice = { card: SearchCard; value: number };
type Branch = { prefix: SearchCard[]; choices: Choice[]; index: number; baseLoss: number; loss: number };

/** Yield distinct physical teams in order of accumulated deviations from the learned policy. */
export function* contextualCandidateStream(input: SearchInput, catalog: Catalog, weights: FormationWeights,
  seed: string, options?: {challengeIds?: string[]; includeTraining?: boolean; stopped?: () => boolean}): Generator<Candidate, void> {
  const unified = examUsesSupport(input.preset);
  const w = weights[(unified ? 'unified' : 'normal') + '/' + input.preset.kind];
  if (w?.length !== contextualFeatures.length) return;
  if (new Set(input.roster.map(c => c.name)).size < (unified ? 4 : 5)) return;
  const excluded = new Set(input.excludedSupportNames);
  if (unified && !input.supports.some(c => !excluded.has(c.name))) return;

  const space = contextualSpace(input, catalog, options?.challengeIds, options?.includeTraining);
  const rng = formationRandom(seed);
  const requiredNames = new Set(input.requiredCards);
  const requiredCharacters = new Set(input.requiredCharacters);
  const restricted = requiredNames.size > 0 || requiredCharacters.size > 0;
  const pending: Branch[] = [];
  const visited = new Set<string>();
  const ids = new Map<string, number>();
  const cardIds = new WeakMap<SearchCard, number>();
  function physicalId(card: SearchCard): number {
    const cached = cardIds.get(card);
    if (cached !== undefined) return cached;
    const key = JSON.stringify([card.name, card.support, card.level, card.totsu, card.magicLevels, card.buddyLevels]);
    const id = ids.get(key) ?? ids.size;
    ids.set(key, id);
    cardIds.set(card, id);
    return id;
  }

  function canFinish(cards: SearchCard[]): boolean {
    const names = new Set(cards.map(c => c.name));
    const chars = new Set(cards.map(c => catalog[c.name].chara));
    const missing = [...requiredNames].filter(name => !names.has(name));
    for (const name of missing) chars.add(catalog[name]?.chara);
    const otherChars = [...requiredCharacters].filter(chara => !chars.has(chara));
    return missing.length + otherChars.length <= 5 - cards.length;
  }

  function rank(prefix: SearchCard[]): Choice[] {
    let options = space.shortlist(prefix, rng);
    if (restricted) {
      const mandatory = space.options(prefix).filter(c => requiredNames.has(c.name) || requiredCharacters.has(catalog[c.name].chara));
      options = [...new Set([...options, ...mandatory])].filter(c => canFinish([...prefix, c]));
    }
    const ranked = options.map(card => {
      const value = space.features(prefix, card).reduce((sum, feature, i) => sum + feature * w[i], 0);
      return { card, value };
    }).sort((a, b) => b.value - a.value);
    // Keep the model's preferred spell pair for each possible physical choice.
    const seen = new Set<number>();
    return ranked.filter(choice => {
      const id = physicalId(choice.card);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }

  // Each prefix contributes only its next untried sibling to the queue. Later
  // siblings cannot have a smaller loss. The cheapest branch is at the end.
  function enqueue(prefix: SearchCard[], choices: Choice[], index: number, baseLoss: number): void {
    if (index >= choices.length) return;
    const loss = baseLoss + (choices[0].value - choices[index].value);
    let low = 0, high = pending.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (pending[mid].loss > loss) low = mid + 1;
      else high = mid;
    }
    pending.splice(low, 0, { prefix, choices, index, baseLoss, loss });
  }

  let prefix: SearchCard[] = [], loss = 0;
  while (!options?.stopped?.()) {
    // From the current deviation, follow the model's best action until a full
    // team is ready. Merge reorderings before expanding the same physical set.
    const key = prefix.map(physicalId).sort((a, b) => a - b).join(',');
    if (!visited.has(key)) {
      visited.add(key);
      if (prefix.length === 5) {
        const candidate = space.candidate(prefix);
        if (candidateSatisfiesConstraints(input, candidate, catalog)) yield candidate;
      } else {
        const choices = rank(prefix);
        if (choices.length) {
          enqueue(prefix, choices, 1, loss);
          prefix = [...prefix, choices[0].card];
          continue;
        }
      }
    }
    const branch = pending.pop();
    if (!branch) break;
    enqueue(branch.prefix, branch.choices, branch.index + 1, branch.baseLoss);
    prefix = [...branch.prefix, branch.choices[branch.index].card];
    loss = branch.loss;
  }
}

export function contextualBatch(input: SearchInput, catalog: Catalog, weights: FormationWeights, seed: string,
  limit = 100, onCandidate?: (candidate: Candidate) => void): Candidate[] {
  if (!Number.isSafeInteger(limit) || limit <= 0) return [];
  const output: Candidate[] = [];
  for (const candidate of contextualCandidateStream(input, catalog, weights, seed)) {
    output.push(candidate);
    onCandidate?.(candidate);
    if (output.length === limit) break;
  }
  return output;
}
