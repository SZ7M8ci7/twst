import { buildTasksAsync, generateCandidatesAsync, generateNeighbors, crossCandidates, type Catalog, type GenerationTask } from '@/domain/examSearch/candidateGenerator';
import { basicFinishTurn, emptySamples, MAX_ISLANDS, type BasicBattleRecord, type BattleEngine, type BattleTrial, type Candidate, type MagicSlot, type PolicyKind, type Samples, type SearchInput, type SearchProgress, type SearchResult, type TaskPartition } from '@/domain/examSearch/types';
import { checkpointBestBattle } from '@/domain/examSearch/bestBattle';
import { metrics } from '@/domain/examSearch/statistics';
import * as statistics from '@/domain/examSearch/statistics';
import { lowerCostCandidates, trainedUpgradeCandidates, jointSpellCandidates, alternatePolicyCandidates, discoveryParent, finishTurnCandidates, candidateSatisfiesConstraints, withPolicy, withPlan, canSharePlan } from '@/domain/examSearch/variants';
import { importanceUpperQuantile } from '@/domain/examSearch/importance';
import { diverseFinalists } from '@/domain/examSearch/finalists';
import { earlyResults } from '@/domain/examSearch/earlyResults';
import { adaptiveContenders, type SearchExperiment } from '@/domain/examSearch/adaptiveSearch';
import type { BenchmarkWork } from './benchmarkWork';

