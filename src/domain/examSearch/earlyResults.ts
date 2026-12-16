import { emptySamples, type ExamSearchMode, type SearchInput, type SearchResult } from '@/domain/examSearch/types';
import { searchDevelopmentQuality } from '@/domain/examSearch/statistics';
import type { SessionCheckpoint } from '@/domain/examSearch/scheduler';
import { MAX_FINALISTS } from '@/domain/examSearch/sampling';

export function showsEarlyResults(mode?: ExamSearchMode) {
  return mode === 'early' || mode === 'fixed' || mode === 'hybrid' || mode === 'adaptive';
}

/** A view only. Neither replay seeds nor samples from discovery enter validation. */
export function earlyResults(input: SearchInput, finalists: SearchResult[], pool: SearchResult[]): SearchResult[] {
  const tested = finalists.filter(r => r.validation.scores.length > 0);
  if (tested.length && tested.length === finalists.length) return tested;
  const excluded = new Set(tested.map(r => r.candidate.id));
  const candidates = pool.filter(r => (r.developmentBest?.score ?? 0) > 0 && !excluded.has(r.candidate.id))
    .map(r => ({ r, quality: searchDevelopmentQuality(r.development, input) }))
    .sort((a, b) => a.r.candidate.cost - b.r.candidate.cost || b.quality - a.quality);
  const teams = new Set<string>();
  for (const { r } of candidates) {
    if (tested.length >= MAX_FINALISTS) break;
    const key = JSON.stringify(r.candidate.cards.map(c => [c.name,c.support]).sort());
    if (teams.has(key)) continue;
    teams.add(key);
    tested.push({ candidate: r.candidate, provisional: true, observedBest: r.developmentBest,
      development: emptySamples(), validation: emptySamples(), validationTarget: r.validationTarget });
  }
  return tested;
}

export function checkpointRows(input: SearchInput, checkpoint: SessionCheckpoint): SearchResult[] {
  if (!showsEarlyResults(checkpoint.searchMode)) return checkpoint.finalists;
  if (!checkpoint.parallel) return earlyResults(input, checkpoint.finalists, checkpoint.pool);
  const rows = new Map(checkpoint.finalists.filter(r => r.validation.scores.length).map(r => [r.candidate.id,r]));
  for (const child of checkpoint.parallel.checkpoints) {
    for (const row of earlyResults(input,child.finalists,child.pool)) {
      const previous = rows.get(row.candidate.id);
      if (!previous || previous.provisional && !row.provisional) rows.set(row.candidate.id,row);
    }
  }
  return [...rows.values()];
}
