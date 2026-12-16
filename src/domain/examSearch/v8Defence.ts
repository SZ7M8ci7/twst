import { getBuddyStatusForCharacter, getBuddyStatusSummary, type BuddyAttribute } from '@/utils/buddyEffects';
import { atkbuffDict, dmgbuffDict, healContinueDict, healDict, magicDict, recalculateATK, recalculateHP } from '@/utils/calculations';
import { parseMagicBuffsFromEtc, type ParsedBuff } from '@/utils/buffParser';
import { criticalRatePowerScale } from '@/utils/criticalRates';
import { evasionRateByPower } from '@/utils/evasionRates';
import { candidateSatisfiesConstraints, cardVariants, challengeVariants, examUsesSupport, withPolicy } from './variants';
import { createCompletionCheck } from './completion';
import { formationRandom } from './learnedFormation';
import type { Candidate, SearchCard, SearchInput } from './types';
import type { Catalog } from './candidateGenerator';

// Work in thousands of HP throughout. A full extra HP contributes both to
// starting HP and remaining HP. Receiving an advantageous hit earns points
// back, so preventing it is much less valuable than avoiding a neutral hit.
const retained = .1275 / .19;
const beats: Record<string, string> = { 火: '木', 水: '火', 木: '水' };

function scenario(input: SearchInput | undefined, ids: string[]) {
  const p: SearchInput['preset'] = input?.preset ??
    { id: '', title: '', kind: 'DEFENCE', enemies: [], enemyHp: 0, enemyElement: '無', specialChallenges: [] };
  const actions = p.enemies.flatMap(e => e.actions);
  const rules = (p.specialChallenges ?? []).filter(c => ids.includes(c.id)).flatMap(c => c.effects);
  let goal = p.enemyHp, healing = 0, burn = 0, curse = 0, freeze = 0, pressure = 1;
  for (const r of rules) {
    const v = r.value ?? 0, turns = Math.min(r.duration ?? 1, 4);
    switch (r.kind) {
      case 'enemyMaxHp': goal = v || goal; break;
      case 'enemyContinueHeal': healing += v * turns; break;
      case 'playerBurn': burn += v * turns / 100; break;
      case 'playerCurse': curse = Math.max(curse, turns); break;
      case 'playerFreeze': freeze = Math.max(freeze, turns); break;
      case 'enemyDamageUp': case 'enemyAttackUp': case 'playerDamageTakenUp':
        pressure += v * turns / 400; break;
    }
  }
  const n = Math.max(1, actions.length);
  const loss = actions.reduce((sum, a) => sum + a.estimatedDamage, 0) * pressure / n / 1000;
  const match = new Map(['火', '水', '木', '無'].map(attr => {
    let damage = 0, received = 0, cost = 0, share = 0;
    for (const a of actions) {
      const other = a.element ?? p.enemyElement;
      if (attr === other) share += 1 / n;
      const good = beats[attr] === other, bad = beats[other] === attr;
      damage += good ? 1.5 : bad ? .5 : 1;
      const incoming = a.estimatedDamage * pressure * (good ? .5 : bad ? 1.5 : 1) / n / 1000;
      received += incoming;
      cost += incoming * (.1275 - (good ? .10416 : bad ? -.03472 : 0)) / .19;
    }
    const blocked = rules.find(r => r.kind === 'enemyDamageNull' && r.attribute === attr);
    return [attr, { damage: (damage / n || 1) * (blocked ? .6 : 1), received, cost, share }];
  }));
  const unavoidable = Math.min(...[...match.values()].map(m => m.received));
  const incidental = actions.filter(a => a.effectKind === 'burn' || a.effectKind === 'freeze' || a.effectKind === 'curse').length / n;
  return { goal: (goal + healing) / 1000, burn, curse, freeze, match, loss, unavoidable, incidental };
}

type Scenario = ReturnType<typeof scenario>;
type Stats = {
  hp: number; recovery: number; guard: number; mitigation: number;
  clear: number; locked: number; ward: number; delayed: number;
  damage: number; peak: number; cost: number; received: number; first: number; second: number;
};
interface Choice {
  card: SearchCard;
  index: number;
  person: number;
  links: Uint8Array;
  stats: Stats[];
  alternatives: Choice[];
  potential: number;
}

