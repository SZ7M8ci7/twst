import formation from '@/assets/examModels/contextual-v1.json';
import { yieldToHost } from '@/utils/yieldToHost';
import { buildTasksAsync, generateCandidatesAsync, type Catalog } from './candidateGenerator';
import { contextualCandidateStream } from './contextualBatch';
import { diverseFinalists } from './finalists';
import { MAX_FINALISTS, REFINED_VALIDATION_SAMPLES, VALIDATION_SAMPLES } from './sampling';
import type { SessionCheckpoint } from './scheduler';
import { BEST_SCORE_ATTEMPTS, expectedBestScore, rankedBest300, rankedResults } from './statistics';
import type { FormationWeights } from './learnedFormation';
import { emptySamples, type BattleEngine, type Candidate, type SearchInput, type SearchProgress, type SearchResult } from './types';
import { challengeVariants, withPolicy } from './variants';

const blockSize = 24;
const screeningTrials = 8;
const selectionTrials = 64;

function key(candidate: Candidate, distinctPolicies: boolean): string {
  return JSON.stringify([candidate.cards.map(c=>[c.name,c.support,c.totsu,c.level,...c.selectedMagic]).sort(),
    [...candidate.challengeIds].sort(),...(distinctPolicies?[candidate.policy]:[])]);
}

function mean(result: SearchResult): number {
  return result.development.scores.reduce((sum, score)=>sum+score,0)/result.development.scores.length;
}

/** Search only proposals from the contextual model and play them with the versioned hand policy. */
export class LearnedSearchSession {
  private readonly seen: Set<string>;
  private readonly challengeSets: string[][];
  private readonly checkpoints: SessionCheckpoint;
  private stopped = false;
  private refinementId?: string;

  constructor(readonly input: SearchInput, private readonly catalog: Catalog, private readonly engine: BattleEngine,
    nonce: string, checkpoint?: SessionCheckpoint, private readonly best300Weights?: FormationWeights,
    private readonly hybridBest300 = false,
    private readonly inspect?: (stage: 'proposed'|'screened'|'validated', candidate: Candidate, scores: readonly number[], fitness?: number) => void) {
    this.checkpoints = checkpoint ?? {
      searchMode: 'learned', nonce, cursor: 0, seen: [], pool: [], finalists: [], pending: [],
      round: 0, elapsed: 0, trialSerial: 0, evaluatedCount: 0, generatedCount: 0,
    };
    this.seen = new Set(this.checkpoints.seen);
    this.challengeSets = challengeVariants(input);
  }

  stop() { this.stopped = true; }
  refineValidation(id: string) { this.refinementId = id; }
  checkpoint(): SessionCheckpoint { return { ...this.checkpoints, seen: [...this.seen] }; }

