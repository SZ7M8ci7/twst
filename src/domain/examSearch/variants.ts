import type { RosterCard, SearchInput, SearchCard, Candidate, PolicyKind } from '@/domain/examSearch/types';
import { basicFinishTurn, basicFinishTurns, type BasicFinishPolicy } from '@/domain/examSearch/types';
import { isM3Unlocked } from '@/utils/totsu';
import { getInputMaxLevel, getFriendshipLevelBonus, getMaxLevelAtLimitBreak } from '@/constants/levels';
import { withinLevelBudget } from '@/domain/examSearch/levelAllocation';

export function examUsesSupport(preset: SearchInput['preset']): boolean {
  return preset.title.includes('統一') || (preset.specialChallenges?.length??0)>0;
}

/**
 * Return the support assignments that can satisfy the card identity constraint.
 * An undefined entry means that all required cards stay in owned slots.  A
 * required card may also be borrowed when the unified exam offers it; this is
 * why assignments are enumerated rather than inferring a role from ownership.
 */
export function requiredCardSupportAssignments(input: SearchInput): (string | undefined)[] {
  const required = [...new Set(input.requiredCards ?? [])];
  if (!required.length || !examUsesSupport(input.preset)) return [undefined];
  const owned = new Set(input.roster.map(card => card.name));
  const supportNames = new Set(input.supports.map(card => card.name));
  const supportOnly = required.filter(name => !owned.has(name));
  if (supportOnly.length) return [supportOnly[0]];
  const eligible = required.filter(name => supportNames.has(name));
  // Five required identities cannot all occupy four owned slots. Validation
  // guarantees this list is non-empty for the five-card case.
  if (required.length >= 5) return eligible.length ? eligible : [undefined];
  return [undefined, ...eligible];
}

export function requiredOwnedNames(input: SearchInput, supportName?: string): string[] {
  return [...new Set(input.requiredCards ?? [])].filter(name => name !== supportName);
}

export function candidateIncludesRequired(input: SearchInput, candidate: Pick<Candidate, 'cards'>,
  catalog?: Record<string, { chara?: string }>): boolean {
  if (!input.requiredCards?.length && !input.requiredCharacters?.length) return true;
  const cards = new Set(candidate.cards.map(card => card.name));
  if (input.requiredCards?.length && ![...new Set(input.requiredCards)].every(name => cards.has(name))) return false;
  if (input.requiredCharacters?.length) {
    if (!catalog) return false;
    const characters = new Set(candidate.cards.map(card => catalog[card.name]?.chara).filter((name): name is string => !!name));
    if (![...new Set(input.requiredCharacters)].every(name => characters.has(name))) return false;
  }
  return true;
}

export function candidateSatisfiesConstraints(input: SearchInput, candidate: Pick<Candidate, 'cards'>,
  catalog?: Record<string, { chara?: string; rare?: string }>): boolean {
  return withinLevelBudget(input, candidate.cards, catalog) && candidateIncludesRequired(input, candidate, catalog);
}

export function challengeVariants(input: Pick<SearchInput, 'preset' | 'challengeLocks' | 'maxRemoved'>): string[][] {
  if (!input.preset.specialChallenges?.length) return [[]];
  const base = (input.preset.specialChallenges ?? []).filter(c => input.challengeLocks[c.id] !== 'off').map(c => c.id);
  if (!base.length) return [[]];
  const removable = base.filter(id => input.challengeLocks[id] !== 'on');
  const results = [base];
  for (let i = 0; i < removable.length; i++) {
    const one = base.filter(id => id !== removable[i]);
    results.push(one);
    if (input.maxRemoved === 2) for (let j = i + 1; j < removable.length; j++) {
      const two = one.filter(id => id !== removable[j]);
      results.push(two);
    }
  }
  return results;
}