function spell(card: SearchCard, m: number, raw: Catalog[string], buffs: ParsedBuff[], e: Scenario) {
  const level = card.magicLevels[m - 1];
  const attr = raw['magic' + m + 'atr'] as BuddyAttribute;
  const power = String(raw['magic' + m + 'pow']);
  const match = e.match.get(attr) ?? { damage: 1, received: e.loss, cost: retained * e.loss };
  const hits = power.includes('3連') ? 2.4 : power.includes('連') ? 1.8 : 1;
  const adjust = attr === '無' ? 1.1 : 1;
  const base = (magicDict[power + 'Lv' + level] ?? 1) * adjust;
  const duo = (magicDict['デュオ魔法Lv' + level] ?? 1) * adjust;
  let atk = 0, bonus = 0, crit = 1, heal = 0, regen = 0, guard = 0, mitigation = 0, clear = 0;
  let frozenGuard = 0, frozenMitigation = 0, ward = 0, lasting = 0, shared = 0;
  let sharedAttribute: BuddyAttribute | undefined;
  for (const b of buffs) {
    if (b.magicOption !== 'M' + m) continue;
    const key = '(' + b.powerOption + ')' + level;
    const ally = b.targetType === 'allyAll' || b.targetType === 'allySelected';
    const opponent = b.targetType === 'opponentAll' || b.targetType === 'opponentSelected';
    const duration = b.durationTurns ?? 1;
    const exposure = (ally || opponent ? 1.5 : 1) * (1 + .26 * (duration - 1));
    const before = mitigation, points = guard;
    switch (b.buffOption) {
      case '回復': heal += healDict['回復' + key] ?? 0; break;
      case '継続回復':
        regen += (healContinueDict['継続回復' + key] ?? 0) * Math.min(2.65, b.durationTurns ?? 3) * (ally ? 1.65 : 1); break;
      case '回避': {
        const probability = (evasionRateByPower[b.powerOption] ?? 14.8) / 100;
        // Selection is for the best of many trials. A low-probability dodge
        // has more value here than it would have under mean-score play.
        mitigation += Math.sqrt(probability) * match.received * exposure;
        guard += 600 / 190; break;
      }
      case '暗闇': mitigation += .32 * exposure * e.loss; break;
      case 'ATKDOWN':
        mitigation -= Number(atkbuffDict['ATKDOWN' + key] ?? 0) * e.loss * exposure * .65;
        guard += 300 / 190; break;
      case 'ダメージDOWN': case '属性ダメDOWN': case '被ダメージDOWN': case '属性被ダメージDOWN':
        {
          const prefix = b.attributeOption ? '属性ダメDOWN' : 'ダメDOWN';
          const share = b.attributeOption ? (e.match.get(b.attributeOption)?.share ?? 0) : 1;
          mitigation -= Number(dmgbuffDict[prefix + key] ?? 0) * exposure * match.received * share;
        }
        guard += 300 / 190; break;
      case 'ATKUP': atk += Number(atkbuffDict['ATKUP' + key] ?? 0) * (ally ? 1.45 : 1); break;
      case 'ダメージUP': case '属性ダメUP':
        if (!b.attributeOption || b.attributeOption === attr)
          bonus += Number(dmgbuffDict[(b.attributeOption ? '属性ダメUP' : 'ダメUP') + key] ?? 0) * (ally ? 1.45 : 1);
        break;
      case 'クリティカル': crit += .25 * Math.sqrt((criticalRatePowerScale[b.powerOption] ?? 0) / 100); break;
      case 'デバフ解除': clear += ally ? 1.6 : 1; break;
      case '呪い無効': ward = ally ? 2 : 1; break;
    }
    // Freeze suppresses a positive defensive buff, not a debuff applied
    // to the enemy. Account for each side independently on mixed spells.
    if (b.buffOption === '回避' || b.buffOption === '被ダメージDOWN' || b.buffOption === '属性被ダメージDOWN') {
      frozenMitigation += mitigation - before;
      frozenGuard += guard - points;
    }
    if (ally && (b.buffOption === 'ATKUP' || b.buffOption === 'ダメージUP' || b.buffOption === '属性ダメUP')) {
      shared += b.buffOption === 'ATKUP' ? Number(atkbuffDict['ATKUP' + key] ?? 0)
        : Number(dmgbuffDict[(b.attributeOption ? '属性ダメUP' : 'ダメUP') + key] ?? 0);
      sharedAttribute = b.attributeOption;
    }
    if (duration > 1 && mitigation > before) lasting += (duration - 1) * (mitigation - before);
  }
  return { attr, match, hits, base, duo, atk, bonus, crit, heal, regen, guard, mitigation, clear,
    frozenGuard, frozenMitigation, ward, lasting, shared, sharedAttribute };
}

// The turn scheduler uses the same damage scaling and challenge rules.
export { scenario as defenceScenario, spell as defenceMagic };

