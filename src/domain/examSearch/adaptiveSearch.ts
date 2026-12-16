import type { Catalog } from '@/domain/examSearch/candidateGenerator';
import type { Candidate, SearchInput, SearchResult } from '@/domain/examSearch/types';

export type TraceStage = 'generated' | 'firstScore' | 'screened' | 'extra' | 'selected' | 'validated' | 'displayed';
export interface SearchExperiment {
  version?: string;
  early?: boolean;
  adaptive?: boolean;
  hand?: boolean;
  propose?: (input: SearchInput, catalog: Catalog, seed: string, stop: () => boolean) => Candidate[];
  trace?: (stage: TraceStage, result: SearchResult, reason: string) => void;
}

// Estimate how often a positive trial occurs separately from the value
// conditional on success. Shrink the upper tail toward the positive mean:
// one lucky draw in a short screen should not consume all remaining work.
export function developmentSignals(row: SearchResult, attempts: number) {
  const { scores, fitnessSum } = row.development;
  const positive = scores.filter(s => Number.isFinite(s) && s > 0).sort((a,b) => b-a);
  const n = scores.length, hits = positive.length;
  const rate = hits / (n + 16);
  const reach = -Math.expm1(attempts * Math.log1p(-rate));
  const mean = positive.reduce((a,b) => a + b, 0) / Math.max(1,hits);
  const take = Math.max(1,Math.ceil(hits / Math.min(20, Math.max(1,attempts * rate))));
  const tail = (positive.slice(0,take).reduce((a,b) => a + b,0) + 2 * mean) / (take + 2);
  const peak = positive[0] ?? 0;
  const ceiling = Math.max(peak, row.criticalScout?.score ?? 0, row.importance?.upperScore ?? 0);
  const value = reach * tail * (n + 16) / (n + 32);
  return { row, n, hits, rate, tail, value, peak, ceiling, fitness:(fitnessSum ?? 0) / Math.max(1,n) };
}

/** Rotate a measured leader, a high ceiling, an uncertain challenger and
 * a near miss in each cost band. Only ordinary discovery affects the leader.
 * Forced effects / importance sampling may request work but never add hits. */
export function adaptiveContenders(pool: SearchResult[], attempts: number, limit = 4) {
  const bands = new Map<number, ReturnType<typeof developmentSignals>[]>();
  for (const result of pool) {
    if (result.development.scores.length >= 512) continue;
    const cost = result.candidate.cost, group = bands.get(cost) ?? [];
    group.push(developmentSignals(result,attempts));
    bands.set(cost,group);
  }
  const winners: { row: SearchResult; reason: string }[] = [];
  for (const cost of [...bands.keys()].sort((a,b) => a-b)) {
    const group = bands.get(cost)!;
    const used = new Set<string>();
    function choose(reason: string, priority: (s: typeof group[number]) => number) {
      if (used.size >= limit) return;
      let best: typeof group[number] | undefined, value = -Infinity;
      for (const item of group) {
        if (used.has(item.row.candidate.id)) continue;
        const score = priority(item);
        if (score > value) { best = item; value = score; }
      }
      if (!best) return;
      used.add(best.row.candidate.id);
      winners.push({ row: best.row, reason });
    }
    const leader = Math.max(...group.map(s => s.value),0);
    choose('measured', s => s.hits ? s.value : -Infinity);
    choose('rare', s => s.peak > 0 ? s.peak / Math.sqrt(s.n + 16) : -Infinity);
    choose('uncertain', s => s.ceiling > 0 ? (Math.max(0,s.ceiling-leader) + .1*s.ceiling) / Math.sqrt(s.n+16) : -Infinity);
    choose('near-miss', s => s.hits ? -Infinity : s.fitness / Math.sqrt(s.n+16) - s.n * .001);
    for (let i = 0; i < limit && used.size < group.length && used.size < limit; i++)
      choose('coverage', s => (s.value + Math.max(0,s.fitness) + 1) / Math.sqrt(s.n+16));
  }
  return winners;
}