export function cardVariants(card: RosterCard, rare: string, support = false, targetTotsu = card.totsu, allocatedLevels = 0): SearchCard[] {
  const pairs: [1 | 2 | 3, 1 | 2 | 3][] = isM3Unlocked(rare, targetTotsu) ? [[1, 2], [1, 3], [2, 3]] : [[1, 2]];
  const extraLevels = Math.min(allocatedLevels, getFriendshipLevelBonus(rare));
  // The collection does not store friendship Lv. This is a training allowance,
  // not an inferred friendship level. Preserve legacy registered levels even
  // when they exceed the cap for their registered limit-break count.
  const baseline = support ? card.level : Math.max(card.level, Math.min(
    getMaxLevelAtLimitBreak(rare, targetTotsu),
    card.level + Math.max(0, targetTotsu - card.totsu) * 5,
  ));
  const additionalLevels = support ? 0 : Math.max(0, Math.min(extraLevels, getMaxLevelAtLimitBreak(rare, targetTotsu) - baseline));
  const level = baseline + additionalLevels;
  return pairs.map(selectedMagic => ({ ...card, level, magicLevels: [...card.magicLevels], buddyLevels: [...card.buddyLevels],
    totsu: targetTotsu, originalTotsu: card.totsu, selectedMagic, support, additionalLevels }));
}

export function upgradeTargets(card: RosterCard, rare: string, budget: number, itemCost: number): number[] {
  if (rare !== 'SSR' || !card.allowUpgrade) return [];
  return [1, 2, 3, 4].filter(t => t > card.totsu && (t - card.totsu) * itemCost <= budget);
}

export function searchCardVariants(card: RosterCard, rare: string, support = false, targetTotsu = card.totsu, allocatedLevels = 0): SearchCard[] {
  return cardVariants(card,rare,support,targetTotsu,allocatedLevels);
}

// At most 3^5 loadouts. Include single substitutions too: the separate
// composition refinement may not have visited this parent within the time limit.
// Training, cost and names are fixed.
export function jointSpellCandidates(input: SearchInput, parent: Candidate, catalog: Record<string,{rare:string}>): Candidate[] {
  let teams: SearchCard[][] = [[]];
  for (const card of parent.cards) {
    const original=(card.support?input.supports:input.roster).find(c=>c.name===card.name);
    if(!original)return [];
    const options=searchCardVariants(original,catalog[card.name].rare,card.support,card.totsu,card.additionalLevels);
    teams=teams.flatMap(team=>options.map(option=>[...team,option]));
  }
  const hash=(value:string)=>{let h=2166136261;for(let i=0;i<value.length;i++)h=Math.imul(h^value.charCodeAt(i),16777619);return h>>>0;};
  return teams.filter(cards=>cards.some((c,i)=>c.selectedMagic.join(',')!==parent.cards[i].selectedMagic.join(',')))
    .map(cards=>({...parent,cards,preferredPlan:undefined,preferredPlanMode:undefined,
      id:JSON.stringify([cards.map(c=>[c.name,c.level,c.totsu,c.selectedMagic,c.support]),parent.challengeIds,parent.policy])}))
    .map(candidate=>({candidate,order:hash(candidate.id)})).sort((a,b)=>a.order-b.order).map(row=>row.candidate);
}

export function withPolicy(parent: Candidate, policy: PolicyKind): Candidate {
  return { ...parent, policy, preferredPlan: undefined, preferredPlanMode: undefined,
    id: JSON.stringify([parent.cards.map(c => [c.name,c.level,c.totsu,c.selectedMagic,c.support]),parent.challengeIds,policy]) };
}

export function finishTurnCandidates(input: SearchInput, parent: Candidate): Candidate[] {
  if (input.preset.kind !== 'BASIC') return [parent];
  return (Object.keys(basicFinishTurns) as BasicFinishPolicy[]).map(policy => withPolicy(parent, policy));
}

export function withPlan(parent: Candidate, plan: NonNullable<Candidate['preferredPlan']>, mode: NonNullable<Candidate['preferredPlanMode']>): Candidate {
  return { ...parent, preferredPlan: plan, preferredPlanMode: mode,
    id: JSON.stringify([parent.cards.map(c => [c.name,c.level,c.totsu,c.selectedMagic,c.support]),parent.challengeIds,parent.policy,plan,mode]) };
}