// Spell loadouts share partner bits. A duplicate borrowed card is legal and
// each position may activate the other position's buddies only once.
function choices(
  cards: SearchCard[], raw: Catalog[string], index: number, people: Map<string, number>,
  buffs: ParsedBuff[], e: Scenario,
) {
  const c = cards[0];
  const hp = recalculateHP(raw, c.level, c.totsu === 4) / 1000;
  const atk = recalculateATK(raw, c.level, c.totsu === 4) / 1000;
  const person = people.get(raw.chara)!;
  const links = new Uint8Array(people.size);
  const partners = [];
  for (let j = 1; j <= 3; j++) {
    const target = people.get(raw['buddy' + j + 'c']);
    if (target === undefined) continue;
    const status = getBuddyStatusForCharacter(raw, j, { totsu: c.totsu, isActive: true });
    links[target] |= 1 << partners.length;
    const evasion = status.match(/回避\((.+?)\)/);
    const shield = status.match(/(?:([火水木無])属性)?被ダメージDOWN\((.+?)\)/);
    const reduction = shield ? -Number(dmgbuffDict[(shield[1] ? '属性ダメDOWN' : 'ダメDOWN') + '(' + shield[2] + ')10'] ?? 0) *
      (shield[1] ? (e.match.get(shield[1])?.share ?? 0) : 1) : 0;
    partners.push({ ...getBuddyStatusSummary(status, c.buddyLevels[j - 1]),
      evade: reduction + (evasion ? Math.sqrt((evasionRateByPower[evasion[1]] ?? 0) / 100) : 0),
      burn: status.includes('やけど無効'), curse: status.includes('呪い無効'), freeze: status.includes('凍結無効') });
  }
  const target = people.get(raw.duo);
  const duoBit = target !== undefined && c.magicLevels[1] >= 5 && raw.rare === 'SSR' ? 1 << partners.length : 0;
  if (duoBit && target !== undefined) links[target] |= duoBit;
  const magic = [1, 2, 3].map(m => spell(c, m, raw, buffs, e));
  const alternatives: Choice[] = [];
  for (const card of cards) alternatives.push({ card, index, person, links, stats: [], alternatives, potential: 0 });
  for (let mask = 0; mask < 1 << (partners.length + Number(!!duoBit)); mask++) {
    let hpUp = 0, atkUp = 0, dmgUp = 0, crit = 1, passive = 0, evade = 0;
    let burn = e.burn, curse = e.curse, freeze = e.freeze;
    const attrBuff = [0, 0, 0];
    for (let j = 0; j < partners.length; j++) if (mask & (1 << j)) {
      const b = partners[j];
      hpUp += b.hpRate; atkUp += b.atkRate; dmgUp += b.damageRate;
      for (let m = 0; m < 3; m++) attrBuff[m] += b.attributeDamageRates[magic[m].attr] ?? 0;
      crit = Math.max(crit, b.criticalMultiplier);
      passive += b.continueHealRate;
      evade += b.evade;
      if (b.burn) burn = 0;
      if (b.curse) curse = 0;
      if (b.freeze) freeze = 0;
    }
    const activation = 1 - freeze * .13;
    const damage = (m: number) => {
      const x = magic[m - 1];
      const bonus = x.bonus * activation + dmgUp + attrBuff[m - 1];
      const base = x.hits * (x.base + bonus);
      const power = (mask & duoBit) && m === 2 ? base * .15 + 2.4 * (x.duo + bonus) * .85 : base;
      return atk * (1 + atkUp + x.atk * activation) * Math.max(crit, x.crit) * x.match.damage * power;
    };
    const values = [damage(1), damage(2), damage(3)];
    for (const option of alternatives) {
      const [i, j] = option.card.selectedMagic;
      const a = magic[i - 1], b = magic[j - 1];
      const clear = a.clear + b.clear;
      const blocked = Math.max(0, curse - clear * 1.7);
      // The engine bases burns and regeneration on unboosted card HP.
      // A turn-five KO occurs before the fifth end-of-turn heal.
      // A ward is applied before the healing on its own spell. Direct
      // heals can also wait for the curse to expire. Regeneration loses
      // entire ticks if it starts late, especially when frozen.
      const regen = hp * (a.regen + b.regen);
      const frozen = Math.max(0, freeze - clear * 1.7);
      const locked = hp * passive * blocked + regen * Math.max(.20 * frozen, .23 * blocked);
      const delayed = atk * ((a.ward ? 0 : a.heal) + (b.ward ? 0 : b.heal)) * .09 * blocked;
      const recovery = hp * passive * 4 + regen + atk * (a.heal + b.heal) - locked - delayed;
      const received = a.match.received + b.match.received;
      const mitigation = a.mitigation + b.mitigation + evade * received -
        (a.frozenMitigation + b.frozenMitigation) * (1 - activation);
      const guard = a.guard + b.guard - (a.frozenGuard + b.frozenGuard) * (1 - activation) +
        clear * (burn * hp * retained + curse * .38 + freeze * .44 + e.incidental * 2);
      const first = Math.max(0, a.match.cost - retained * a.mitigation);
      const second = Math.max(0, b.match.cost - retained * b.mitigation);
      option.stats.push({ hp: hp * (1 + hpUp - retained * burn), recovery, guard, mitigation,
        clear: Math.max(0, clear - 1), locked, delayed, ward: Number(a.ward === 2 || b.ward === 2),
        damage: values[i - 1] + values[j - 1], peak: Math.max(values[i - 1], values[j - 1]),
        cost: a.match.cost + b.match.cost, received, first: Math.max(first, second), second: Math.min(first, second) });
    }
  }
  return alternatives;
}

