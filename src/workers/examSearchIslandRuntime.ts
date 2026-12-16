import cards from '@/assets/chara.json';
import { createResourceBattleHost } from '@/workers/resourceBattleHost';
import { SearchSession, type SessionCheckpoint } from '@/domain/examSearch/scheduler';
import { formationWeights } from '@/domain/examSearch/formationWeights';
import { LearnedSearchSession } from '@/domain/examSearch/learnedSearchSession';
import { V3SearchSession } from '@/domain/examSearch/v3SearchSession';
import { V7SearchSession } from '@/domain/examSearch/v7SearchSession';
import { validateInput } from '@/domain/examSearch/variants';
import { isVersionedSearch, type SearchInput, type Candidate, type ExamSearchMode } from '@/domain/examSearch/types';
import { displayProgress } from '@/domain/examSearch/statistics';
import { searchExperiment } from '@/domain/examSearch/searchExperiment';
import { rankForDisplay } from '@/domain/examSearch/statistics';
import { checkLeader } from '@/domain/examSearch/pairedDecision';
import { resultsWithBestBattle } from '@/domain/examSearch/bestBattle';
import { runSessionWithinBudget } from './examSearchRun';
import type { BenchmarkWork } from '@/domain/examSearch/benchmarkWork';

const catalog = Object.fromEntries(cards.map(c => [c.name, c]));
// Invalidate persisted statistics whenever source combat data changes.
const catalogVersion = JSON.stringify(cards).split('').reduce((hash, c) => Math.imul(hash ^ c.charCodeAt(0), 16777619), 2166136261).toString(16);

export type IslandRequest = ({ pairedPrefix?: string } & ({ method: 'start'; id: number; island: number; islandCount: number; input: SearchInput; searchMode?: ExamSearchMode; durationMs: number; work?: BenchmarkWork; continuous?: boolean; deadline?: number; nonce: string; serialize?: boolean }
  | { method: 'resume' | 'evaluate'; id: number; island: number; durationMs: number; continuous?: boolean; deadline?: number; input?: SearchInput; checkpoint?: SessionCheckpoint; catalogVersion?: string; candidateId?: string; nonce?: string; serialize?: boolean }
  | { method: 'stop'; id: number }
  | { method: 'share'; id: number; candidate: Candidate; confirm?:boolean }
  | { method: 'preview'; id: number; island: number; input: SearchInput; candidate: Candidate; best?: {seed:string;score:number} }));

export type IslandMessage = { id: number; island: number; progress?: ReturnType<typeof displayProgress>; checkpoint?: SessionCheckpoint; catalogVersion?: string; preview?: unknown; error?: string; diagnostic?: { stack?: string } };