// Plan spell IDs address deck slots. Keep the same ordered, trained team and challenges.
export function canSharePlan(source: Candidate, target: Candidate, plan: NonNullable<Candidate['preferredPlan']>): boolean {
  if (source.cards.length !== target.cards.length || source.challengeIds.length !== target.challengeIds.length
    || source.challengeIds.some((id,i) => id !== target.challengeIds[i])) return false;
  if (!source.cards.every((card,i) => {
    const other = target.cards[i];
    return card.name === other.name && card.level === other.level && card.totsu === other.totsu && card.support === other.support
      && card.magicLevels.every((level,j) => level === other.magicLevels[j]) && card.buddyLevels.every((level,j) => level === other.buddyLevels[j]);
  })) return false;
  return plan.every(pair => pair.every(id => {
    const match = /^(\d+)-M([123])$/.exec(id);
    return !!match && target.cards[Number(match[1])]?.selectedMagic.some(m => m === Number(match[2]));
  }));
}

// A refined parent may seed a new team on continuation. Screen that team
// with the ordinary BASIC policy until it earns its own finish-turn trials.
export function discoveryParent(candidate: Candidate): Candidate {
  return basicFinishTurn(candidate.policy) === undefined ? candidate : withPolicy(candidate, 'effects-tail');
}

export function alternatePolicyCandidates(input: SearchInput, parent: Candidate): Candidate[] {
  const policies: PolicyKind[]=['effects','effects-reserve','balanced','reserve',
    ...(input.preset.kind==='DEFENCE'?['effects-score' as const]:input.preset.kind==='ATTACK'
      ?['effects-public' as const,'effects-tail' as const,'effects-score' as const,'effects-duo' as const]:['effects-tail' as const,'effects-score' as const])];
  return policies.filter(policy=>policy!==parent.policy).map(policy=>withPolicy(parent,policy));
}

export function lowerCostCandidates(input: SearchInput, parent: Candidate, catalog: Record<string,{rare:string}>): Candidate[] {
  return [...allocationCards(input,parent,catalog,true)].filter(cards=>upgradeCost(input,cards)<parent.cost).map(cards=>{
    const legalPlan=parent.preferredPlan?.every(pair=>pair.every(id=>{
      const match=/^(\d+)-M([123])$/.exec(id);
      return !!match&&cards[Number(match[1])]?.selectedMagic.some(m=>m===Number(match[2]));
    }));
    // Losing an unused M3 must not discard an otherwise legal good plan.
    // The new loadout still gets its own development and validation trials.
    const preferredPlan=legalPlan?parent.preferredPlan:undefined;
    const preferredPlanMode=legalPlan?parent.preferredPlanMode:undefined;
    const cost=upgradeCost(input,cards);
    const base=[cards.map(c=>[c.name,c.level,c.totsu,c.selectedMagic,c.support]),parent.challengeIds,parent.policy];
    const id=JSON.stringify(preferredPlan?[...base,preferredPlan,preferredPlanMode]:base);
    return {...parent,id,cards,cost,preferredPlan,preferredPlanMode};
  });
}

export function upgradeCost(input: Pick<SearchInput,'itemsPerLimitBreak'>, cards: SearchCard[]): number {
  return cards.reduce((sum,c)=>sum+(c.support?0:Math.max(0,c.totsu-c.originalTotsu)*input.itemsPerLimitBreak),0);
}

export function trainedUpgradeCandidates(input:SearchInput,parent:Candidate,catalog:Record<string,{rare:string}>):Candidate[] {
  return [...allocationCards(input,parent,catalog)]
    // Keep learned-plan redistribution at the same total cost (for example
    // 2+1 -> 3+0); omit only the unchanged parent and preserve its spells.
    .filter(cards=>upgradeCost(input,cards)>=parent.cost
      &&cards.some((card,i)=>card.totsu!==parent.cards[i].totsu)
      &&cards.every((card,i)=>card.selectedMagic.join(',')===parent.cards[i].selectedMagic.join(',')))
    .map(cards=>{
      const preferredPlan=parent.preferredPlan?.length?parent.preferredPlan:undefined;
      const preferredPlanMode=preferredPlan?parent.preferredPlanMode:undefined;
      const base=[cards.map(c=>[c.name,c.level,c.totsu,c.selectedMagic,c.support]),parent.challengeIds,parent.policy];
      const id=JSON.stringify(preferredPlan?[...base,preferredPlan,preferredPlanMode]:base);
      return {...parent,cards,cost:upgradeCost(input,cards),preferredPlan,preferredPlanMode,id};
    })
    .sort((a,b)=>a.cost-b.cost);
}