interface View {
  target: number; sustain: number; block: number; power: number;
  overkill: number; spare: number; risk: number; endure?: boolean;
}

function mask(option: Choice, team: Choice[]) {
  let result = 0;
  for (let i = 0; i < team.length; i++) if (team[i] !== option) result |= option.links[team[i].person];
  return result;
}

function add(acc: Stats, x: Stats) {
  acc.hp += x.hp; acc.recovery += x.recovery; acc.guard += x.guard; acc.mitigation += x.mitigation;
  acc.clear += x.clear; acc.locked += x.locked; acc.delayed += x.delayed; acc.ward += x.ward;
  acc.damage += x.damage; acc.peak = Math.max(acc.peak, x.peak);
  acc.cost += x.cost; acc.received += x.received;
  acc.second = Math.max(acc.second, x.second, Math.min(acc.first, x.first));
  acc.first = Math.max(acc.first, x.first);
}

function total(team: Choice[], person = -1) {
  const acc: Stats = { hp: 0, recovery: 0, guard: 0, mitigation: 0, clear: 0, locked: 0, delayed: 0, ward: 0,
    damage: 0, peak: 0, cost: 0, received: 0, first: 0, second: 0 };
  for (const option of team) add(acc, option.stats[mask(option, team) | (option.links[person] ?? 0)]);
  return acc;
}

function grade(v: View, a: Stats, b: Stats, size: number) {
  const fraction = size / 5;
  const damage = a.damage + b.damage;
  const excess = damage - v.target * fraction;
  // A temporary ally ward is enough to cast a second instant heal in
  // the same pair. Only a cleanse releases every later tick of regeneration.
  const clear = a.clear + b.clear;
  const immediate = Math.min((a.ward + b.ward) * 2.5, (a.delayed + b.delayed) * .82);
  const released = immediate + Math.min(clear * 14,
    (a.locked + b.locked + a.delayed + b.delayed - immediate) * .85);
  const sustain = a.hp + b.hp + (a.recovery + b.recovery + released) * v.sustain;
  const protection = a.mitigation + b.mitigation;
  const block = (protection - Math.max(0, protection - 18 * fraction) * .43) * v.block;
  const cost = a.cost + b.cost;
  const received = a.received + b.received;
  // A first-spell KO on turn five leaves two enemy attacks unresolved.
  // Give partial credit for reserving high-cost off-element spells for that
  // turn. A full refund would assume perfect draws and sufficient damage.
  const saved = Math.max(a.first, b.first) + Math.max(a.second, b.second, Math.min(a.first, b.first));
  const incoming = (v.endure ? cost : (.8 + .2 * v.spare) * cost - fraction * v.spare * saved) * v.risk;
  const survival = sustain + block - received * (v.endure ? 1 : .8);
  const finish = v.overkill * Math.max(a.peak, b.peak) + v.power * Math.min(0, excess);
  // A low-damage team can score by surviving the full ten actions. This
  // view accounts for all ten hits and charges only the actual damage
  // component of the objective for leaving the enemy alive.
  const short = v.endure ? 0 : Math.max(0, -excess - v.target * fraction * .08);
  // Two separate ally cleanses often compete for the same early turn.
  const overlap = Math.min((a.guard + b.guard) * .18, Math.max(0, clear - .6) * 3.2);
  return sustain + a.guard + b.guard - overlap + block * retained - incoming + finish +
    Math.min(0, survival) * .48 - Math.max(0, excess) * .055 - (size === 5 ? 1.15 : .06) * short;
}

type Row = { team: Choice[]; score: number };
type Feasible = ReturnType<typeof createCompletionCheck>;

