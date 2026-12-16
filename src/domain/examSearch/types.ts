import type { ExamPresetDefinition } from '@/utils/examPresets';
import type { WeightedObservation } from '@/domain/examSearch/importance';

export const MAX_ISLANDS = 6;

export type MagicSlot = 1 | 2 | 3;
export const basicFinishTurns = { 'effects-finish-3': 3, 'effects-finish-4': 4, 'effects-finish-5': 5 } as const;
export type BasicFinishPolicy = keyof typeof basicFinishTurns;
export type PolicyKind = BasicFinishPolicy | 'balanced' | 'reserve' | 'effects' | 'effects-reserve' | 'effects-score' | 'effects-public' | 'effects-tail' | 'effects-duo' | 'learned-hand-v1' | 'learned-hand-v2' | 'learned-hand-v3'
  | 'learned-hand-v9' | 'learned-hand-v9-save' | 'learned-hand-v9-push'
  | 'learned-hand-v9-guard' | 'learned-hand-v9-tail'
  | 'learned-hand-v9-aim' | 'learned-hand-v9-rush'
  | 'learned-hand-v9-cover' | 'learned-hand-v9-window'
  | 'learned-hand-v9-flow' | 'learned-hand-v9-surge';
export type VersionedSearchMode = 'v3' | 'v4' | 'v5' | 'v6';
export type ExamSearchMode = 'heuristic' | 'learned' | 'early' | 'fixed' | 'hybrid' | 'adaptive' | 'paired' | 'v7' | VersionedSearchMode;

export function isVersionedSearch(mode?: ExamSearchMode): mode is VersionedSearchMode {
  return mode === 'v3' || mode === 'v4' || mode === 'v5' || mode === 'v6';
}