// Enumerate allocations only within this team, pruning by total item cost.
// Unchanged training retains its spells; changed training tries every legal pair.
// A generator lets callers yield between estimates and honour cancellation.
export function* allocationCards(input: SearchInput, parent: Candidate, catalog: Record<string,{rare:string}>, reduceOnly=false,
  index=0, cards: SearchCard[]=[], cost=0): Generator<SearchCard[]> {
  if(index===parent.cards.length){if(withinLevelBudget(input,cards,catalog))yield cards;return;}
  const slot=parent.cards[index];
  const original=(slot.support?input.supports:input.roster).find(c=>c.name===slot.name);
  if(!original)return;
  const targets=slot.support?[slot.totsu]:[original.totsu,...upgradeTargets(original,catalog[slot.name].rare,input.budget-cost,input.itemsPerLimitBreak)]
    .filter(t=>!reduceOnly||t<=slot.totsu);
  for(const target of targets) {
    const nextCost=cost+(slot.support?0:(target-original.totsu)*input.itemsPerLimitBreak);
    if(nextCost>input.budget)continue;
    const options=target===slot.totsu?[slot]:searchCardVariants(original,catalog[slot.name].rare,false,target,slot.additionalLevels);
    for(const option of options)yield* allocationCards(input,parent,catalog,reduceOnly,index+1,[...cards,option],nextCost);
  }
}

export function invalidSearchCards(input: Pick<SearchInput, 'roster' | 'supports'>,
  catalog: Record<string, { rare: string }>): RosterCard[] {
  return [...input.roster, ...input.supports].filter(card => {
    const rare = catalog[card.name]?.rare;
    return !rare || !Number.isInteger(card.totsu) || card.totsu < 0 || card.totsu > 4
      || !Number.isInteger(card.level) || card.level < 1 || card.level > getInputMaxLevel(rare)
      || !Array.isArray(card.magicLevels) || card.magicLevels.length !== 3
      || !Array.isArray(card.buddyLevels) || card.buddyLevels.length !== 3
      || [...card.magicLevels, ...card.buddyLevels].some(level => !Number.isInteger(level) || level < 1 || level > 10);
  });
}