function expand(
  team: Choice[], pool: Choice[], view: View, width: number, canFinish: Feasible, jitter: () => number,
) {
  // Any two incoming cards of the same character activate exactly the
  // same links on the existing cards. Cache that contribution per expansion.
  const partial: Stats[] = [];
  const used = new Set(team.map(c => c.index));
  const best: { option: Choice; score: number }[] = [];
  let minimum = -Infinity, lowest = 0;
  const size = team.length + 1;
  let high = -Infinity, pick: Choice | undefined;
  for (const option of pool) {
    if (used.has(option.index)) continue;
    const a = partial[option.person] ??= total(team, option.person);
    const b = option.stats[mask(option, team)];
    const score = grade(view, a, b, size) + option.potential * (5 - size);
    if (score > high) { high = score; pick = option; }
    if (option === option.alternatives[option.alternatives.length - 1]) {
      // Keep only the best few substitutions if there are no partial
      // identity constraints to check. Full sorts here dominate wide beams.
      if (pick) {
        const value = high + jitter();
        if (value > minimum) {
          if (best.length < width || canFinish) best.push({ option: pick, score: value });
          else best[lowest] = { option: pick, score: value };
          if (best.length === width && !canFinish) {
            lowest = 0;
            for (let i = 1; i < width; i++) if (best[i].score < best[lowest].score) lowest = i;
            minimum = best[lowest].score;
          }
        }
      }
      high = -Infinity; pick = undefined;
    }
  }
  const rows: Row[] = [];
  for (const row of best.sort((a, b) => b.score - a.score)) {
    const next = [...team, row.option];
    if (canFinish && !canFinish(next.map(c => c.card))) continue;
    rows.push({ team: next, score: row.score });
    if (rows.length === width) break;
  }
  return rows;
}

function teamKey(team: Choice[]) {
  return team.map(o => o.index).sort((a, b) => a - b).join(',');
}

function prune(rows: Row[], size: number) {
  const picked: Row[] = [];
  const seen = new Set<string>();
  for (const r of rows.sort((a, b) => b.score - a.score)) {
    const key = teamKey(r.team);
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(r);
    if (picked.length === size) break;
  }
  return picked;
}

// Having chosen identities, solve the remaining (at most 3^5) joint spell
// assignments exactly against the proxy. This lets a stronger DUO in one
// slot make room for a utility spell in another.
function equip(team: Choice[], view: View, ranked?: Row[]) {
  let score = -Infinity;
  let best = team;
  const trial: Choice[] = [];
  const masks = team.map(o => mask(o, team));
  function visit(i: number, acc: Stats) {
    for (const option of team[i].alternatives) {
      trial[i] = option;
      const next = option.stats[masks[i]];
      if (i === 4) {
        const value = grade(view, acc, next, 5);
        if (value > score) { score = value; best = trial.slice(); }
        if (ranked) ranked.push({ team: trial.slice(), score: value });
      } else {
        const sums = { ...acc };
        add(sums, next);
        visit(i + 1, sums);
      }
    }
  }
  visit(0, total([]));
  return { team: best, score };
}

const noNoise = () => 0;

function prepare(input: SearchInput, catalog: Catalog, stop: () => boolean) {
  if (input.preset.kind !== 'DEFENCE' || stop()) return;
  const unified = examUsesSupport(input.preset);
  const excluded = new Set(input.excludedSupportNames);
  const guests = unified ? input.supports.filter(c => !excluded.has(c.name)) : [];
  if (input.roster.length < (unified ? 4 : 5) || (unified && !guests.length)) return;
  const ids = challengeVariants(input)[0];
  const e = scenario(input, ids);
  const canFinish = createCompletionCheck(input, catalog, input.roster, guests);
  const people = new Map<string, number>();
  for (const raw of input.roster.concat(guests)) {
    const name = catalog[raw.name].chara;
    if (!people.has(name)) people.set(name, people.size);
  }
  const parsed = new Map<string, ParsedBuff[]>();
  let index = 0;
  const byName = [new Map<string, Choice[]>(), new Map<string, Choice[]>()];
  function pool(roster: SearchInput['roster'], support: boolean) {
    const group: Choice[] = [];
    const seen = new Set<string>();
    for (const card of roster) {
      if (stop()) break;
      if (seen.has(card.name)) continue;
      seen.add(card.name);
      const raw = catalog[card.name];
      let buffs = parsed.get(card.name);
      if (!buffs) { buffs = parseMagicBuffsFromEtc(raw, { allowM3: true }); parsed.set(card.name, buffs); }
      const options = choices(cardVariants(card, raw.rare, support), raw, index++, people, buffs, e);
      byName[Number(support)].set(card.name, options);
      for (const o of options) {
        const active = o.stats[o.stats.length - 1], none = o.stats[0];
        o.potential = .10 * (active.hp - none.hp + active.recovery - none.recovery + .28 * (active.damage - none.damage));
        group.push(o);
      }
    }
    return group;
  }
  const own = pool(input.roster, false), support = pool(guests, true);
  if (stop()) return;
  if (!own.length) return;
  // If even the most favourable matching leaves more than 80k of
  // incoming damage, hitting the turn-five KO is especially valuable.
  const stress = Math.min(1, Math.max(0, (e.unavoidable * 8 - 55) / 25));
  const profiles: View[] = [
    { target: e.goal * 1.18, sustain: .77, block: .48, power: .52 + stress * .36, overkill: .22, spare: .70, risk: .54 + stress * .46 },
    { target: e.goal * 1.11, sustain: .91, block: .78, power: .58, overkill: .16, spare: .86, risk: .85 },
    { target: e.goal * 1.24, sustain: .93, block: .90, power: .56, overkill: .15, spare: .50, risk: 1 },
    // A full five-turn survival also scores if there is no KO.
    { target: e.goal, sustain: 1, block: 1, power: .05 / .19, overkill: 0, spare: 0, risk: .74, endure: true },
  ];
  // A five-turn survival strategy needs enough base HP to absorb the
  // incoming attacks after mitigation. In very young inventories, divert
  // that budget toward a quicker KO and reliable healing instead.
  const bulk = (cards: Map<string, Choice[]>, n: number) => [...cards.values()]
    .map(options => options[0].stats[0].hp).sort((a, b) => b - a).slice(0, n).reduce((s, x) => s + x, 0);
  const hp = bulk(byName[0], unified ? 4 : 5) + bulk(byName[1], unified ? 1 : 0);
  if (e.unavoidable * 8 > hp * 1.30) {
    profiles[1] = { ...profiles[1], target: e.goal * 1.20, sustain: 1.05, block: .30, power: .73 };
    profiles[3] = { ...profiles[1], target: e.goal * 1.14, sustain: 1.27, block: .27, power: .90 };
  }
  return { catalog, unified, ids, own, support, profiles, canFinish, byName };
}