/** Keep the original form and saved input intact when a mode has its own default. */
export function searchDisplayInput(input:SearchInput,mode?:ExamSearchMode):SearchInput {
  return (mode==='v7'||mode==='paired'||isVersionedSearch(mode) && mode!=='v3') && !input.displayGoal && input.target===0 ? {...input,displayGoal:'expected'} : input;
}
export type DisplayGoal = 'peak' | 'expected' | { threshold: number };
export function basicFinishTurn(policy: PolicyKind): number | undefined {
  const turns: Partial<Record<PolicyKind, number>> = basicFinishTurns;
  return turns[policy];
}
export interface RosterCard {
  name: string;
  level: number;
  totsu: number;
  magicLevels: [number, number, number];
  buddyLevels: [number, number, number];
  allowUpgrade: boolean;
}
export interface SearchCard extends RosterCard {
  originalTotsu: number;
  /** Allocated friendship training, excluding levels granted by extra limit breaks. */
  additionalLevels?: number;
  selectedMagic: [MagicSlot, MagicSlot];
  support: boolean;
}
export type RosterSource = 'owned' | 'allMax' | 'ownedMax';
export interface SearchInput {
  /** Only changes the order of displayed results, never the simulation objective. */
  displayGoal?: DisplayGoal;
  rosterSource?: RosterSource;
  /** Used by saves created before the three-way roster selector. */
  useHandCollection?: boolean;
  /** Resolve existing chance-based effects in the player's favor. */
  favorableEffects?: boolean;
  seedTeams?: string[][];
  /** Card catalog names that every generated/evaluated loadout must contain. */
  requiredCards?: string[];
  /** Character names that every generated/evaluated loadout must contain. */
  requiredCharacters?: string[];
  preset: ExamPresetDefinition;
  roster: RosterCard[];
  supports: RosterCard[];
  /** Support exclusions persist across normal/unified preset changes. */
  excludedSupportNames?: string[];
  budget: number;
  /** Total friendship training to distribute across owned slots. Extra limit breaks are separate. */
  additionalLevelCap?: number;
  itemsPerLimitBreak: number;
  target: number;
  attempts: number;
  desiredProbability: number;
  tolerance: number;
  challengeLocks: Record<string, 'on' | 'off' | 'auto'>;
  maxRemoved: 1 | 2;
}
export interface TaskPartition {
  islandIndex: number;
  islandCount: number;
}
export interface Candidate {
  id: string;
  cards: SearchCard[];
  challengeIds: string[];
  cost: number;
  policy: PolicyKind;
  estimate: number;
  preferredPlan?: [string, string][];
  preferredPlanMode?: 'turn' | 'priority' | 'flexible';
}
export interface Samples {
  scores: number[];
  retired: number;
  turns: number;
  fitnessSum?: number;
}
export interface BattleBest {
  seed: string;
  score: number;
  /** Present when the enemy was defeated and the turn was recorded. */
  finishTurn?: number;
}
export interface BasicBattleRecord {
  candidate: Candidate;
  best: BattleBest;
}
export interface SearchResult {
  /** Display only. No ordinary validation has confirmed this discovery yet. */
  provisional?: boolean;
  candidate: Candidate;
  development: Samples;
  developmentBest?: BattleBest;
  // Discovery-only observations under the non-reserving BASIC policy.
  earlyFinishProbe?: { trials: number; peak: number; plan?: [string,string][]; scout?: { score: number; plan: [string,string][] } };
  earlyFinishPeak?: number;
  // Hypothetical exploration only. Never include these scores in Samples.
  criticalScout?: { attempted: number; score: number; lateFinishPeak?: number; cardIndex?: number; magic?: MagicSlot; idealHand?: boolean; seed?:string; plan?: [string,string][] };
  // Importance sampling is development-only, never an ordinary sample count.
  importance?: { n:number; successWeight:number; observations?: WeightedObservation[]; upperScore:number };
  validation: Samples;
  validationTarget: number;
  validationBest?: BattleBest;
  /** A replayable ordinary battle. Its score does not enter the validation distribution. */
  observedBest?: BattleBest;
  // Display packets omit large trial arrays. Checkpoints always retain them.
  validationSummary?: { target:number; attempts:number; metrics:ScoreMetrics; scoreDistribution?: ScoreDistribution; displayValue?:number; auto?: { attempts:number; desiredProbability:number; metrics:AutoScoreMetrics } };
}
export interface ScoreMetrics { n:number; successes:number; p:number; reach:number; low:number; high:number; max:number }
export interface ScoreDistribution { n:number; max:number; p95:number|null }
export interface AutoScoreMetrics {
  n: number;
  retired: number;
  empiricalScore: number | null;
  conservativeScore: number | null;
  max: number;
}
export interface SearchProgress {
  pairedDecision?: import('./pairedDecision').PairedDecision;
  phase: 'generate' | 'validate' | 'done' | 'stopped';
  generated: number;
  evaluated: number;
  tasksDone: number;
  tasksTotal: number;
  elapsedMs: number;
  results: SearchResult[];
  bestBattle?: BasicBattleRecord;
}
export type PlanSearchBudget = number | { nodes: number };
export interface BattleEngine {
  prepare(input: SearchInput, candidate: Candidate): Promise<void>;
  /** Optional per-host observed-hand policy. Pass null to restore candidate policies and templates. */
  setHandPolicy?(weights: readonly number[] | null): void;
  trial(seed: string, policy: PolicyKind, log?: boolean, recordPlan?: boolean): BattleTrial;
  scout?(seed: string, policy: PolicyKind, cardIndex: number, idealHand?: boolean, magic?: MagicSlot): BattleTrial & { forcedHits: number };
  scoutTargets?(): number[];
  importanceTrial?(seed:string,policy:PolicyKind):BattleTrial & {weight:number};
  replay?(seed: string, plan: [string, string][], log?: boolean): BattleTrial;
  learnPlan?(seed: string, budget: PlanSearchBudget): Promise<[string, string][] | null>;
  learnCriticalPlan?(seed:string,budget:PlanSearchBudget,cardIndex:number,idealHand?:boolean,magic?:MagicSlot):Promise<[string,string][]|null>;
}
export interface BattleTrial { score: number; retired: boolean; finishTurn: number; enemyDefeated?: boolean; fitness?: number; log?: string[]; plan?: [string, string][] }
export const ENGINE_VERSION = 'exam-resource-search-139';
export function searchEngineVersion(kind: ExamPresetDefinition['kind']) {
  return kind === 'ATTACK' ? `${ENGINE_VERSION}-atk5` : ENGINE_VERSION;
}
export const emptySamples = (): Samples => ({ scores: [], retired: 0, turns: 0 });