export function validateInput(input: SearchInput, catalog: Record<string, { rare: string; chara?: string }>): string | null {
  const support=examUsesSupport(input.preset);
  if (input.roster.length < (support?4:5) || support&&!input.supports.length) return 'roster';
  if (new Set(input.roster.map(c => c.name)).size !== input.roster.length) return 'duplicate';
  if (!Number.isInteger(input.budget) || input.budget < 0 || !Number.isInteger(input.itemsPerLimitBreak) || input.itemsPerLimitBreak < 1
    || Math.floor(input.budget / input.itemsPerLimitBreak) > 4) return 'budget';
  const additionalLevelCap = input.additionalLevelCap ?? 0;
  if (!Number.isInteger(additionalLevelCap) || additionalLevelCap < 0 || additionalLevelCap > 100) return 'additional-level-cap';
  if (!Number.isFinite(input.target) || input.target < 0 || !Number.isInteger(input.attempts) || input.attempts < 1 || input.attempts > 100000
    || !Number.isFinite(input.tolerance) || input.tolerance < 0 || (input.target === 0 ? input.tolerance !== 0 : input.tolerance >= input.target)
    || !Number.isFinite(input.desiredProbability) || input.desiredProbability <= 0 || input.desiredProbability >= 1) return 'target';
  if (!Number.isFinite(input.preset.enemyHp) || input.preset.enemyHp <= 0 || !Number.isFinite(input.preset.difficulty) || input.preset.difficulty! <= 0) return 'exam';
  if (invalidSearchCards(input, catalog).length) return 'card';
  if (input.requiredCards !== undefined) {
    if (!Array.isArray(input.requiredCards) || input.requiredCards.length > 5) return 'required-cards-limit';
    if (input.requiredCards.some(name => typeof name !== 'string' || !name.length)) return 'required-cards';
    if (new Set(input.requiredCards).size !== input.requiredCards.length) return 'required-cards-duplicate';
    const owned = new Set(input.roster.map(card => card.name));
    const availableSupport = new Set(input.supports.map(card => card.name));
    if (input.requiredCards.some(name => !catalog[name])) return 'required-cards-unknown';
    if (!support && input.requiredCards.some(name => !owned.has(name))) return 'required-cards-unowned';
    if (support) {
      const supportOnly = input.requiredCards.filter(name => !owned.has(name));
      if (supportOnly.length > 1) return 'required-cards-support';
      if (supportOnly.some(name => !availableSupport.has(name))) return 'required-cards-unowned';
      if (input.requiredCards.length > 4
        && !input.requiredCards.some(name => availableSupport.has(name))) return 'required-cards-impossible';
    }
  }
  if (input.requiredCharacters !== undefined) {
    if (!Array.isArray(input.requiredCharacters) || input.requiredCharacters.length > 5) return 'required-characters-limit';
    if (input.requiredCharacters.some(name => typeof name !== 'string' || !name.length)) return 'required-characters';
    if (new Set(input.requiredCharacters).size !== input.requiredCharacters.length) return 'required-characters-duplicate';
    const catalogCharacters = new Set(Object.values(catalog).map(card => card.chara).filter((name): name is string => !!name));
    if (input.requiredCharacters.some(name => !catalogCharacters.has(name))) return 'required-characters-unknown';
    const ownedByCharacter = new Map<string, string[]>(), supportByCharacter = new Map<string, string[]>();
    for (const card of input.roster) {
      const chara = catalog[card.name]?.chara; if (!chara) continue;
      ownedByCharacter.set(chara, [...(ownedByCharacter.get(chara) ?? []), card.name]);
    }
    for (const card of input.supports) {
      const chara = catalog[card.name]?.chara; if (!chara) continue;
      supportByCharacter.set(chara, [...(supportByCharacter.get(chara) ?? []), card.name]);
    }
    const required = [...input.requiredCharacters];
    if (!support) {
      if (required.some(chara => !ownedByCharacter.has(chara))) return 'required-characters-unowned';
      const requiredCards = new Set(input.requiredCards ?? []);
      const additional = required.filter(chara => ![...requiredCards].some(name => catalog[name]?.chara === chara));
      if (requiredCards.size + additional.length > 5) return 'required-characters-impossible';
    } else {
      // Try each available support card as the one support slot. This also
      // handles support-only required cards and character requirements that
      // compete for the four owned slots.
      const requiredCards = [...new Set(input.requiredCards ?? [])];
      const owned = new Set(input.roster.map(card => card.name));
      const supportCandidates = input.supports;
      const feasible = supportCandidates.some(supportCard => {
        const ownedRequired = requiredCards.filter(name => name !== supportCard.name);
        if (ownedRequired.some(name => !owned.has(name))) return false;
        const requiredOwned = new Set(ownedRequired);
        if (requiredOwned.size > 4) return false;
        let additional = 0;
        for (const chara of required) {
          const coveredBySupport = catalog[supportCard.name]?.chara === chara;
          const coveredByOwned = [...requiredOwned].some(name => catalog[name]?.chara === chara);
          if (coveredBySupport || coveredByOwned) continue;
          if (!(ownedByCharacter.get(chara) ?? []).some(name => !requiredOwned.has(name))) return false;
          additional++;
        }
        return requiredOwned.size + additional <= 4;
      });
      if (!feasible) return 'required-characters-impossible';
    }
  }
  return null;
}