// Workers receive a fresh, read-only input per search. Share the activation
// table between the generator and local moves, without retaining old runs.
type Prepared = NonNullable<ReturnType<typeof prepare>>;
const tables = new WeakMap<SearchInput, Prepared>();
function table(input: SearchInput, catalog: Catalog, stop: () => boolean) {
  if (stop()) return;
  const cached = tables.get(input);
  if (cached?.catalog === catalog) return cached;
  const ready = prepare(input, catalog, stop);
  if (ready) tables.set(input, ready);
  return ready;
}

function loadoutKey(team: Choice[]) {
  return team.map(c => c.index + '/' + c.card.selectedMagic.join('')).join(',');
}

/** Additional defensive proposals for simulator screening. The two lanes
 * use independent damage margins and start the search from opposite roles.
 * Only roster properties and public exam conditions affect the profiles. */
export function* defenceProposals(
  input: SearchInput, catalog: Catalog, nonce: string, stop: () => boolean, lane: number,
): Generator<Candidate> {
  const ready = table(input, catalog, stop);
  if (!ready) return;
  const { unified, ids, own, support, profiles, canFinish } = ready;
  const rng = formationRandom(nonce + '/df/' + lane);
  const seen = new Set<string>();
  for (let round = 0; round < 12 && !stop(); round++) {
    // Keep the two lanes on complementary objectives after the initial
    // beams. Swapping the same objectives later would regenerate many teams.
    const base = profiles[(round % 2) * 2 + lane % 2];
    const view = round < 2 ? base : { ...base,
      target: base.target * (.95 + .1 * rng()), sustain: base.sustain * (.80 + .40 * rng()),
      block: base.block * (.65 + .70 * rng()), risk: base.risk * (.8 + .4 * rng()),
      overkill: base.overkill * (.4 + 1.2 * rng()),
    };
    const guestAt = unified ? (round === 0 ? 4 - lane * 3 : Math.floor(rng() * 5)) : -1;
    const width = round === 0 ? 16 : 32;
    const noise = round < 2 ? noNoise : () => (rng() - .5) * (3 + round * .7);
    let beam: Row[] = [{ team: [], score: 0 }];
    for (let i = 0; i < 5; i++) {
      const next: Row[] = [];
      for (const row of beam) {
        if (stop()) return;
        next.push(...expand(row.team, i === guestAt ? support : own, view, i === 0 ? width : 8, canFinish, noise));
      }
      beam = prune(next, width);
    }
    if (!beam.length) return;
    const ranked: Row[] = [];
    for (let i = 0; i < beam.length; i++) {
      if (stop()) return;
      const start = equip(beam[i].team, view);
      ranked.push(start);
      if (i >= 8) continue;
      // Revisit each identity after the last buddy and support are known.
      let current = start;
      for (const option of start.team) {
        if (stop()) return;
        const fixed = current.team.filter(c => c.index !== option.index);
        const move = expand(fixed, option.card.support ? support : own, view, 1, canFinish, noNoise)[0];
        if (move && move.score > current.score) current = move;
      }
      if (current !== start) ranked.push(equip(current.team, view));
    }
    let offered = 0;
    const queue = prune(ranked, ranked.length);
    while (queue.length) {
      const { team, score } = queue.shift()!;
      if (stop()) return;
      team.sort((a, b) => a.index - b.index);
      const key = loadoutKey(team);
      if (seen.has(key)) continue;
      seen.add(key);
      const cards = team.map(c => c.card);
      if (!candidateSatisfiesConstraints(input, { cards }, catalog)) continue;
      yield withPolicy({ cards, challengeIds: ids, policy: 'effects-score', cost: 0, estimate: score, id: '' }, 'effects-score');
      if (++offered === 10) break;
      // Leave time-to-first unaffected. Before committing the remaining
      // opening batch, revisit each slot with joint equipment search.
      if (round === 0 && offered === 1) {
        for (let slot = 0; slot < team.length; slot++) {
          if (stop()) return;
          const alternative = exchanges(team, slot, ready, view, stop).tuned[0];
          if (alternative) queue.push(alternative);
        }
        const unique = prune(queue, queue.length);
        queue.splice(0, queue.length, ...unique);
      }
    }
  }
}