export function createIslandRuntime(emit: (message: IslandMessage) => void) {
  let session: SearchSession | LearnedSearchSession | V3SearchSession | V7SearchSession | null = null;
  let searchMode: ExamSearchMode | undefined;
  let active = false;
  let stopRequested = false;
  let engine: ReturnType<typeof createResourceBattleHost> | undefined;

  async function handle(data: IslandRequest, initiallyStopped = false) {
    if (data.method === 'stop') { stopRequested = true; session?.stop(); return; }
    if (data.method === 'share') {
      if (active && !stopRequested && session instanceof V7SearchSession) session.share(data.candidate,data.confirm);
      return;
    }
    if (active) return;
    active = true;
    stopRequested = initiallyStopped;
    try {
      const quick = data.method==='start' ? data.searchMode==='v7' : data.method!=='preview' && data.checkpoint?.searchMode==='v7';
      engine ??= createResourceBattleHost(quick);
      if (data.method === 'preview') {
        await engine.prepare(data.input, data.candidate);
        const result = engine.trial(data.best?.seed ?? `preview:${Date.now()}`, data.candidate.policy, true);
        if (data.best && result.score !== data.best.score) throw new Error('Saved best trial no longer reproduces; start a new search.');
        emit({ id: data.id, island: data.island, preview: result });
        return;
      }
      if (data.method === 'start') {
        const issue = validateInput(data.input, catalog);
        if (issue) throw new Error(issue);
        searchMode = data.searchMode;
        session = searchMode==='v7' ? new V7SearchSession(data.input,catalog,engine,data.nonce,undefined,data.island) : isVersionedSearch(searchMode)
          ? new V3SearchSession(data.input,catalog,engine,data.nonce,undefined,undefined,searchMode) : searchMode === 'learned'
          ? new LearnedSearchSession(data.input,catalog,engine,data.nonce)
          : new SearchSession(data.input, catalog, engine, data.nonce, undefined,
            { islandIndex: data.island, islandCount: data.islandCount }, searchMode ? null : formationWeights,undefined,searchExperiment(searchMode));
      }
      if ((data.method === 'resume' || data.method === 'evaluate') && !session && data.input && data.checkpoint) {
        if (data.catalogVersion !== catalogVersion) throw new Error('Saved card data changed; start a new search.');
        const issue = validateInput(data.input, catalog);
        if (issue) throw new Error(issue);
        searchMode = data.checkpoint.searchMode;
        const nonce = data.nonce ?? data.checkpoint.nonce;
        session = searchMode==='v7' ? new V7SearchSession(data.input,catalog,engine,nonce,data.checkpoint,data.island) : isVersionedSearch(searchMode)
          ? new V3SearchSession(data.input,catalog,engine,nonce,data.checkpoint,undefined,searchMode) : searchMode === 'learned'
          ? new LearnedSearchSession(data.input,catalog,engine,nonce,data.checkpoint)
          : new SearchSession(data.input,catalog,engine,nonce,data.checkpoint,undefined,searchMode ? null : formationWeights,undefined,searchExperiment(searchMode));
      }
      if (!session) throw new Error('session');
      const current = session;
      if (data.method === 'start' && data.work) {
        if (!(current instanceof SearchSession)) throw new Error('Fixed benchmark work requires the standard search.');
        if (!stopRequested) await current.run(data.work, () => {});
        emit({ id: data.id, island: data.island, checkpoint: {...session.checkpoint(),searchMode}, catalogVersion });
        return;
      }
      if (data.method === 'evaluate') session.refineValidation(data.candidateId ?? '');
      const deadline = data.deadline ?? Date.now() + Math.max(0, Math.min(180000, data.durationMs));
      const runner = { run: (duration: number, publish: Parameters<SearchSession['run']>[1]) =>
        !(current instanceof SearchSession) ? current.run(duration,publish) :
          current.run(duration, publish, data.method !== 'evaluate' && data.continuous === true) };
      const reserve=data.pairedPrefix?Math.min(24000,Math.max(0,(deadline-Date.now())*.18)):0;
      await runSessionWithinBudget(runner, deadline-reserve, progress => emit({ id: data.id, island: data.island,
        progress: current instanceof V7SearchSession ? current.compact(progress) :
          displayProgress(progress, session!.input.target, session!.input.attempts, session!.input.desiredProbability,session!.input.displayGoal) }), {
        allowRepeat: data.method === 'start' || data.method === 'resume',
        shouldStop: () => stopRequested,
      });
      const checkpoint = {...session.checkpoint(),searchMode};
      delete checkpoint.pairedSample;
      if(data.pairedPrefix&&!stopRequested){
        const input=current.input;
        const rows=input.preset.kind==='BASIC'
          ?resultsWithBestBattle(checkpoint.finalists,checkpoint.bestBattle):checkpoint.finalists;
        const leader=rankForDisplay(rows,input)[0];
        if(leader){
          checkpoint.pairedSample=await checkLeader(input,leader,engine,data.pairedPrefix,
            ()=>stopRequested||Date.now()>=deadline);
          if(checkpoint.pairedSample&&!checkpoint.finalists.some(r=>r.candidate.id===leader.candidate.id)){
            checkpoint.finalists=[...checkpoint.finalists,leader];
          }
        }
      }
      emit({ id: data.id, island: data.island, checkpoint, catalogVersion });
    } catch (error) {
      emit({ id: data.id, island: data.island, error: error instanceof Error ? error.message : String(error), diagnostic: { stack: error instanceof Error ? error.stack : undefined } });
    } finally { active = false; }
  }

  return {
    handle,
    stop() { stopRequested = true; session?.stop(); },
  };
}
