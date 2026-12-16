// Independent synthetic accounts. The size and exam stratum are fixed by index.
// No proposal, score, model prediction or search result is used to select a hand.
import {random} from './policy.mjs';
import {release} from './monthly-data.mjs';
import {rules} from './v3-protocol.mjs';

export const MANY_COUNT = 101 * 6 * 17;
export const MANY_VERSION = 'many-hands-v1';
export const styles = ['varied', 'characters', 'element', 'veteran'];
export const growths = ['developing', 'favorites', 'broad', 'trained'];
const elements = ['火', '水', '木', '無'];
const cache = new WeakMap();
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function prepare(rt) {
  if (cache.has(rt)) return cache.get(rt);
  const cards = Object.values(rt.catalog);
  const byRare = rarity => cards.filter(c => c.rare === rarity)
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const ssrs = byRare('SSR');
  const newer = ssrs.filter(c => release(c) > rules.cutoff);
  if (!newer.length || ssrs.length < 200) throw Error('Not enough SSR cards for this panel');
  const data = {
    ssrs, sr: byRare('SR'), r: byRare('R'), newer,
    newSet: new Set(newer.map(c => c.name)),
    older: new Set(cards.filter(c => release(c) && release(c) < '2024-01').map(c => c.name)),
    characters: [...new Set(ssrs.map(c => c.chara))], cards,
    exams: rules.design.map(([id]) => {
      const p = rt.api.examPresetDefinitions.find(x => x.id === id);
      if (!p) throw Error('Missing exam ' + id);
      return p;
    }),
  };
  cache.set(rt, data);
  return data;
}

// Exponential keys implement weighted sampling without replacement.
function draw(pool, n, rng, weight = () => 1) {
  return pool.map(c => ({c, key: Math.log1p(-rng()) / weight(c)}))
    .sort((a,b) => b.key - a.key).slice(0, n).map(v => v.c);
}

// A separate seed namespace can repeat the design without reusing any
// ownership or training draws. Existing benchmark records keep their seeds.
export function makeMany(rt, index, seedNamespace = MANY_VERSION) {
  if (!Number.isSafeInteger(index) || index < 0 || index >= MANY_COUNT) throw RangeError('Hand index out of range');
  const pool = prepare(rt);
  const k = index % 6, offset = Math.floor(index / 6) % 101, rep = Math.floor(index / 606);
  const ssr = 100 + offset;
  // Exactly 16 crossed ownership/training cells plus one rotating duplicate
  // cell for each exam stratum at each size. The account itself is never reused.
  const cell = (5 * rep + 7 * offset + 6 * k) % 16;
  const style = styles[cell % 4], growth = growths[Math.floor(cell / 4)];
  const p = pool.exams[k + 6 * ((rep + Math.floor(offset / 2) + k) % 2)];
  const unified = rt.api.examUsesSupport(p);
  const category = (unified ? 'unified/' : 'normal/') + p.kind;
  const seed = seedNamespace + '/' + index;
  const rng = random(seed + '/collection');
  const favorites = draw(pool.characters, 4, rng);
  const element = elements[Math.floor(4 * rng())];
  const weight = c => {
    if (style === 'characters' && favorites.includes(c.chara)) return 7;
    if (style === 'element' && (c.magic1atr === element || c.magic2atr === element)) return 4;
    if (style === 'veteran' && pool.older.has(c.name)) return 5;
    return 1;
  };
  const owned = draw(pool.ssrs, ssr, rng, weight);
  if (!owned.some(c => pool.newSet.has(c.name))) {
    // Guarantee a post-cutoff card in the collection only, never in a recommendation.
    owned[Math.floor(ssr * rng())] = pool.newer[Math.floor(pool.newer.length * rng())];
  }
  const newer = owned.filter(c => pool.newSet.has(c.name)).map(c => c.name);
  const sr = Math.min(pool.sr.length, Math.round(ssr * (0.55 + 0.80 * rng()) + 10));
  const r = Math.min(pool.r.length, Math.round(ssr * (0.32 + 0.62 * rng()) + 14));
  owned.push(...draw(pool.sr, sr, rng, weight), ...draw(pool.r, r, rng, weight));
  const train = random(seed + '/training');
  const roster = owned.map(c => {
    const focus = favorites.includes(c.chara) || train() < 0.12;
    const z = train();
    const base = growth === 'developing' ? 0.10 + 0.65 * z :
      growth === 'favorites' ? (focus ? 0.83 + 0.17 * z : 0.10 + 0.53 * z) :
      growth === 'broad' ? 0.50 + 0.50 * z : 0.78 + 0.22 * z;
    const boost = c.rare === 'R' ? 0.22 : c.rare === 'SR' ? 0.10 : -0.14;
    const totsu = clamp(Math.floor(5 * (0.46 * base + 0.54 * train() + boost)), 0, 4);
    const cap = rt.api.getMaxLevelAtLimitBreak(c.rare, totsu);
    const level = clamp(Math.round(cap * (base + 0.20 * (train() - 0.5))), 1, cap);
    return rt.api.maxSkillsCard(c.name, level, totsu);
  });
  const challenges = p.specialChallenges ?? [];
  const input = {
    preset: {difficulty: 1.5, ...p}, roster, rosterSource: 'owned',
    supports: unified ? pool.cards.map(c => rt.api.fullyTrainedCard(c)) : [],
    excludedSupportNames: [], challengeLocks: Object.fromEntries(challenges.map(c => [c.id, 'on'])),
    maxRemoved: 1, attempts: 300, budget: 0, additionalLevelCap: 0, itemsPerLimitBreak: 1,
    target: 0, desiredProbability: 0.05, tolerance: 0, seedTeams: [],
  };
  return {index, input, id:p.id, category, ssr, style, growth, newer, rep, seed, favorites, element, sr, r};
}
