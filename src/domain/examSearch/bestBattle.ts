import type { SessionCheckpoint } from '@/domain/examSearch/scheduler';
import { emptySamples, type BasicBattleRecord, type BattleBest, type SearchResult } from '@/domain/examSearch/types';

function bestReplay(a?: BattleBest, b?: BattleBest): BattleBest | undefined {
  if (!a || !b) return a ?? b;
  if (b.score > a.score || (b.score === a.score && a.finishTurn === undefined && b.finishTurn !== undefined)) return b;
  return a;
}

export function bestResultBattle(result: SearchResult): BattleBest | undefined {
  return bestReplay(result.validationBest, result.observedBest);
}

export function highestBattle(records: readonly (BasicBattleRecord | undefined)[]): BasicBattleRecord | undefined {
  let winner: BasicBattleRecord | undefined;
  for (const record of records) {
    if (!record || !Number.isFinite(record.best.score) || record.best.score <= 0) continue;
    if (!winner || record.best.score > winner.best.score ||
      (record.best.score === winner.best.score && record.candidate.cost < winner.candidate.cost)) winner = record;
  }
  return winner;
}

// Older checkpoints stored replay seeds on individual candidates. Recover the
// strongest surviving ordinary battle even if that candidate missed the final cut.
export function checkpointBestBattle(checkpoint: Pick<SessionCheckpoint, 'bestBattle' | 'pool' | 'pending' | 'finalists' | 'parallel'>): BasicBattleRecord | undefined {
  let winner = checkpoint.bestBattle;
  for (const child of checkpoint.parallel?.checkpoints ?? []) {
    winner = highestBattle([winner, checkpointBestBattle(child)]);
  }
  for (const rows of [checkpoint.finalists, checkpoint.pool, checkpoint.pending]) {
    for (const result of rows) {
      const best = bestReplay(bestResultBattle(result), result.developmentBest);
      if (best) winner = highestBattle([winner, { candidate: result.candidate, best }]);
    }
  }
  return winner;
}

/** Add the BASIC record to the display after finalist selection and independent validation. */
export function resultsWithBestBattle(results: SearchResult[], record?: BasicBattleRecord): SearchResult[] {
  const rows = results.map(result => result.developmentBest
    ? { ...result, observedBest: bestReplay(result.observedBest, result.developmentBest) }
    : result);
  if (!record) return rows;
  const index = rows.findIndex(row => row.candidate.id === record.candidate.id);
  if (index === -1) {
    rows.push({ candidate: record.candidate, observedBest: record.best, development: emptySamples(),
      validation: emptySamples(), validationTarget: 0 });
  } else {
    const row = rows[index];
    rows[index] = { ...row, candidate: record.candidate, observedBest: bestReplay(record.best, row.observedBest) };
  }
  return rows;
}