  async run(duration: number, publish: (progress: SearchProgress) => void) {
    const state = this.checkpoints;
    const best300 = !!this.best300Weights;
    const screeningCount = best300 ? 32 : screeningTrials;
    const selectionCount = best300 ? 300 : selectionTrials;
    const started = performance.now(), deadline = started + duration;
    const stopped = () => this.stopped || performance.now() >= deadline;
    let lastPublication = -Infinity, lastYield = started;
    const update = (phase: SearchProgress['phase'], force = false) => {
      const now = performance.now();
      if (!force && now-lastPublication < 150) return;
      lastPublication = now;
      publish({phase, generated:state.generatedCount??0, evaluated:state.evaluatedCount??0,
        tasksDone:state.cursor, tasksTotal:0, elapsedMs:state.elapsed+now-started, results:state.finalists});
    };
    const yieldIfNeeded = async () => {
      if (performance.now()-lastYield < 8) return;
      await yieldToHost();
      lastYield = performance.now();
    };
    const rankFinalists = () => {
      const { target, attempts, desiredProbability, preset } = this.input;
      state.finalists = diverseFinalists(best300 ? rankedBest300(state.finalists)
        : rankedResults(state.finalists,target,attempts,desiredProbability,preset.kind),MAX_FINALISTS);
    };
    const sample = async (result: SearchResult, phase: 'development'|'validation', count: number) => {
      const stats = result[phase];
      if (stats.scores.length >= count || stopped()) return stats.scores.length >= count;
      await this.engine.prepare(this.input,result.candidate);
      while (stats.scores.length < count && !stopped()) {
        const seed = `${state.nonce}:learned:${phase}:${stats.scores.length}`;
        const trial = this.engine.trial(seed,result.candidate.policy);
        stats.scores.push(trial.score);
        stats.retired += Number(trial.retired);
        stats.turns += trial.finishTurn;
        if (this.hybridBest300) stats.fitnessSum = (stats.fitnessSum ?? 0) + (trial.fitness ?? trial.score);
        if (phase==='validation' && (!result.validationBest || result.validationBest.score < trial.score))
          result.validationBest = {seed,score:trial.score,finishTurn:trial.finishTurn};
        if (performance.now()-lastYield >= 8) await yieldIfNeeded();
      }
      return stats.scores.length >= count;
    };

    // Alternate the all-enabled / optional challenge configurations, and the
    // current-training / spend-allowed spaces, in blocks.
    const training = this.input.budget>0 || (this.input.additionalLevelCap??0)>0;
    const streamCount = this.challengeSets.length*(training?2:1);
    const streams = new Map<number, Generator<Candidate,void>>();
    const exhausted = new Set<number>();
    const alternative = async function* (input: SearchInput, catalog: Catalog) {
      const tasks = (await buildTasksAsync(input,catalog,stopped))?.filter(task => task.cost === 0) ?? [];
      for (const task of tasks.slice(0,48)) {
        if (stopped()) return;
        for (const candidate of await generateCandidatesAsync(input,task,catalog,stopped) ?? []) yield candidate;
      }
    };
    const alternate = this.hybridBest300 ? alternative(this.input,this.catalog) : null;
    const variants: Candidate[] = [];
    let alternateDone = false, proposals = 0;
    const streamFor = (lane: number) => {
      let stream = streams.get(lane);
      if (!stream) {
        const challengeIds = this.challengeSets[lane%this.challengeSets.length];
        stream = contextualCandidateStream(this.input,this.catalog,this.best300Weights ?? formation.weights,
          `${state.nonce}:batch:${state.round}:lane:${lane}`,{
            challengeIds,includeTraining:lane>=this.challengeSets.length,stopped,
          });
        streams.set(lane,stream);
      }
      return stream;
    };
    const validate = async (result: SearchResult, count: number) => {
      await sample(result,'validation',count);
      this.inspect?.('validated',result.candidate,result.validation.scores,result.validation.fitnessSum);
      if (!result.validation.scores.length) return;
      if (!state.finalists.includes(result)) state.finalists.push(result);
      rankFinalists();
      update('validate',lastPublication===-Infinity);
    };

    try {
      const refinement = state.finalists.find(result=>result.candidate.id===this.refinementId);
      if (this.refinementId !== undefined) {
        if (refinement) await validate(refinement,REFINED_VALIDATION_SAMPLES);
        return;
      }
      await yieldToHost();
      let nextLane = 0, batches = 0;
      while (!stopped() && (exhausted.size < streamCount || state.pending.length)) {
        const lane = nextLane++%streamCount;
        const block = state.pending;
        const pending = block.at(-1);
        if (pending && pending.development.scores.length<screeningCount) {
          if (!await sample(pending,'development',screeningCount)) break;
          this.inspect?.('screened',pending.candidate,pending.development.scores,pending.development.fitnessSum);
          state.evaluatedCount = (state.evaluatedCount??0)+1;
        }
        if (!exhausted.has(lane)) while (block.length < blockSize && !stopped()) {
          let candidate = variants.shift();
          if (!candidate) {
            const fromAlternative = alternate && !alternateDone && (++proposals%8===0);
            let proposal = fromAlternative ? await alternate.next() : streamFor(lane).next();
            if (fromAlternative && proposal.done) {
              alternateDone = true;
              proposal = streamFor(lane).next();
            }
            if (proposal.done) { exhausted.add(lane); break; }
            candidate = withPolicy(proposal.value,'learned-hand-v1');
            if (this.hybridBest300) variants.push(proposal.value);
          }
          const candidateKey = key(candidate,this.hybridBest300);
          if (this.seen.has(candidateKey)) { await yieldIfNeeded(); continue; }
          this.inspect?.('proposed',candidate,[]);
          this.seen.add(candidateKey);
          state.generatedCount = (state.generatedCount??0)+1;
          state.cursor++;
          const result: SearchResult = {candidate,
            development:emptySamples(),validation:emptySamples(),validationTarget:selectionCount};
          block.push(result);
          if (!await sample(result,'development',screeningCount)) break;
          this.inspect?.('screened',candidate,result.development.scores,result.development.fitnessSum);
          state.evaluatedCount = (state.evaluatedCount??0)+1;
          if (!state.finalists.length) await validate(result,selectionCount);
          update('generate');
        }
        if (stopped()) break;
        const completed = block.filter(result=>result.development.scores.length===screeningCount);
        const grade = (result: SearchResult) => best300 ? expectedBestScore(result.development,BEST_SCORE_ATTEMPTS) : mean(result);
        completed.sort((a,b)=>grade(b)-grade(a));
        // With zero observed points, protect a near miss rather than arbitrarily selecting the first 0.
        const nearMiss = this.hybridBest300 ? completed.filter(r=>grade(r)===0)
          .reduce<SearchResult|undefined>((best,r)=>!best || (r.development.fitnessSum??0)>(best.development.fitnessSum??0)?r:best,undefined) : undefined;
        const alternatePolicy = this.hybridBest300 ? completed.find(r=>r.candidate.policy!==completed[0]?.candidate.policy) : undefined;
        // Keep a low-cost representative when an upgrade was allowed.
        const bestUntrained = completed.find(result=>result.candidate.cost===0);
        for (const result of new Set([...completed.slice(0,2),...(bestUntrained?[bestUntrained]:[]),
          ...(nearMiss?[nearMiss]:[]),...(alternatePolicy?[alternatePolicy]:[])]))
          await validate(result,selectionCount);
        if (stopped()) break;
        state.pending = [];
        if (++batches%8===0) for (const result of state.finalists.slice(0,2)) {
          await validate(result,Math.min(VALIDATION_SAMPLES,result.validation.scores.length+selectionCount));
        }
      }
      for (const result of state.finalists) await validate(result,VALIDATION_SAMPLES);
    } finally {
      for (const stream of streams.values()) stream.return();
      await alternate?.return(undefined);
      state.round++;
      update(this.stopped?'stopped':'done',true);
      state.elapsed += performance.now()-started;
    }
  }
}