function sameCard(a: SearchCard, b: SearchCard) {
  return a.level === b.level && a.totsu === b.totsu &&
    a.magicLevels.every((v, i) => v === b.magicLevels[i]) &&
    a.buddyLevels.every((v, i) => v === b.buddyLevels[i]) &&
    a.selectedMagic.every(m => b.selectedMagic.includes(m));
}

interface Fixed {
  cards: Choice[];
  stats: Stats;
  edits: number;
}

// Once the replacement character is known, all four other buddy/DUO
// masks are fixed. Different replacement characters often have exactly
// the same effect on the four cards. Reuse their <= 3^4 spell choices.
function companionLayouts(fixed: Choice[]) {
  const cache = new Map<number, Fixed[]>();
  const masks = fixed.map(c => mask(c, fixed));
  return (person: number) => {
    let code = 0;
    for (let i = 0; i < fixed.length; i++) {
      // Each card has at most three buddy bits and one DUO bit.
      code = (code << 4) | masks[i] | fixed[i].links[person];
    }
    const previous = cache.get(code);
    if (previous) return previous;
    const rows: Fixed[] = [];
    const cards: Choice[] = [];
    function visit(index: number, acc: Stats, edits: number) {
      if (index === fixed.length) {
        rows.push({ cards: cards.slice(), stats: acc, edits });
        return;
      }
      const card = fixed[index];
      const bits = masks[index] | card.links[person];
      for (const option of card.alternatives) {
        cards[index] = option;
        const next = { ...acc };
        add(next, option.stats[bits]);
        visit(index + 1, next, edits + Number(option !== card));
      }
    }
    visit(0, total([]), 0);
    cache.set(code, rows);
    return rows;
  };
}

const descending = (a: Row, b: Row) => b.score - a.score;

// Search every legal replacement AND loadout against the proxy. In
// particular, an incoming DUO partner can promote spells that looked
// weak on the incumbent. Also keep results with the four prior loadouts
// fixed, since the exact simulator may value them more than the proxy.
function exchanges(team: Choice[], slot: number, ready: Prepared, view: View, stop: () => boolean) {
  const fixed = team.filter((_, i) => i !== slot);
  const used = new Set(team.map(c => c.index));
  const layouts = companionLayouts(fixed);
  const pool = ready.byName[Number(team[slot].card.support)];
  const tuned: Row[] = [], unchanged: Row[] = [];
  let inspected = 0;
  for (const options of pool.values()) {
    if ((inspected++ & 31) === 0 && stop()) break;
    const first = options[0];
    if (used.has(first.index)) continue;
    if (ready.canFinish && !ready.canFinish([...fixed.map(c => c.card), first.card])) continue;
    const combinations = layouts(first.person);
    const active = mask(first, fixed);
    let best = -Infinity, kept = -Infinity;
    let pick = first, keep = first, fit = combinations[0];
    for (const option of options) {
      const incoming = option.stats[active];
      for (let j = 0; j < combinations.length; j++) {
        const allies = combinations[j];
        const value = grade(view, allies.stats, incoming, 5);
        if (value > best) { best = value; pick = option; fit = allies; }
        if (allies.edits === 0 && value > kept) { kept = value; keep = option; }
      }
    }
    const changed = fit.cards.slice();
    changed.splice(slot, 0, pick);
    tuned.push({ team: changed, score: best });
    if (fit.edits > 0) {
      const prior = team.slice();
      prior[slot] = keep;
      unchanged.push({ team: prior, score: kept });
    } else unchanged.push(tuned[tuned.length - 1]);
  }
  return { tuned: tuned.sort(descending), unchanged: unchanged.sort(descending) };
}