import { yieldToHost as yieldEventLoop } from '@/utils/yieldToHost';
import { learnedCandidates, type FormationWeights } from '@/domain/examSearch/learnedFormation';
import { DISCOVERY_SAMPLES, VALIDATION_SAMPLES, MAX_FINALISTS, REFINED_VALIDATION_SAMPLES as CONTINUOUS_VALIDATION_SAMPLES } from '@/domain/examSearch/sampling';
const WIDE_DISCOVERY_SAMPLES = 8;
const WIDE_SCOUT_SAMPLES = 8;
const EARLY_FINISH_PROBES = 8;
const MAX_RECENT_CANDIDATES = 4096;
export interface SessionCheckpoint {
  /** Independent extra samples of contenders sent to this worker. */
  crossCheck9?: SearchResult[];
  pairedSample?: import('./pairedDecision').PairedSample;
  pairedDecision?: import('./pairedDecision').PairedDecision;
  /** Local V6 policy update and the next rule-based proposal to consider. */
  adaptiveActor?: {offset:number[]; tasks:number; updates:number; round:number};
  cursor: number; seen: string[]; pool: SearchResult[]; finalists: SearchResult[]; pending: SearchResult[];
  bestBattle?: BasicBattleRecord;
  round: number; elapsed: number; trialSerial: number; nonce: string;
  evaluatedCount?: number; tasksTotal?: number;
  mutationRound?: number;
  generatedCount?: number;
  searchMode?: import('./types').ExamSearchMode;
  experimentVersion?: string;
  partition?: TaskPartition;
  parallel?: { baseNonce: string; checkpoints: SessionCheckpoint[]; owners: Record<string, number> };
}
export function validateTaskPartition(partition: TaskPartition = { islandIndex: 0, islandCount: 1 }): TaskPartition {
  if (!Number.isInteger(partition.islandCount) || partition.islandCount < 1 || partition.islandCount > MAX_ISLANDS
    || !Number.isInteger(partition.islandIndex) || partition.islandIndex < 0 || partition.islandIndex >= partition.islandCount)
    throw new Error('Invalid task partition.');
  return { islandIndex: partition.islandIndex, islandCount: partition.islandCount };
}
export function usesWideInitialScreen(input: Pick<SearchInput, 'preset'>, partition: TaskPartition): boolean {
  if (input.preset.kind !== 'ATTACK' || partition.islandCount <= 1) return false;
  return partition.islandCount === 2
    ? partition.islandIndex === 1
    : partition.islandIndex % 3 === 2;
}
export function partitionGenerationTasks(tasks: readonly GenerationTask[], partition?: TaskPartition): GenerationTask[] {
  const selected = validateTaskPartition(partition);
  if (selected.islandCount === 1) return [...tasks];
  const ordinals = new Map<number, number>();
  return tasks.filter(task => {
    // Saved teams are explicit user starting points and receive trials on every
    // island; only the generated catalogue paths are partitioned.
    if (task.seedTeam) return true;
    const ordinal = ordinals.get(task.cost) ?? 0;
    ordinals.set(task.cost, ordinal + 1);
    return ordinal % selected.islandCount === selected.islandIndex;
  });
}
export function interleaveWideCostTasks(tasks: readonly GenerationTask[]): GenerationTask[] {
  const output = [...tasks];
  const groups = new Map<number, { positions: number[]; candidates: GenerationTask[] }>();
  tasks.forEach((task, index) => {
    if (task.seedTeam) return;
    const group = groups.get(task.cost) ?? { positions: [], candidates: [] };
    group.positions.push(index); group.candidates.push(task); groups.set(task.cost, group);
  });
  for (const { positions, candidates } of groups.values()) {
    const buckets = Array.from({length:4}, (_, bucket) =>
      candidates.slice(Math.floor(candidates.length*bucket/4), Math.floor(candidates.length*(bucket+1)/4)));
    const reordered: GenerationTask[] = [];
    for (let offset=0; offset<candidates.length; offset++)
      for (const bucket of buckets) if (bucket[offset]) reordered.push(bucket[offset]);
    positions.forEach((position, index) => { output[position] = reordered[index]; });
  }
  return output;
}
export function prepareGenerationTasks(input: Pick<SearchInput, 'preset'>, tasks: readonly GenerationTask[], partition: TaskPartition): GenerationTask[] {
  const partitioned=partitionGenerationTasks(tasks,partition);
  return usesWideInitialScreen(input,partition)?interleaveWideCostTasks(partitioned):partitioned;
}
export class SearchSession {
  private tasks: GenerationTask[] = [];
  private tasksReady = false;
  private knownTasksTotal = 0;
  private cursor = 0;
  private seen = new Set<string>();
  private generatedCount = 0;
  private continuous = false;
  private pool: SearchResult[] = [];
  private finalists: SearchResult[] = [];
  private pending: SearchResult[] = [];
  private bestBattle?: BasicBattleRecord;
  private stopped = false;
  private round = 0;
  private elapsed = 0;
  private trialSerial = 0;
  private evaluatedCount = 0;
  private mutationRound = 0;
  private partition: TaskPartition;
  private readonly exploreNaturalFinishes: boolean;
  constructor(readonly input: SearchInput, private catalog: Catalog, private engine: BattleEngine, private nonce: string, checkpoint?: SessionCheckpoint, partition?: TaskPartition,
    private readonly learnedWeights:FormationWeights|null=null, private readonly proposeFormations=learnedCandidates,
    private readonly experiment?: SearchExperiment) {
    this.partition = validateTaskPartition(checkpoint?.partition ?? partition);
    // Keep one island in each group of three on full-strength ordinary
    // screening. The other islands compare natural 3T kills during discovery.
    this.exploreNaturalFinishes = input.preset.kind === 'BASIC' && this.partition.islandIndex % 3 !== 1;
    if (checkpoint) {
      if (checkpoint.experimentVersion !== this.experiment?.version)
        throw new Error('Search model changed. Please start a new search.');
      this.cursor = checkpoint.cursor; this.seen = new Set(checkpoint.seen);
      this.generatedCount = checkpoint.generatedCount ?? checkpoint.seen.length;
      const valid = (result: SearchResult) => candidateSatisfiesConstraints(this.input,result.candidate,this.catalog);
      this.pool = checkpoint.pool.filter(valid);
      this.finalists = checkpoint.finalists.filter(valid);
      this.pending = checkpoint.pending.filter(valid); this.round = checkpoint.round;
      if (input.preset.kind === 'BASIC') {
        const saved = checkpoint.bestBattle;
        this.bestBattle = checkpointBestBattle({
          pool: this.pool, finalists: this.finalists, pending: this.pending,
          bestBattle: saved && candidateSatisfiesConstraints(input, saved.candidate, this.catalog) ? saved : undefined,
        });
      }
      this.elapsed = checkpoint.elapsed; this.trialSerial = checkpoint.trialSerial; this.nonce = checkpoint.nonce;
      this.evaluatedCount = checkpoint.evaluatedCount ?? checkpoint.pool.length;
      this.mutationRound = checkpoint.mutationRound ?? 0;
      this.knownTasksTotal = checkpoint.tasksTotal ?? 0;
    }
  }
  checkpoint(): SessionCheckpoint {
    return { cursor: this.cursor, seen: [...this.seen], pool: this.pool, finalists: this.finalists, pending: this.pending,
      ...(this.experiment?.version ? {experimentVersion:this.experiment.version} : {}),
      ...(this.bestBattle ? { bestBattle: this.bestBattle } : {}),
      round: this.round, elapsed: this.elapsed, trialSerial: this.trialSerial, nonce: this.nonce, evaluatedCount: this.evaluatedCount, tasksTotal: this.knownTasksTotal, mutationRound: this.mutationRound,
      partition: this.partition, generatedCount: this.generatedCount };
  }
  private remember(id: string) {
    if (!this.seen.has(id)) { this.seen.add(id); this.generatedCount++; }
    if (this.continuous && this.seen.size > MAX_RECENT_CANDIDATES * 2) this.trimHistory();
  }
  private trimPool() {
    if (this.pool.length <= 240) return;
    const rare=this.closeLosses(4);
    const ceilings=this.diverseParents(3);
    const early: SearchResult[] = [];
    if (this.exploreNaturalFinishes) {
      for (const cost of new Set(this.pool.map(r => r.candidate.cost))) {
        const band = this.pool.filter(r => r.candidate.cost === cost);
        const actual = this.earlyFinishChampion(band);
        if (actual) early.push(actual);
        const late = this.lateFinishScoutChampion(band);
        if (late) early.push(late);
        for (const leader of this.earlyProbeLeaders(band)) {
          early.push(leader);
          const source = this.compatibleProbeSource(band,leader.candidate);
          if (source) early.push(source);
        }
      }
    }
    const sorted = this.pool.sort(this.qualityComparator());
    const kept = new Map<number, number>(), compositions = new Map<string,number>();
    this.pool = sorted.filter(r => {
      const c=r.candidate.cost,n=kept.get(c)??0,key=JSON.stringify([c,r.candidate.cards.map(card=>card.name)]), count=compositions.get(key)??0;
      if(n>=24||count>=2) return false;
      kept.set(c,n+1); compositions.set(key,count+1); return true;
    });
    this.pool=[...new Set([...this.pool,...rare,...ceilings,...early])];
  }
  private trimHistory() {
    // Keep all live candidates protected; forget only old discarded proposals.
    const live = new Set([...this.pool, ...this.finalists, ...this.pending].map(r => r.candidate.id));
    for (const id of this.seen) {
      if (this.seen.size <= MAX_RECENT_CANDIDATES) break;
      if (!live.has(id)) this.seen.delete(id);
    }
  }
  private continueValidation(previous: SearchResult[]) {
    const existing = new Map(previous.map(result => [result.candidate.id, result]));
    this.finalists = this.finalists.map(result => {
      const prior = existing.get(result.candidate.id);
      if (!prior) return result;
      // Append independent trials to the same cards and plan. Keep the best
      // replay and cap sample storage even when the search runs for many hours.
      return { ...prior, validationTarget: Math.max(prior.validationTarget,
        Math.min(CONTINUOUS_VALIDATION_SAMPLES, prior.validation.scores.length + VALIDATION_SAMPLES)) };
    });
  }
  stop() { this.stopped = true; }
  refineValidation(candidateId: string) {
    const result=this.finalists.find(r=>r.candidate.id===candidateId);
    if(!result)throw new Error('Candidate is no longer available.');
    // A fresh fixed-size holdout confirms a candidate already chosen by the
    // user. Do not tune its cards or plan using these additional trials.
    result.validation=emptySamples();result.validationBest=undefined;
    result.validationTarget=result.validationTarget<32768?32768:131072;
    this.round++;
  }
  private quality(result: SearchResult) {
    return statistics.searchDevelopmentQuality(result.development, this.input);
  }
  private recordBattle(candidate: Candidate, seed: string, trial: BattleTrial, policy: PolicyKind = candidate.policy) {
    if (this.input.preset.kind !== 'BASIC' || trial.retired || !Number.isFinite(trial.score) || trial.score <= 0) return;
    const previous = this.bestBattle;
    if (previous && (trial.score < previous.best.score
      || (trial.score === previous.best.score && candidate.cost >= previous.candidate.cost))) return;
    this.bestBattle = {
      candidate: policy === candidate.policy ? candidate : withPolicy(candidate,policy),
      best: { seed, score: trial.score, ...(trial.enemyDefeated ? { finishTurn: trial.finishTurn } : {}) },
    };
  }
  private recordDevelopment(result: SearchResult, seed: string, trial: BattleTrial) {
    this.recordBattle(result.candidate,seed,trial);
    if (trial.score > 0 && !(result.developmentBest?.score ?? 0))
      this.experiment?.trace?.('firstScore',result,seed);
    if (!result.developmentBest || trial.score > result.developmentBest.score)
      result.developmentBest = { seed, score: trial.score,
        ...(this.input.preset.kind === 'BASIC' && trial.enemyDefeated ? { finishTurn: trial.finishTurn } : {}) };
    if (this.exploreNaturalFinishes && trial.enemyDefeated && trial.finishTurn === 3)
      result.earlyFinishPeak = Math.max(result.earlyFinishPeak ?? 0, trial.score);
    result.development.scores.push(trial.score);
    result.development.fitnessSum = (result.development.fitnessSum ?? 0) + (trial.fitness ?? trial.score);
    result.development.retired += Number(trial.retired);
    result.development.turns += trial.finishTurn;
  }
  private qualityComparator() {
    // Scores can grow between selection stages. Cache only for this sort so
    // repeated comparisons reuse a rank without carrying stale sample data.
    const cache = new Map<SearchResult, number>();
    const qualityOf = (result: SearchResult) => {
      const cached = cache.get(result);
      if (cached !== undefined) return cached;
      const value = this.quality(result);
      cache.set(result, value);
      return value;
    };
    return (a: SearchResult, b: SearchResult) => qualityOf(b) - qualityOf(a);
  }
  private tailLikelihood(result:SearchResult) {
    return result.importance?.n?result.importance.successWeight/result.importance.n:0;
  }
  private upperScore(result:SearchResult) {
    return result.importance?.upperScore??0;
  }
  private autoScoreMetrics(samples: Samples) {
    return statistics.autoScoreMetrics(samples,this.input.attempts,this.input.desiredProbability);
  }
  private importanceProbability() {
    return -Math.expm1(Math.log1p(-this.input.desiredProbability) / this.input.attempts);
  }
  private weightedChampion(results:SearchResult[],target:number) {
    if(this.input.target===0)return results.filter(r=>this.upperScore(r)>0)
      .sort((a,b)=>this.upperScore(b)-this.upperScore(a))[0];
    const weighted=results.filter(r=>this.tailLikelihood(r)>0)
      .sort((a,b)=>this.tailLikelihood(b)-this.tailLikelihood(a)||this.upperScore(b)-this.upperScore(a))[0];
    if(weighted)return weighted;
    if(results.some(r=>r.development.scores.some(score=>score>=target)))return undefined;
    return results.filter(r=>this.upperScore(r)>0)
      .sort((a,b)=>this.upperScore(b)-this.upperScore(a))[0];
  }
  private async importanceScreen(result:SearchResult,deadline:number,total:number) {
    if(!this.engine.importanceTrial||this.input.preset.kind==='DEFENCE'||this.input.favorableEffects)return;
    if(!result.importance)result.importance={n:0,successWeight:0,observations:[],upperScore:0};
    else if(!result.importance.observations&&result.importance.n>0)
      result.importance={n:0,successWeight:0,observations:[],upperScore:0};
    else { result.importance.observations??=[];result.importance.upperScore??=0; }
    const importance=result.importance;
    while(importance.n<total&&!this.stopped&&performance.now()<deadline) {
      const trial=this.engine.importanceTrial(`${this.nonce}:importance-development:${this.trialSerial++}`,result.candidate.policy);
      importance.n++;
      importance.observations!.push({score:trial.score,weight:trial.weight});
      if(this.input.target>0&&trial.score>=this.input.target)importance.successWeight+=trial.weight;
      if(importance.n%8===0)await yieldEventLoop();
    }
    importance.upperScore=importanceUpperQuantile(importance.observations!,this.importanceProbability());
  }
  private async scout(result:SearchResult,deadline:number,maximumTrials=32) {
    if(!this.engine.scout||this.input.preset.kind==='DEFENCE'||this.input.favorableEffects)return;
    result.criticalScout??={attempted:0,score:0};
    const targets=this.engine.scoutTargets?.()??result.candidate.cards.map((_,i)=>i);
    const maximum=targets.length?maximumTrials:0;
    while(result.criticalScout.attempted<maximum&&!this.stopped&&performance.now()<deadline) {
      const attempt=result.criticalScout.attempted++;
      const early = this.exploreNaturalFinishes && attempt >= DISCOVERY_SAMPLES - EARLY_FINISH_PROBES ? result.earlyFinishProbe : undefined;
      const draw = early ? attempt - (DISCOVERY_SAMPLES - EARLY_FINISH_PROBES) : attempt;
      const idealHand=draw<8;
      const targetOffset=draw%targets.length;
      const index=targets[targetOffset];
      const cycle=Math.floor(draw/targets.length);
      const selected=result.candidate.cards[index];
      const magic:MagicSlot|undefined=this.input.preset.kind==='BASIC'&&cycle%2===1&&selected?.selectedMagic.includes(2)?2:undefined;
      const seed=`${this.nonce}:critical-scout:${this.trialSerial++}`;
      const trial=this.engine.scout(early ? this.earlyProbeSeed(draw) : seed,early ? 'effects' : result.candidate.policy,index,idealHand,magic);
      if (early) {
        if (trial.enemyDefeated && trial.finishTurn === 3 && trial.forcedHits > 0 && trial.plan?.length === 3
          && trial.score > (early.scout?.score ?? 0)) early.scout = { score: trial.score, plan: trial.plan };
      } else if (trial.forcedHits > 0) {
        const scout = result.criticalScout;
        if (this.exploreNaturalFinishes && trial.enemyDefeated && (trial.finishTurn === 4 || trial.finishTurn === 5))
          scout.lateFinishPeak = Math.max(scout.lateFinishPeak ?? 0, trial.score);
        if (trial.score > scout.score) {
          scout.score=trial.score; scout.cardIndex=index; scout.idealHand=idealHand;
          scout.seed=seed; scout.plan=trial.plan; scout.magic=magic;
        }
      }
      // Match ordinary screening's cooperative batch size. Yielding after
      // every hypothetical battle spends most of a short screen on timers.
      if(result.criticalScout.attempted%8===0)await yieldEventLoop();
    }
  }
  private earlyProbeSeed(draw: number) {
    return `${this.nonce}:natural-finish-development:${draw}${this.round ? ':' + this.round : ''}`;
  }
  private diverseParents(limit: number) {
    const sorted = [...this.pool].sort(this.qualityComparator());
    const peak=(result:SearchResult)=>result.development.scores.reduce((a,b)=>Math.max(a,b),0);
    const ceilings=[...sorted].sort((a,b)=>peak(b)-peak(a));
    const bands=[...new Set(sorted.map(r=>r.candidate.cost))].sort((a,b)=>a-b).map(cost=>{
      const best=ceilings.find(r=>r.candidate.cost===cost),quality=sorted.find(r=>r.candidate.cost===cost);
      const scout=sorted.filter(r=>r.candidate.cost===cost&&(r.criticalScout?.score??0)>0)
        .sort((a,b)=>b.criticalScout!.score-a.criticalScout!.score)[0];
      const weighted=this.weightedChampion(sorted.filter(r=>r.candidate.cost===cost),this.input.target);
      const champions=[...new Set([best,weighted,scout,quality].filter((r):r is SearchResult=>!!r))];
      const seen=new Set(champions.map(r=>JSON.stringify(r.candidate.cards.map(c=>c.name))));
      return [...champions,...sorted.filter(r=>r.candidate.cost===cost).filter(r=>{
        const key=JSON.stringify(r.candidate.cards.map(c=>c.name));
        if(seen.has(key))return false;seen.add(key);return true;
      })].slice(0,limit);
    });
    // Refinement has a small time budget. Grouping all four cost-0 parents
    // first can consume it before any cost-3 breakthrough gets a mutation.
    return Array.from({length:limit},(_,index)=>bands.flatMap(band=>band[index]?[band[index]]:[])).flat();
  }
  private closeLosses(limit:number) {
    const counts=new Map<number,number>(),seen=new Set<string>();
    const fitness=(result:SearchResult)=>(result.development.fitnessSum??0)/Math.max(1,result.development.scores.length);
    return this.pool.filter(r=>r.development.scores.length>0&&r.development.scores.every(score=>score===0)&&fitness(r)>=10000)
      .sort((a,b)=>fitness(b)-fitness(a)).filter(r=>{
        const cost=r.candidate.cost,key=JSON.stringify([cost,r.candidate.cards.map(c=>c.name)]);
        if(seen.has(key)||(counts.get(cost)??0)>=limit)return false;
        seen.add(key);counts.set(cost,(counts.get(cost)??0)+1);return true;
      });
  }
  private earlyProbeLeaders(band: SearchResult[]) {
    const scout = band.filter(r => r.earlyFinishProbe?.scout)
      .sort((a,b) => b.earlyFinishProbe!.scout!.score - a.earlyFinishProbe!.scout!.score)[0];
    const actual = band.filter(r => (r.earlyFinishProbe?.peak ?? 0) > 0)
      .sort((a,b) => b.earlyFinishProbe!.peak - a.earlyFinishProbe!.peak)[0];
    return [...new Set([scout,actual])].filter((r): r is SearchResult => !!r);
  }
  private compatibleProbeSource(band: SearchResult[], target: Candidate) {
    return band.filter(r => r.earlyFinishProbe?.plan && canSharePlan(r.candidate,target,r.earlyFinishProbe.plan))
      .sort((a,b) => b.earlyFinishProbe!.peak - a.earlyFinishProbe!.peak)[0];
  }
  private earlyProbeCandidates(band: SearchResult[]) {
    const proposals = new Map<string,Candidate>();
    for (const leader of this.earlyProbeLeaders(band)) {
      const candidate = withPolicy(leader.candidate,'effects');
      proposals.set(candidate.id,candidate);
      const source = this.compatibleProbeSource(band,candidate);
      for (const plan of [leader.earlyFinishProbe!.scout?.plan,source?.earlyFinishProbe?.plan]) {
        if (!plan) continue;
        const planned = withPlan(candidate,plan,'flexible');
        proposals.set(planned.id,planned);
      }
    }
    return [...proposals.values()].filter(candidate => !this.seen.has(candidate.id));
  }
  private *loadoutCandidates(slots: number): Generator<Candidate> {
    const parents = this.diverseParents(2).map(result => result.candidate);
    if (this.experiment?.hand) for (const parent of parents) {
      const candidate = withPolicy(parent,'learned-hand-v2');
      if (slots > 0 && !this.seen.has(candidate.id) && candidateSatisfiesConstraints(this.input,candidate,this.catalog)) {
        slots--;
        yield candidate;
      }
    }
    if (this.input.preset.kind === 'BASIC') {
      const costs = this.exploreNaturalFinishes ? [...new Set(parents.map(parent => parent.cost))] : [];
      const early = new Map(costs.map(cost => [cost,this.earlyProbeCandidates(this.pool.filter(r => r.candidate.cost === cost))]));
      const competing = costs.filter(cost => early.get(cost)!.length > 0);
      const groups = this.finalistCostOrder(competing,slots).map(cost => early.get(cost)!);
      // Several item budgets can exhaust the candidate or time allowance on
      // turn groups alone. Give each eligible band a natural challenger first.
      if (costs.length > 1) for (const group of groups) {
        if (!slots) break;
        slots--;
        yield group.shift()!;
      }
      for (const parent of parents) {
        const remaining = finishTurnCandidates(this.input,parent).filter(candidate => !this.seen.has(candidate.id));
        if (remaining.length > slots) continue;
        slots -= remaining.length;
        yield* remaining;
      }
      for (let i=0; slots>0 && groups.some(group => i < group.length); i++) for (const group of groups) {
        if (!slots) break;
        const candidate = group[i];
        if (!candidate || this.seen.has(candidate.id)) continue;
        slots--;
        yield candidate;
      }
    }
    // Alternate spell and policy trials retain their round-robin order across cost bands.
    const options = parents.map(parent => [...alternatePolicyCandidates(this.input, parent),
      ...jointSpellCandidates(this.input, parent, this.catalog)].filter(candidate =>
      candidateSatisfiesConstraints(this.input, candidate, this.catalog) && !this.seen.has(candidate.id)));
    const rounds = Math.min(249, Math.max(0, ...options.map(group => group.length)));
    for (let i = 0; i < rounds; i++) {
      for (const group of options) if (group[i]) yield group[i];
    }
  }
  private contenders() {
    const normal=this.diverseParents(4),losses=this.closeLosses(2);
    const costs=[...new Set(this.pool.map(r=>r.candidate.cost))].sort((a,b)=>a-b);
    return costs.flatMap(cost=>{
      const promising=normal.filter(r=>r.candidate.cost===cost),rare=losses.filter(r=>r.candidate.cost===cost);
      const chosen=[...new Set([...promising.slice(0,3),...rare,...promising])];
      return chosen.slice(0,4);
    });
  }
  private earlyFinishChampion(band: SearchResult[]) {
    return band.filter(r => (r.earlyFinishPeak ?? 0) > 0)
      .sort((a,b) => b.earlyFinishPeak! - a.earlyFinishPeak!)[0];
  }
  // A single 3T team can lead both the ordinary early finishes and the critical
  // scouts. Keep a 4T/5T challenger if its scout beat every ordinary development
  // score in this item band. The scout only determines which team gets more trials.
  private lateFinishScoutChampion(band: SearchResult[]) {
    let champion: SearchResult | undefined, scoutPeak = 0, measuredPeak = 0;
    for (const result of band) {
      const late = result.criticalScout?.lateFinishPeak ?? 0;
      if (late > scoutPeak) { scoutPeak = late; champion = result; }
      measuredPeak = Math.max(measuredPeak, result.developmentBest?.score ??
        result.development.scores.reduce((best,score) => Math.max(best,score),0));
    }
    return scoutPeak > measuredPeak ? champion : undefined;
  }
  private includeLateFinishScout(band: SearchResult[], selected: SearchResult[], protectedCount: number, slots: number) {
    if (!this.exploreNaturalFinishes || protectedCount >= slots) return;
    const challenger = this.lateFinishScoutChampion(band);
    if (challenger && !selected.includes(challenger))
      selected[Math.min(selected.length,slots - 1)] = challenger;
  }
  private finalistCostOrder(costs: number[], available: number) {
    if (costs.length <= available || available <= 0) return costs;
    // Retained winners can leave fewer challenger slots than cost bands.
    // Rotate those scarce slots across rounds and islands so higher costs
    // are not always discarded by the final width limit.
    const offset = (this.round + this.partition.islandIndex) % costs.length;
    return [...costs.slice(offset), ...costs.slice(0, offset)];
  }
  private selectFinalists() {
    if(this.input.target===0){this.selectAutoFinalists();return;}
    const sorted = [...this.pool].sort(this.qualityComparator());
    const costs = [...new Set(sorted.map(r => r.candidate.cost))].sort((a, b) => a - b);
    // Continue searching without discarding the strongest already evaluated
    // option in each item band. Keep its fixed holdout unchanged; it is never
    // used to learn a new plan or appended to a different candidate's samples.
    const retained=costs.flatMap(cost=>this.finalists.filter(r=>r.candidate.cost===cost&&r.validation.scores.length>=r.validationTarget)
      .sort((a,b)=>{
        const am=metrics(a.validation,this.input.target,this.input.attempts),bm=metrics(b.validation,this.input.target,this.input.attempts);
        if (this.input.preset.kind === 'BASIC' && bm.max !== am.max) return bm.max - am.max;
        return bm.low-am.low||bm.reach-am.reach||bm.max-am.max;
      }).slice(0,1));
    const retainedIds=new Set(retained.map(r=>r.candidate.id));
    const selected: SearchResult[] = [];
    for (const cost of this.finalistCostOrder(costs, MAX_FINALISTS-retained.length)) {
      const compositions = new Set<string>();
      const peak=(result:SearchResult)=>result.development.scores.reduce((max,score)=>Math.max(max,score),0);
      const ceiling=[...sorted].filter(r=>r.candidate.cost===cost&&!retainedIds.has(r.candidate.id)).sort((a,b)=>
        peak(b)-peak(a))[0];
      const quality=sorted.find(r=>r.candidate.cost===cost&&!retainedIds.has(r.candidate.id));
      const band=sorted.filter(r=>r.candidate.cost===cost&&!retainedIds.has(r.candidate.id));
      const weighted=this.weightedChampion(band,this.input.target);
      // A positive importance tail remains useful even when its estimated
      // upper score is below the measured development peak.  Keep the
      // positive-weight candidate as an explicit finalist slot; the old
      // unseen-tail rule is retained as the fallback when no positive tail is
      // available.
      const positiveWeighted=weighted&&this.tailLikelihood(weighted)>0?weighted:undefined;
      const forcedScout=band.filter(r=>(r.criticalScout?.score??0)>=this.input.target)
        .sort((a,b)=>b.criticalScout!.score-a.criticalScout!.score)[0];
      const measuredPeak=band.reduce((max,result)=>Math.max(max,peak(result)),0);
      const unseenTail=quality&&!this.pool.some(r=>r.candidate.cost===cost&&r.development.scores.some(score=>score>=this.input.target))
        ?weighted&&weighted!==ceiling&&this.upperScore(weighted)>=measuredPeak?weighted:forcedScout:undefined;
      // Different spells or plans on the same five cards can trade peak score
      // for reach probability. Preserve both champions before diversifying names.
      // If ordinary screening has never reached the target in this band, do
      // not require another lucky critical draw before validating its template.
      // Keep the measured peak as well; only the fresh holdout is reported.
      const hasRetained=retained.some(r=>r.candidate.cost===cost);
      const priorities=positiveWeighted
        ? (hasRetained
          ? [positiveWeighted,ceiling,unseenTail,quality]
          : [ceiling,positiveWeighted,unseenTail,quality])
        : (unseenTail&&hasRetained?[unseenTail,ceiling,quality]:[ceiling,unseenTail??quality]);
      const slots=Math.max(1,Math.floor((MAX_FINALISTS-retained.length)/costs.length));
      const bandSelected:SearchResult[]=[];
      const addPriority=(result:SearchResult|undefined)=>{
        if(!result||bandSelected.length>=slots||retainedIds.has(result.candidate.id)
          ||bandSelected.some(r=>r.candidate.id===result.candidate.id)
          ||selected.some(r=>r.candidate.id===result.candidate.id))return;
        const key=result.candidate.cards.map(c=>c.name).join('|');
        compositions.add(key);bandSelected.push(result);
      };
      const addFallback=(result:SearchResult|undefined)=>{
        if(!result||bandSelected.length>=slots||retainedIds.has(result.candidate.id)
          ||bandSelected.some(r=>r.candidate.id===result.candidate.id)
          ||selected.some(r=>r.candidate.id===result.candidate.id))return;
        const key=result.candidate.cards.map(c=>c.name).join('|');
        if(compositions.has(key))return;
        compositions.add(key);bandSelected.push(result);
      };
      priorities.forEach(result=>addPriority(result));
      if (this.exploreNaturalFinishes) addPriority(this.earlyFinishChampion(band));
      const protectedCount = bandSelected.length;
      for(const result of sorted) {
        if(bandSelected.length>=slots)break;
        if(result.candidate.cost===cost)addFallback(result);
      }
      this.includeLateFinishScout(band,bandSelected,protectedCount,slots);
      selected.push(...bandSelected);
    }
    for (const r of sorted) if (selected.length < MAX_FINALISTS-retained.length && !retainedIds.has(r.candidate.id)
      && !selected.some(selectedResult=>selectedResult.candidate.id===r.candidate.id)) selected.push(r);
    // Every newly selected candidate gets a fresh, independent fixed batch.
    this.finalists = [...retained,...selected.slice(0, MAX_FINALISTS-retained.length).map(r => ({ ...r, validation: emptySamples(), validationBest: undefined, validationTarget: VALIDATION_SAMPLES }))];
    this.round++;
  }
  private selectAutoFinalists() {
    const qualityCache=new Map<SearchResult,number>();
    const qualityOf=(result:SearchResult)=>{
      const cached=qualityCache.get(result);if(cached!==undefined)return cached;
      const value=this.quality(result);qualityCache.set(result,value);return value;
    };
    const sorted=[...this.pool].sort((a,b)=>qualityOf(b)-qualityOf(a));
    const costs=[...new Set([...sorted,...this.finalists].map(r=>r.candidate.cost))].sort((a,b)=>a-b);
    type AutoMetrics={n:number;retired:number;empiricalScore:number|null;conservativeScore:number|null;max:number};
    const scoreCache=new Map<SearchResult,AutoMetrics>();
    const scoreOf=(result:SearchResult):AutoMetrics=>{
      const cached=scoreCache.get(result);if(cached)return cached;
      const value=this.autoScoreMetrics(result.validation);scoreCache.set(result,value);return value;
    };
    const retained=costs.flatMap(cost=>this.finalists.filter(r=>r.candidate.cost===cost&&r.validation.scores.length>=r.validationTarget)
      .sort((a,b)=>{
        const am=scoreOf(a),bm=scoreOf(b);
        const conservative=(value:number|null)=>value===null?-1:value;
        if (this.input.preset.kind === 'BASIC' && bm.max !== am.max) return bm.max - am.max;
        return conservative(bm.conservativeScore)-conservative(am.conservativeScore)
          ||conservative(bm.empiricalScore)-conservative(am.empiricalScore)||bm.max-am.max;
      }).slice(0,1));
    const retainedIds=new Set(retained.map(r=>r.candidate.id)),selected:SearchResult[]=[];
    for(const cost of this.finalistCostOrder(costs, MAX_FINALISTS-retained.length)){
      const band=sorted.filter(r=>r.candidate.cost===cost&&!retainedIds.has(r.candidate.id));
      const empirical=band[0],weighted=this.weightedChampion(band,0);
      const scout=band.filter(r=>(r.criticalScout?.score??0)>0).sort((a,b)=>b.criticalScout!.score-a.criticalScout!.score)[0];
      const peak=[...band].sort((a,b)=>{
        const am=a.development.scores.reduce((x,y)=>Math.max(x,y),0),bm=b.development.scores.reduce((x,y)=>Math.max(x,y),0);return bm-am;
      })[0];
      const stable=band.map(result=>({result,value:statistics.expectedBestScore(result.development,this.input.attempts)}))
        .sort((a,b)=>b.value-a.value)[0]?.result;
      const slots=Math.max(1,Math.floor((MAX_FINALISTS-retained.length)/Math.max(1,costs.length)));
      // Cost bands with one slot rotate their champion role across islands and
      // continuation rounds. This keeps one island empirical-first while the
      // others get a chance to validate the weighted tail and scout signals.
      const role=(this.partition.islandIndex+this.round)%3;
      const champions=this.input.preset.kind==='BASIC'?[peak,empirical,weighted,scout]:role===0?[empirical,weighted,scout,peak]
        :role===1?[weighted,empirical,scout,peak]
        :[scout,weighted,empirical,peak];
      // Protect the explicit champion roles before diversifying spare slots.
      // A scout or weighted winner may be a useful spell/plan of the same team.
      const early=this.exploreNaturalFinishes?this.earlyFinishChampion(band):undefined;
      const priority=[...new Set([...champions,stable,early].filter((result):result is SearchResult=>!!result))].slice(0,slots);
      const bandSelected=[...priority,...diverseFinalists(band,slots-priority.length,
        [...retained,...selected,...priority].filter(result=>result.candidate.cost===cost))];
      this.includeLateFinishScout(band,bandSelected,priority.length,slots);
      selected.push(...bandSelected);
    }
    for(const result of sorted)if(selected.length<MAX_FINALISTS-retained.length&&!retainedIds.has(result.candidate.id)&&!selected.some(r=>r.candidate.id===result.candidate.id))selected.push(result);
    this.finalists=[...retained,...selected.slice(0,MAX_FINALISTS-retained.length).map(r=>({...r,validation:emptySamples(),validationBest:undefined,validationTarget:VALIDATION_SAMPLES}))];
    this.round++;
  }
  async run(budget: number | BenchmarkWork, publish: (progress: SearchProgress) => void, continuous = false) {
    const work = typeof budget === 'number' ? undefined : budget;
    const durationMs = typeof budget === 'number' ? budget : Infinity;
    this.stopped = false;
    this.continuous = continuous;
    if (continuous) { this.trimPool(); this.trimHistory(); }
    const wideInitialScreen = usesWideInitialScreen(this.input, this.partition);
    const discoverySamples = wideInitialScreen ? WIDE_DISCOVERY_SAMPLES : DISCOVERY_SAMPLES;
    const discoveryScoutSamples = wideInitialScreen ? WIDE_SCOUT_SAMPLES : DISCOVERY_SAMPLES;
    const start = performance.now(), deadline = start + durationMs, discoveryEnd = start + durationMs * 0.48;
    const loadoutDeadline = start + durationMs * 0.55;
    const contenderDeadline = start + durationMs * 0.65;
    const planDeadline = start + durationMs * 0.7;
    const trainingDeadline = start + durationMs * 0.75;
    const candidateLimit = work?.candidates ?? Infinity;
    const loadoutLimit = Math.floor(candidateLimit * 0.94);
    const planBudget = work ? { nodes: 1024 } : 250;
    const report = (phase: SearchProgress['phase']) => {
      const results = this.experiment?.early ? earlyResults(this.input,this.finalists,this.pool) : this.finalists;
      if (this.experiment?.trace) for (const row of results) this.experiment.trace('displayed',row,row.provisional ? 'provisional' : phase);
      publish({ phase, generated: this.generatedCount,
      evaluated: this.evaluatedCount, tasksDone: this.cursor, tasksTotal: this.knownTasksTotal,
      elapsedMs: this.elapsed + performance.now() - start, results,
      ...(this.bestBattle ? { bestBattle: this.bestBattle } : {}) });
    };
    let lastReport = 0;
    const progress = async (phase: SearchProgress['phase']) => {
      if (performance.now() - lastReport > 150) { report(phase); lastReport = performance.now(); }
      await yieldEventLoop();
    };
    // Finish interrupted validation before changing the selection.
    const unfinished = this.finalists.some(r => r.validation.scores.length < r.validationTarget);
    if (!unfinished) {
      const proposed = new Set<string>();
      const formationProposals=(stop:()=>boolean)=>{
        const seed = this.nonce+':formation:'+this.partition.islandIndex;
        if (this.experiment?.propose && this.partition.islandIndex === 0) {
          const teams = this.experiment.propose(this.input,this.catalog,seed,stop);
          const candidates = this.experiment.hand ? teams.flatMap(c => [c,withPolicy(c,'learned-hand-v2')]) : teams;
          for (const row of candidates) proposed.add(row.id);
          return candidates;
        }
        return this.learnedWeights && this.partition.islandIndex%2===0
          ? this.proposeFormations(this.input,this.catalog,this.learnedWeights,seed,stop) : [];
      };
      if(!this.generatedCount && !this.input.seedTeams?.length) {
        for(const candidate of formationProposals(()=>this.stopped||performance.now()>=discoveryEnd)) {
          if(!candidateSatisfiesConstraints(this.input,candidate,this.catalog))continue;
          this.remember(candidate.id);
          this.pending.push({candidate,development:emptySamples(),validation:emptySamples(),validationTarget:VALIDATION_SAMPLES});
          this.experiment?.trace?.('generated',this.pending[this.pending.length-1],'proposal');
        }
      }
      const discover = async (limit: number) => {
        let emptyMutations = 0;
        while (!this.stopped && this.evaluatedCount < limit && performance.now() < discoveryEnd && (this.pending.length || this.cursor < this.tasks.length || this.pool.length)) {
          if (!this.pending.length) {
            const stop = () => this.stopped || performance.now() >= discoveryEnd;
            let candidates;
            let parentCount = 0;
            // Refine actual promising teams while the larger catalogue is still
            // being scanned. Otherwise a full collection never reaches refinement.
            const refineNow = this.pool.length > 0 && this.cursor >= (this.mutationRound + 1) * 8;
            if (this.cursor < this.tasks.length && !refineNow) {
              const task=this.tasks[this.cursor];
              candidates = await generateCandidatesAsync(this.input, task, this.catalog, stop);
              if (candidates) {
                // Saved formations are interleaved with ordinary tasks. Insert
                // the model's proposals at the first ordinary task only.
                if(this.input.seedTeams?.length && !task.seedTeam && this.cursor===this.tasks.findIndex(t=>!t.seedTeam))
                  candidates=[...formationProposals(stop),...candidates];
                this.cursor++;
              }
            } else {
              const parents = this.diverseParents(4);
              parentCount = parents.length;
              const parent = parents[this.mutationRound++ % parents.length];
              const base = discoveryParent(parent.candidate);
              candidates = await generateNeighbors(this.input, base, this.catalog, this.seen, stop);
              const partner=parents.find(r=>r!==parent && r.candidate.cost===parent.candidate.cost) ?? parents.find(r=>r!==parent);
              if(partner && !stop()) candidates.push(...crossCandidates(this.input,base,discoveryParent(partner.candidate),this.catalog,this.seen));
            }
            if (!candidates) break;
            for (const candidate of candidates) {
              if (this.seen.has(candidate.id) || !candidateSatisfiesConstraints(this.input, candidate, this.catalog)) continue;
              this.remember(candidate.id);
              this.pending.push({ candidate, development: emptySamples(), validation: emptySamples(), validationTarget: VALIDATION_SAMPLES });
              this.experiment?.trace?.('generated',this.pending[this.pending.length-1],proposed.has(candidate.id) ? 'proposal' : parentCount ? 'mutation' : 'catalog');
            }
            if (parentCount) {
              emptyMutations = this.pending.length ? 0 : emptyMutations + 1;
              if (emptyMutations >= parentCount && this.cursor >= this.tasks.length) break;
            }
          }
          const result = this.pending[0];
          if (!result) { await progress('generate'); continue; }
          if (this.exploreNaturalFinishes && !result.candidate.preferredPlan && result.candidate.policy !== 'effects')
            result.earlyFinishProbe ??= { trials: 0, peak: 0 };
          const early = this.exploreNaturalFinishes ? result.earlyFinishProbe : undefined;
          const normalSamples = discoverySamples - (early ? EARLY_FINISH_PROBES : 0);
          await this.engine.prepare(this.input, result.candidate);
          await this.scout(result,discoveryEnd,discoveryScoutSamples);
          await this.importanceScreen(result,discoveryEnd,16);
          while (result.development.scores.length < normalSamples && !this.stopped && performance.now() < discoveryEnd) {
            const serial = this.trialSerial++;
            const seed = this.experiment?.hand ? `${this.nonce}:paired:${result.development.scores.length}` : `${this.nonce}:development:${serial}`;
            const trial = this.engine.trial(seed, result.candidate.policy);
            this.recordDevelopment(result,seed,trial);
            if (result.development.scores.length % 8 === 0) await progress('generate');
          }
          while (early && result.development.scores.length + early.trials < discoverySamples && !this.stopped && performance.now() < discoveryEnd) {
            this.trialSerial++;
            const seed = this.earlyProbeSeed(early.trials);
            const trial = this.engine.trial(seed,'effects',false,true);
            this.recordBattle(result.candidate,seed,trial,'effects');
            early.trials++;
            if (trial.enemyDefeated && trial.finishTurn === 3 && trial.score > early.peak) {
              early.peak = trial.score;
              early.plan = trial.plan;
            }
          }
          if (result.development.scores.length + (early?.trials ?? 0) >= discoverySamples) {
            this.pool.push(result); this.pending.shift(); this.evaluatedCount++;
            this.experiment?.trace?.('screened',result,'discovery');
            this.trimPool();
          }
          await progress('generate');
        }
      };
      // Keep room for the simulator's spell substitutions and fitted plans.
      const discoveryLimit = Math.ceil(candidateLimit * 0.78);
      if(!this.tasksReady) {
        // These proposals need only the hand. A large catalogue can otherwise
        // consume the entire discovery window before the first battle.
        if((this.learnedWeights || this.experiment?.propose) && !this.input.seedTeams?.length && this.pending.length)
          await discover(Math.min(discoveryLimit,this.evaluatedCount+this.pending.length));
        report('generate');
        const tasks=await buildTasksAsync(this.input,this.catalog,()=>this.stopped||performance.now()>=discoveryEnd);
        if(tasks){
          this.tasks=prepareGenerationTasks(this.input,tasks,this.partition);
          this.tasksReady=true;this.knownTasksTotal=this.tasks.length;
        }
      }
      await discover(discoveryLimit);
      // Cross multiple spell substitutions on measured compositions. A bounded
      // round-robin gives each cost band time before deeper contender trials.
      const finishSeedPrefix = `${this.nonce}:finish-development:${this.trialSerial}`;
      for (const candidate of this.loadoutCandidates(loadoutLimit - this.evaluatedCount)) {
        if(this.stopped||this.evaluatedCount>=loadoutLimit||performance.now()>=loadoutDeadline)break;
        if(this.seen.has(candidate.id))continue;
        const result:SearchResult={candidate,development:emptySamples(),validation:emptySamples(),validationTarget:VALIDATION_SAMPLES};
        this.experiment?.trace?.('generated',result,'loadout');
        await this.engine.prepare(this.input,candidate);
        await this.scout(result,loadoutDeadline,8);
        await this.importanceScreen(result,loadoutDeadline,16);
        for(let i=0;i<16&&!this.stopped&&performance.now()<loadoutDeadline;i++) {
          const serial = this.trialSerial++;
          const seed = this.experiment?.hand ? `${this.nonce}:paired:${i}` : basicFinishTurn(candidate.policy) === undefined
            ? `${this.nonce}:development:${serial}` : `${finishSeedPrefix}:${i}`;
          const trial=this.engine.trial(seed,candidate.policy);
          this.recordDevelopment(result,seed,trial);
          if(i%8===0)await progress('generate');
        }
        if(result.development.scores.length){this.pool.push(result);this.remember(candidate.id);this.evaluatedCount++;}
        if(result.development.scores.length) this.experiment?.trace?.('screened',result,'loadout');
      }
      // Rare successful draws are easily missed by the short ordinary screen.
      // Give promising compositions in every resource band equal extra batches
      // before fitting plans. These remain development data, never holdout data.
      const contenders = this.experiment?.adaptive ? [] : this.contenders().map(row => ({row,reason:'fixed'}));
      const contenderBatches = Math.min(wideInitialScreen ? 16 : 15, Math.ceil(candidateLimit / 24));
      for (let batch=0;batch<contenderBatches && !this.stopped && performance.now()<contenderDeadline;batch++)
      for (const {row:result,reason} of this.experiment?.adaptive ? adaptiveContenders(this.pool,this.input.attempts) : contenders) {
        if(this.stopped || performance.now()>=contenderDeadline) break;
        if(result.development.scores.length>=512) continue;
        this.experiment?.trace?.('extra',result,reason);
        await this.engine.prepare(this.input,result.candidate);
        if (wideInitialScreen) await this.scout(result,contenderDeadline,32);
        await this.importanceScreen(result,contenderDeadline,Math.min(512,(result.importance?.n??0)+32));
        for(let i=0;i<32 && result.development.scores.length<512 && !this.stopped && performance.now()<contenderDeadline;i++) {
          const serial = this.trialSerial++;
          const seed = this.experiment?.hand ? `${this.nonce}:paired:${result.development.scores.length}` : `${this.nonce}:development:${serial}`;
          const trial=this.engine.trial(seed,result.candidate.policy);
          this.recordDevelopment(result,seed,trial);
          if(i%8===0)await progress('generate');
        }
      }
      // Fit a small number of explicit plans on development seeds. At runtime a
      // plan only chooses a pair if both cards are visible; otherwise the public
      // observation policy takes over. Holdout trials never optimize their seed.
      if (this.engine.learnPlan && !this.stopped) {
        const parents = this.diverseParents(3).slice(0,12);
        for (let planRound=0;planRound<3;planRound++) for (const parent of parents) {
          if (parent.candidate.policy === 'learned-hand-v2') continue;
          if (this.stopped || this.evaluatedCount >= candidateLimit || performance.now() >= planDeadline) break;
          await this.engine.prepare(this.input,parent.candidate);
          let plan;
          if(planRound===0&&(parent.criticalScout?.score??0)>(parent.developmentBest?.score??0))plan=parent.criticalScout?.plan;
          // Keep the observed plan first, then optimize a template without a
          // particular hand draw. Only ordinary trials below can rank it.
          if(planRound===1&&parent.criticalScout?.cardIndex!==undefined&&this.engine.learnCriticalPlan)
            plan=await this.engine.learnCriticalPlan(parent.criticalScout.seed??`${this.nonce}:ideal-critical-plan-development:${this.trialSerial++}`,planBudget,parent.criticalScout.cardIndex,true,parent.criticalScout.magic);
          if(!plan&&planRound<=1&&parent.developmentBest&&parent.developmentBest.score>0) {
            const observed=this.engine.trial(parent.developmentBest.seed,parent.candidate.policy,true);
            if(observed.score!==parent.developmentBest.score)throw new Error('Development trial replay mismatch');
            plan=observed.plan;
          }
          // An observed successful development run is often a better starting
          // point than an unrelated draw. It is never a validation/audit seed.
          if(!plan&&planRound===2&&parent.criticalScout?.cardIndex!==undefined&&this.engine.learnCriticalPlan)
            plan=await this.engine.learnCriticalPlan(`${this.nonce}:critical-plan-development:${this.trialSerial++}`,planBudget,parent.criticalScout.cardIndex,false,parent.criticalScout.magic);
          plan??=await this.engine.learnPlan(`${this.nonce}:plan-development:${this.trialSerial++}`, planBudget);
          if (!plan || this.stopped) continue;
          const planModes=this.input.preset.kind==='BASIC'?['flexible','turn','priority'] as const:['turn','priority'] as const;
          for (const preferredPlanMode of planModes) {
          if (this.evaluatedCount >= candidateLimit) break;
          const candidate = withPlan(parent.candidate,plan,preferredPlanMode);
          if (this.seen.has(candidate.id)) continue;
          const result: SearchResult = { candidate, development: emptySamples(), validation: emptySamples(), validationTarget: VALIDATION_SAMPLES };
          this.experiment?.trace?.('generated',result,'plan');
          await this.engine.prepare(this.input,candidate);
          await this.scout(result,planDeadline,8);
          await this.importanceScreen(result,planDeadline,32);
          for (let i=0;i<64 && !this.stopped && performance.now()<planDeadline;i++) {
            const seed=`${this.nonce}:development:${this.trialSerial++}`;
            const trial = this.engine.trial(seed,candidate.policy);
            this.recordDevelopment(result,seed,trial);
            if (i % 8 === 0) await progress('generate');
          }
          if (result.development.scores.length === 64) { this.pool.push(result); this.remember(candidate.id); this.evaluatedCount++; }
          if (result.development.scores.length === 64) this.experiment?.trace?.('screened',result,'plan');
          }
        }
      }
      // Check whether each promising upgraded team can work with fewer items,
      // including the same learned instructions when its spells remain legal.
      const plannedParents=[...this.pool].filter(r=>r.candidate.preferredPlan?.length)
        .sort(this.qualityComparator());
      const plannedCosts=new Set<number>();
      const trainingParents=[...new Set([...this.diverseParents(1),...plannedParents.filter(r=>{
        if(plannedCosts.has(r.candidate.cost))return false;plannedCosts.add(r.candidate.cost);return true;
      })])];
      for(const parent of trainingParents)for(const candidate of [
        ...lowerCostCandidates(this.input,parent.candidate,this.catalog),
        ...trainedUpgradeCandidates(this.input,parent.candidate,this.catalog),
      ]) {
        if (!candidateSatisfiesConstraints(this.input,candidate,this.catalog)) continue;
        if(this.stopped||this.evaluatedCount>=candidateLimit||performance.now()>=trainingDeadline)break;
        if(this.seen.has(candidate.id))continue;
        const result:SearchResult={candidate,development:emptySamples(),validation:emptySamples(),validationTarget:VALIDATION_SAMPLES};
        this.experiment?.trace?.('generated',result,'training');
        await this.engine.prepare(this.input,candidate);
        await this.scout(result,trainingDeadline,8);
        await this.importanceScreen(result,trainingDeadline,32);
        for(let i=0;i<64&&!this.stopped&&performance.now()<trainingDeadline;i++) {
          const seed=`${this.nonce}:development:${this.trialSerial++}`;
          const trial=this.engine.trial(seed,candidate.policy);
          this.recordDevelopment(result,seed,trial);
          if(i%8===0)await progress('generate');
        }
        if(result.development.scores.length===64){this.pool.push(result);this.remember(candidate.id);this.evaluatedCount++;}
        if(result.development.scores.length===64) this.experiment?.trace?.('screened',result,'training');
      }
      if (work && this.evaluatedCount < candidateLimit) await discover(candidateLimit);
      const previous = this.finalists;
      this.selectFinalists();
      if (this.experiment?.trace) for (const row of this.finalists) this.experiment.trace('selected',row,'holdout');
      if (work) for (const result of this.finalists) result.validationTarget = work.validationTrials;
      if (continuous) this.continueValidation(previous);
    }
    // Reuse prepared deck/runtime caches for 64 trials, but keep the same
    // 16-trial cooperative boundary for cancellation and progress messages.
    // Bounded round-robin batches still share holdout time across candidates.
    while (!this.stopped && performance.now() < deadline && this.finalists.some(r => r.validation.scores.length < r.validationTarget)) {
      for (const result of this.finalists) {
        if (this.stopped || performance.now() >= deadline) break;
        if (result.validation.scores.length >= result.validationTarget) continue;
        await this.engine.prepare(this.input, result.candidate);
        let batchTrials=0;
        for (let i = 0; i < 64 && result.validation.scores.length < result.validationTarget; i++) {
          if (this.stopped || performance.now() >= deadline) break;
          const seed = `${this.nonce}:validation:${this.round}:${result.candidate.id}:${result.validation.scores.length}`;
          const trial = this.engine.trial(seed, result.candidate.policy);
          this.recordBattle(result.candidate,seed,trial);
          if (!result.validationBest || trial.score > result.validationBest.score) result.validationBest = {
            seed, score: trial.score, ...(this.input.preset.kind === 'BASIC' && trial.enemyDefeated ? { finishTurn: trial.finishTurn } : {})
          };
          result.validation.scores.push(trial.score);
          if (result.validation.scores.length === result.validationTarget) this.experiment?.trace?.('validated',result,'complete');
          result.validation.retired += Number(trial.retired);
          result.validation.turns += trial.finishTurn;
          batchTrials++;
          if(batchTrials%16===0)await progress('validate');
        }
        if(batchTrials%16!==0)await progress('validate');
      }
    }
    report(this.stopped ? 'stopped' : 'done');
    this.elapsed += performance.now() - start;
    if (continuous) { this.trimPool(); this.trimHistory(); }
  }
}
