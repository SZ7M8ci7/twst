import type { SearchInput, SearchCard } from '@/domain/examSearch/types';
import { examUsesSupport } from '@/domain/examSearch/variants';

/** Identity-only feasibility is shared by spell alternatives of a partial team. */
export function createCompletionCheck(
  input: SearchInput,
  catalog: Record<string, { chara?: string }>,
  ownedOptions: readonly Pick<SearchCard, 'name'>[],
  supportOptions: readonly Pick<SearchCard, 'name'>[],
  requiredCards: readonly string[] = input.requiredCards ?? [],
  breakRoom?: ReadonlyMap<string, number>,
): ((partial: readonly Pick<SearchCard, 'name' | 'support'>[]) => boolean) | undefined {
  const requiredCharacters = [...new Set(input.requiredCharacters ?? [])];
  let minBreaks = breakRoom?.size ? Math.floor(input.budget / input.itemsPerLimitBreak) : 0;
  if (!requiredCards.length && !requiredCharacters.length && !minBreaks) return undefined;
  const supportAllowed = examUsesSupport(input.preset), ownCount = supportAllowed ? 4 : 5;
  const ownedNames = new Set(ownedOptions.map(card => card.name));
  const room = (name: string) => breakRoom?.get(name) ?? 0;
  // No per-proposal checks are needed if even the lowest-capacity lineup fits.
  const byRoom = minBreaks ? [...ownedNames].sort((a, b) => room(b) - room(a)) : [];
  if (minBreaks && byRoom.slice(-ownCount).reduce((n, name) => n + room(name), 0) >= minBreaks) {
    minBreaks = 0;
    if (!requiredCards.length && !requiredCharacters.length) return undefined;
  }
  // For growth proposals, the first card of each character can absorb
  // the most limit breaks. Unconstrained searches keep their original order.
  const byCharacter = new Map<string, string>();
  for (const name of minBreaks ? byRoom : ownedNames) {
    const character = catalog[name]?.chara;
    if (character && !byCharacter.has(character)) byCharacter.set(character, name);
  }
  const requiredSet = new Set(requiredCards), characterSet = new Set(requiredCharacters);
  // Supports with the same requirement coverage are interchangeable here.
  // Their damage, spell and buddy differences are still compared by the beam.
  const supportGroups = new Map<string, string>();
  for (const {name} of supportOptions) {
    const character = catalog[name]?.chara ?? '';
    const key = requiredSet.has(name) ? `card:${name}` : characterSet.has(character) ? `character:${character}` : 'other';
    if (!supportGroups.has(key)) supportGroups.set(key, name);
  }
  const cache = new Map<string, boolean>();
  const canComplete = (partial: readonly Pick<SearchCard, 'name' | 'support'>[]) => {
    const key = partial.map(card => `${card.support ? 's' : 'o'}:${card.name}`).sort().join('|');
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const own = partial.filter(card => !card.support), borrowed = partial.filter(card => card.support);
    const used = new Set(own.map(card => card.name));
    const remaining = ownCount - own.length;
    let feasible = remaining >= 0 && borrowed.length <= Number(supportAllowed) && used.size === own.length;
    if (feasible) {
      const present = new Set(partial.map(card => card.name));
      const characters = new Set(partial.map(card => catalog[card.name]?.chara));
      const fits = (supportName?: string) => {
        const pending = [...requiredSet].filter(name => !present.has(name) && name !== supportName);
        if (pending.length > remaining || pending.some(name => !ownedNames.has(name))) return false;
        const covered = new Set([...characters, ...pending.map(name => catalog[name]?.chara), catalog[supportName ?? '']?.chara]);
        const missing = requiredCharacters.filter(name => !covered.has(name));
        if (pending.length + missing.length > remaining || missing.some(character => !byCharacter.has(character))) return false;
        if (!minBreaks) return true;
        // Each missing character needs a distinct owned slot. Fill those
        // first, then use the largest remaining capacities in the free slots.
        // Neither a guest nor its limit breaks count towards the allowance.
        const selected = new Set([...used, ...pending]);
        for (const character of missing) selected.add(byCharacter.get(character)!);
        let available = 0;
        for (const name of selected) available += room(name);
        for (const name of byRoom) {
          if (available >= minBreaks || selected.size === ownCount || !room(name)) break;
          if (selected.has(name)) continue;
          selected.add(name);
          available += room(name);
        }
        return available >= minBreaks;
      };
      feasible = borrowed.length || !supportAllowed ? fits() : [...supportGroups.values()].some(fits);
    }
    if (cache.size >= 4096) cache.clear();
    cache.set(key, feasible);
    return feasible;
  };
  // The user sets an upper bound. A restricted collection or a mandatory
  // lineup can make only part of it usable, including zero.
  while (minBreaks > 0 && !canComplete([])) {
    minBreaks--;
    cache.clear();
  }
  return !minBreaks && !requiredCards.length && !requiredCharacters.length ? undefined : canComplete;
}