function gearChanges(team: Choice[], view: View, round: number) {
  const gear: Row[] = [];
  equip(team, view, gear);
  const edits = (row: Row) => row.team.reduce((n, c, j) => n + Number(team[j] !== c), 0);
  const ranked = gear.sort(descending).filter(r => edits(r) > 0);
  const single = ranked.filter(r => edits(r) === 1);
  const keep = new Set<Row>();
  if (ranked.length) keep.add(ranked[0]);
  if (single.length) {
    keep.add(single[0]);
    const slot = round % 5;
    const next = single.find(r => r.team[slot] !== team[slot]);
    if (next) keep.add(next);
  }
  const pair = ranked.find(r => edits(r) === 2);
  if (pair) keep.add(pair);
  // Another source of near ties is trading the borrowed card's DUO
  // against a utility spell and activating an owned DUO instead. Keep
  // these exchanges represented even when single edits rank higher.
  const guest = team.findIndex(o => o.card.support);
  if (guest >= 0 && round % 2 === 1) {
    const linked = ranked.filter(r => r.team[guest] !== team[guest] && edits(r) === 2);
    for (const row of linked.slice(0, 2)) keep.add(row);
  }
  for (const row of ranked) {
    if (keep.size >= 4) break;
    keep.add(row);
  }
  return [...keep];
}

/** Re-optimize all magic pairs after a single owned/support exchange.
 * Seed loadouts with different challenges or upgraded cards are left to
 * their native refiners, never silently converted to a different budget. */
export function defenceMoves(input: SearchInput, catalog: Catalog, stop: () => boolean) {
  return (parent: Candidate, round: number): Candidate[] => {
    if (stop() || parent.cards.length !== 5 || parent.cost !== 0) return [];
    const ready = table(input, catalog, stop);
    if (!ready) return [];
    const { ids, profiles, byName, unified } = ready;
    if (ids.length !== parent.challengeIds.length || !ids.every(id => parent.challengeIds.includes(id)) ||
        parent.cards.filter(c => c.support).length !== Number(unified)) return [];
    const team: Choice[] = [];
    for (const card of parent.cards) {
      const option = byName[Number(card.support)].get(card.name)?.find(o => sameCard(o.card, card));
      if (!option || team.some(c => c.index === option.index)) return [];
      team.push(option);
    }
    const view = profiles[round % profiles.length];
    const results: Candidate[] = [];
    const seen = new Set([loadoutKey(team)]);
    const offer = (row: Row) => {
      const key = loadoutKey(row.team);
      if (seen.has(key)) return;
      seen.add(key);
      const cards = row.team.map(o => o.card);
      if (!candidateSatisfiesConstraints(input, { cards }, catalog)) return;
      results.push(withPolicy({ ...parent, cards, estimate: row.score }, parent.policy));
    };

    for (const row of gearChanges(team, view, round)) offer(row);
    const pool: Row[] = [], preserved: Row[] = [];
    const skip = Math.min(2, Math.max(0, Math.floor((round - 7) / profiles.length)));
    for (let slot = 0; slot < team.length; slot++) {
      if (stop()) return results;
      const { tuned, unchanged } = exchanges(team, slot, ready, view, stop);
      if (!tuned.length) continue;
      const from = Math.min(skip, tuned.length - 1);
      // Keep a path through every slot, including weak supports that
      // unlock stronger buddy/DUO responses in four owned slots.
      offer(tuned[from]);
      if (team[slot].card.support && tuned.length > from + 1) offer(tuned[from + 1]);
      const alternative = unchanged[from];
      if (alternative !== tuned[from]) preserved.push(alternative);
      pool.push(...tuned.slice(from + 1, from + 10));
    }
    for (const row of preserved.sort(descending).slice(0, 2)) offer(row);
    for (const row of pool.sort(descending)) {
      offer(row);
      if (results.length >= 16) break;
    }
    // The session screens its first two fresh moves more thoroughly.
    // Rotate between the best gear-only, owned and guest edits so one
    // kind of change cannot crowd the others out of those extra trials.
    results.sort((a, b) => b.estimate - a.estimate);
    const leaders: (Candidate | undefined)[] = [];
    for (const candidate of results) {
      const delta = candidate.cards.find((c, i) => c.name !== parent.cards[i].name);
      const kind = !delta ? 0 : delta.support ? 2 : 1;
      leaders[kind] ??= candidate;
    }
    const first = leaders.filter((c): c is Candidate => !!c);
    if (first.length) first.push(...first.splice(0, round % first.length));
    return [...new Set([...first, ...results])];
  };
}
