import type { SearchExperiment } from '@/domain/examSearch/adaptiveSearch';
import { showsEarlyResults } from '@/domain/examSearch/earlyResults';
import { rankedFormationProposals } from '@/domain/examSearch/formationRanking';
import type { ExamSearchMode } from '@/domain/examSearch/types';
import ranking from '@/assets/examModels/formation-ranking-v2.json';
import hand from '@/assets/examModels/hand-v2.json';

export function searchExperiment(mode?: ExamSearchMode): SearchExperiment | undefined {
  if (!showsEarlyResults(mode)) return;
  return {
    version: mode === 'adaptive' ? ranking.stamp + '/' + hand.stamp : mode === 'hybrid' ? ranking.stamp : undefined,
    early: true, adaptive: mode === 'adaptive', hand: mode === 'adaptive',
    // Identical formation pool and evaluation allowance. Only island zero
    // spends discovery time on the four highest-ranked additional teams.
    propose: mode === 'early' ? undefined : (input,catalog,seed,stop) =>
      rankedFormationProposals(input,catalog,mode === 'fixed' ? 'fixed' : 'trained',seed,stop).slice(0,4),
  };
}
