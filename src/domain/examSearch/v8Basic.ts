import { getBuddyStatusForCharacter, getBuddyStatusSummary, type BuddyAttribute } from '@/utils/buddyEffects';
import { atkbuffDict, dmgbuffDict, healContinueDict, healDict, magicDict, recalculateATK, recalculateHP } from '@/utils/calculations';
import { evasionRateByPower } from '@/utils/evasionRates';
import { parseMagicBuffsFromEtc, type ParsedBuff } from '@/utils/buffParser';
import { criticalRatePowerScale, criticalTailMultiplier } from '@/utils/criticalRates';
import type { Catalog } from './candidateGenerator';
import { buildBasicMoves, duoAdjustment } from './v8BasicMoves';
import { createCompletionCheck } from './completion';
import { formationRandom } from './learnedFormation';
import type { Candidate, MagicSlot, PolicyKind, SearchCard, SearchInput } from './types';
import { candidateSatisfiesConstraints, cardVariants, challengeVariants, examUsesSupport, withPlan, withPolicy } from './variants';

// BASIC rewards damage beyond the last HP. Work backwards from the last
// spell, keeping its DUO partner and the previous turn's setup playable.
// These estimates (in thousands) only order proposals. The ordinary simulator
// still decides the actual buffs, damage rolls, visible hands and score.
const beats: Record<string,string> = { 火:'木', 木:'水', 水:'火' };
function describe(input: SearchInput, ids: string[]) {
  const p = input.preset;
  const rules = (p.specialChallenges ?? []).filter(c => ids.includes(c.id)).flatMap(c => c.effects);
  const actions = p.enemies.flatMap(e => e.actions);
  const targetShare = p.enemies.reduce((sum,b)=>sum+(b.actions.length/Math.max(1,actions.length))**2,0);
  const elements = actions.length ? actions.map(a => a.element ?? p.enemyElement) : [p.enemyElement];
  const matchup = new Map(['火','水','木','無'].map(attr => {
    const edges = elements.map(x => beats[attr] === x ? 1 : beats[x] === attr ? -1 : 0);
    const mean = edges.reduce<number>((s,v) => s+v,0) / edges.length;
    return [attr, {mean, best:Math.max(...edges)}];
  }));
  const enemyHp = rules.reduce((hp,r) => r.kind === 'enemyMaxHp' && r.value ? r.value : hp,p.enemyHp);
  const healing = rules.reduce((s,r) => s+(r.kind === 'enemyContinueHeal' ? (r.value ?? 0)*(r.duration ?? 1) : 0),0);
  const freeze = rules.some(r => r.kind === 'playerFreeze' && (r.duration ?? 1) >= 3);
  const earlyReduction = rules.reduce((s,r) => s+(['playerAttackDown','playerDamageDown','enemyEvasion'].includes(r.kind)
    ? (r.value ?? 0)*Math.min(2,r.duration ?? 1)/200 : 0),0);
  const pressure = rules.reduce((s,r) => s+(['enemyAttackUp','enemyDamageUp','playerDamageTakenUp'].includes(r.kind)
    ? (r.value ?? 0)*Math.min(4,r.duration ?? 1)/400 : 0),1);
  const incoming = pressure*actions.reduce((s,a) => s+(a.estimatedDamage || 0),0)/Math.max(1,actions.length)/1000;
  const curse = rules.some(r => r.kind === 'playerCurse');
  // Estimate how much extra damage an opening can fit before the KO.
  // The draw and timing of these actions are unknown to the planner.
  const recover = actions.reduce((sum,a)=>sum+(a.effectKind==='heal' ? a.effectValue ?? 0 :
    a.effectKind==='continueHeal' ? (a.effectValue ?? 0)*Math.min(2,a.duration ?? 1) : 0),0)
    /Math.max(1,actions.length)/1000;
  const mixed = new Set(elements).size>1;
  return { hp:(enemyHp+healing)/1000, freeze, curse, matchup, incoming, recover, targetShare, mixed, early:Math.max(.4,1-earlyReduction),
    tail:Math.min(1,6/Math.max(1,input.attempts)) };
}
type Exam = ReturnType<typeof describe>;
interface Boost {
  atk:number; damage:number; attr?:string; crit:number; protects:boolean; clears:boolean;
  shared:boolean; lasting:boolean; exposure?:'opponent'|'opponentSelected'|'opponentAll';
}
interface Spell {
  m:MagicSlot; attr:BuddyAttribute; base:number; duoBase:number; hits:number;
  edge:number; best:number; boosts:Boost[]; sustain:number;
}
interface Strength {
  baseAtk:number; atk:number; hp:number; crit:number; immune:boolean; damage:number[];
  total:number; bonus:number; sustain:number; duo:boolean;
}
interface Option {
  card:SearchCard; who:number; partner:number; bits:Uint8Array; possible:number;
  spells:Spell[]; strength:Strength[];
}
interface Anchor { a:Option; end:number; rank:number }

function boost(b:ParsedBuff, level:number): Boost {
  const k = '('+b.powerOption+')'+level;
  const target = b.targetType;
  const opponent = target==='opponent' || target==='opponentSelected' || target==='opponentAll' ? target : undefined;
  const damage = b.buffOption === (opponent ? '属性被ダメージUP' : '属性ダメUP') ? dmgbuffDict['属性ダメUP'+k] :
    b.buffOption === (opponent ? '被ダメージUP' : 'ダメージUP') ? dmgbuffDict['ダメUP'+k] : 0;
  return { atk:!opponent && b.buffOption === 'ATKUP' ? Number(atkbuffDict['ATKUP'+k] || 0) : 0,
    damage:Number(damage || 0), attr:b.attributeOption || undefined,
    crit:!opponent && b.buffOption === 'クリティカル' ? (criticalRatePowerScale[b.powerOption] || 0)/100 : 0,
    protects:!opponent && b.buffOption === '凍結無効', clears:!opponent && b.buffOption === 'デバフ解除',
    exposure:damage ? opponent : undefined,
    shared:target === 'allySelected' || target === 'allyAll' || (!!opponent && !!damage),
    lasting:(b.durationTurns ?? 1) >= 2 };
}

// The second lane prices the extra turn a small roster may need. Discount
// recovery for lost draws and overheal, and value partial mitigation in
// units of one incoming attack rather than adding raw effect counts.
function sustain(e:Exam, buffs:ParsedBuff[], text:string, lv:number, atk:number, hp:number) {
  if(!e.incoming)return 0;
  let life = 0, relief = 0;
  for(const b of buffs) {
    const key = '('+b.powerOption+')'+lv;
    if(b.buffOption === '回復')life += atk*(healDict['回復'+key] || 0);
    if(b.buffOption === '継続回復' && !e.freeze)life += 2*hp*(healContinueDict['継続回復'+key] || 0);
    if(b.buffOption === '回避' && !e.freeze)relief += Math.sqrt((evasionRateByPower[b.powerOption] ?? 0)/100);
    if(['ATKDOWN','ダメージDOWN','属性ダメDOWN','被ダメージDOWN','属性被ダメージDOWN','暗闇'].includes(b.buffOption)) {
      const ally = b.targetType === 'allySelected' || b.targetType === 'allyAll';
      relief += (ally ? .3 : .18)*Math.sqrt(b.durationTurns ?? 1);
    }
  }
  const direct = text.replace(/継続回復/g,'').match(/回復\(([^)]+)\)/);
  if(direct && !buffs.some(b => b.buffOption === '回復'))life += atk*(healDict['回復('+direct[1]+')'+lv] || 0);
  return .65*((e.curse ? 0 : life)+e.incoming*relief);
}

// A supporting spell must go first to enable the other card on the same
// turn. A one-turn boost must not be counted again on the following turn.
function hit(e:Exam, s:Strength, spells:Spell[], i:number, duo:boolean, tail:boolean,
  before?:Spell, prep?:Spell, helper?:Spell, beforeOwn=false) {
  const m = spells[i], hits = duo ? 2.4 : m.hits;
  let atk = 0, dmg = 0, critical = 0, immune = s.immune || !e.freeze;
  let protectedSetup = false;
  function apply(source:Spell, shared:boolean, prior:boolean) {
    for(const b of source.boosts) {
      if(shared && !b.shared)continue;
      // A target's increased damage taken benefits the second spell only
      // when that enemy is covered. It is not a personal ATK buff.
      if(b.exposure) {
        const covers = source===m || b.exposure==='opponentAll' || (b.exposure==='opponentSelected' && !prior);
        if((!prior || b.lasting) && (!b.attr || b.attr===m.attr))
          dmg += b.damage*(covers ? 1 : tail ? Math.sqrt(e.targetShare) : e.targetShare);
        continue;
      }
      if(b.clears || (b.protects && (!prior || b.lasting)))immune = true;
      if(prior && b.protects)protectedSetup = true;
      if((!immune && !(prior && protectedSetup)) || (prior && !b.lasting))continue;
      atk += b.atk;
      if(!b.attr || b.attr === m.attr)dmg += b.damage;
      critical += b.crit;
    }
  }
  if(helper)apply(helper,true,true);
  if(prep)apply(prep,false,true);
  if(before)apply(before,!beforeOwn,false);
  apply(m,false,false);
  const p = Math.min(1,s.crit+critical);
  const scale = tail && p ? criticalTailMultiplier(p,hits === 2.4 ? 3 : hits === 1.8 ? 2 : 1,e.tail) : 1+.25*p;
  const ratio = (duo ? m.duoBase : m.base)+s.damage[i]+dmg;
  return (s.atk+s.baseAtk*atk)*ratio*hits*(1+.5*(tail ? m.best : m.edge))*scale;
}

function options(input:SearchInput, catalog:Catalog, guests:SearchInput['roster'], e:Exam, stop:()=>boolean) {
  const chars = new Map([...new Set<string>(Object.values(catalog).map(c => c.chara))].map((v,i) => [v,i]));
  const own:Option[] = [], borrowed:Option[] = [];
  const parsed = new Map<string,ParsedBuff[]>();
  for(const support of [false,true])for(const c of support ? guests : input.roster) {
    if(stop())return [];
    const raw = catalog[c.name], who = chars.get(raw.chara)!;
    const atk = recalculateATK(raw,c.level,c.totsu === 4)/1000;
    const hp = recalculateHP(raw,c.level,c.totsu === 4)/1000;
    const buffs = parsed.get(c.name) ?? parseMagicBuffsFromEtc(raw,{allowM3:true});
    parsed.set(c.name,buffs);
    const buddyBits = new Uint8Array(chars.size), links = [];
    for(let k=1;k<=3;k++) {
      const target = chars.get(raw['buddy'+k+'c']);
      if(target == null)continue;
      const status = getBuddyStatusForCharacter(raw,k,{totsu:c.totsu,isActive:true});
      buddyBits[target] |= 1<<links.length;
      const power = status.match(/クリティカル\(([^)]+)\)/)?.[1] ?? '';
      links.push({...getBuddyStatusSummary(status,c.buddyLevels[k-1]),immune:status.includes('凍結無効'),
        chance:(criticalRatePowerScale[power] || 0)/100});
    }
    const magic = new Map<number,Spell>();
    function spell(m:MagicSlot):Spell {
      const old = magic.get(m);
      if(old)return old;
      const attr = raw['magic'+m+'atr'] as BuddyAttribute, lv = c.magicLevels[m-1];
      const power = String(raw['magic'+m+'pow'] ?? ''), scale = attr === '無' ? 1.1 : 1;
      const match = e.matchup.get(attr);
      const active = buffs.filter(b => b.magicOption === 'M'+m);
      const result = {m,attr,base:scale*(magicDict[power+'Lv'+lv] ?? 1),
        duoBase:scale*(magicDict['デュオ魔法Lv'+lv] ?? 1),hits:power.includes('3連') ? 2.4 : power.includes('連') ? 1.8 : 1,
        edge:match?.mean ?? 0,best:match?.best ?? 0,
        sustain:sustain(e,active,String(raw['magic'+m+'heal'] ?? ''),lv,atk,hp),
        boosts:active.map(b => boost(b,lv))};
      magic.set(m,result);
      return result;
    }
    for(const card of cardVariants(c,raw.rare,support)) {
      const spells = card.selectedMagic.map(spell);
      const partner = raw.rare === 'SSR' && card.selectedMagic.includes(2) && c.magicLevels[1]>=5
        ? chars.get(raw.duo) ?? -1 : -1;
      const bits = buddyBits.slice(), duo = partner<0 ? 0 : 1<<links.length;
      if(duo)bits[partner] |= duo;
      const strength:Strength[] = [];
      for(let mask=0;mask<(1<<links.length)+duo;mask++) {
        const s:Strength = {baseAtk:atk,atk,hp,damage:[0,0],crit:0,immune:false,total:0,bonus:0,sustain:0,duo:!!(mask&duo)};
        for(let k=0;k<links.length;k++)if(mask & (1<<k)) {
          const b = links[k];
          s.atk += b.atkRate*atk;
          s.hp += b.hpRate*hp;
          if(!e.curse)s.sustain += 2*hp*b.continueHealRate;
          s.immune ||= b.immune;
          s.crit += b.chance;
          for(let i=0;i<2;i++)s.damage[i] += b.damageRate+(b.attributeDamageRates[spells[i].attr] ?? 0);
        }
        for(let i=0;i<2;i++) {
          s.total += hit(e,s,spells,i,!!(mask&duo) && spells[i].m === 2,false);
          s.bonus += 1.5*spells[i].edge;
          s.sustain += spells[i].sustain;
        }
        if(mask&duo)s.bonus += 3;
        strength.push(s);
      }
      (support ? borrowed : own).push({card,who,partner,bits,possible:0,spells,strength});
    }
  }
  const ownNames = new Set(own.map(a => a.who)), allNames = new Set([...ownNames,...borrowed.map(a => a.who)]);
  for(const a of [...own,...borrowed])for(const i of a.card.support ? ownNames : allNames)a.possible |= a.bits[i];
  return [own,borrowed];
}

export interface BasicSpace {
  e:Exam;
  own:Option[];
  borrowed:Option[];
  guests:SearchInput['roster'];
  hit:typeof hit;
}

// A V7 session supplies one immutable scoped input to its generator and
// local moves. Share only static profiles, never battle results or seeds.
const profiles = new WeakMap<SearchInput,{catalog:Catalog; challenges:string; space:BasicSpace}>();
export function basicSpace(input:SearchInput, catalog:Catalog, stop:()=>boolean, ids:string[]):BasicSpace|undefined {
  if(stop())return;
  const previous = profiles.get(input), challenges = JSON.stringify(ids);
  if(previous?.catalog===catalog && previous.challenges===challenges)return previous.space;
  const unified = examUsesSupport(input.preset), excluded = new Set(input.excludedSupportNames);
  const guests = unified ? input.supports.filter(c => !excluded.has(c.name)) : [];
  if(input.roster.length<(unified ? 4 : 5) || (unified && !guests.length))return;
  const e = describe(input,ids);
  const [own,borrowed] = options(input,catalog,guests,e,stop);
  if(!own || stop())return;
  const space = {e,own,borrowed,guests,hit};
  profiles.set(input,{catalog,challenges,space});
  return space;
}

export function basicMoves(input:SearchInput, catalog:Catalog, stop:()=>boolean) {
  return buildBasicMoves(input,catalog,stop,ids=>basicSpace(input,catalog,stop,ids));
}

function maskOf(a:Option, team:Option[]) {
  let value = 0;
  for(const b of team)if(a!==b)value |= a.bits[b.who];
  return value;
}
function isDuo(a:Option, i:number, other:Option) {
  return a.partner === other.who && a.spells[i].m === 2;
}
function anchors(e:Exam, pool:Option[], paired:boolean):Anchor[] {
  const rows = new Map<string,Anchor>();
  for(const a of pool) {
    const s = a.strength[a.possible];
    for(let end=0;end<2;end++) {
      const m = a.spells[end], prep = a.spells[1-end];
      const duo = m.m === 2 && a.partner >= 0 && !!a.bits[a.partner] && !!(a.bits[a.partner]&a.possible);
      const damage = hit(e,s,a.spells,end,duo,true,undefined,prep);
      // A selected-ally immunity may rescue the setup, but it also consumes
      // a real hand slot. Keep these anchors and verify the pair below.
      const rescued = !e.freeze || s.immune ? damage :
        hit(e,{...s,immune:true},a.spells,end,duo,true,undefined,prep);
      const rank = damage+(paired ? .97 : .75)*(rescued-damage)+3*Number(duo)
        +1.5*m.best+(paired ? 2.5 : 4)*prep.edge+(paired ? .36 : .25)*s.total+.09*s.hp
        +(paired ? .16 : .32)*a.strength[0].total;
      const prior = rows.get(a.card.name);
      if(!prior || rank>prior.rank)rows.set(a.card.name,{a,end,rank});
    }
  }
  return [...rows.values()].sort((a,b) => b.rank-a.rank);
}

// Keep the two cards that can buff the last spell separate. The first must
// pair with the closer. The second gets the previous turn's setup slot.
function assemble(e:Exam, anchor:Anchor, own:Option[], guests:Option[], style:number, random:()=>number,
  canFinish:ReturnType<typeof createCompletionCheck>, stop:()=>boolean, mutual=false) {
  const {a,end} = anchor, prep = a.spells[1-end];
  const team = [a], all = guests.length ? [...own,...guests] : own;
  const paired = style%2 === 1;
  const variance = style<2 ? 0 : Math.min(5,style*.65);
  const life = (s:Strength) => s.hp+(paired ? s.sustain : 0);
  const utility = (s:Strength) => s.bonus*(paired ? 1.3 : 1) + s.total*(paired ? .32 : .54)
    + life(s)*(e.incoming ? (paired ? .45 : .38) : .04);
  let before = 0, helper = 0;
  for(let slot=1;slot<5;slot++) {
    const hasGuest = team.some(b => b.card.support);
    const pool = hasGuest ? own : slot === 4 && guests.length ? guests : all;
    const masks = team.map(t => maskOf(t,team)), base = team.map((t,k) => utility(t.strength[masks[k]]));
    const first = team[1]?.spells[before], prior = team[2]?.spells[helper];
    const endDamage = (mask:number,partner:Option,s?:Spell,h?:Spell) =>
      hit(e,a.strength[mask],a.spells,end,isDuo(a,end,partner),true,s,prep,h);
    const values = a.strength.map((_,mask) => slot === 1 ? 0 : endDamage(mask,team[1],first,prior));
    let high = -Infinity, pick:Option|undefined, cast = 0;
    for(let i=0;i<pool.length;i++) {
      if(!(i%128) && stop())return;
      const t = pool[i];
      if(mutual && slot===1 && (a.partner!==t.who || t.partner!==a.who))continue;
      if(!t.card.support && team.some(y => !y.card.support && t.card.name === y.card.name))continue;
      const m = maskOf(t,team), s = t.strength[m];
      let score = utility(s)+.24*(utility(t.strength[t.possible])-utility(s));
      for(let k=0;k<team.length;k++) {
        const other = team[k], m2 = masks[k]|other.bits[t.who];
        if(m2 !== masks[k])score += utility(other.strength[m2])-base[k];
      }
      const mask = masks[0]|a.bits[t.who];
      let bestSpell = 0;
      if(slot<=2) {
        let best = -Infinity;
        for(let j=0;j<2;j++) {
          const spell = t.spells[j];
          const current = slot === 1 ? endDamage(mask,t,spell) : endDamage(mask,team[1],first,spell);
          // The partner's M2 cannot both feed a different DUO and go
          // immediately before our finisher.
          const turns = Number(isDuo(t,j,a)) + Number(isDuo(a,slot === 1 ? end : 1-end,t));
          const value = current+turns*(paired ? 3 : 1.8)+spell.edge;
          if(value>best) { best = value; bestSpell = j; }
        }
        score += best;
      } else score += values[mask];
      score += variance*random();
      if(score<=high || (canFinish && !canFinish([...team,t].map(b => b.card))))continue;
      high = score;
      pick = t;
      cast = bestSpell;
    }
    if(!pick)return;
    if(slot === 1)before = cast;
    if(slot === 2)helper = cast;
    team.push(pick);
  }
  // Completing every DUO is a poor trade on a weak roster if even the
  // tenth spell cannot KO. After all links are known, revisit each slot
  // against team-level damage and survival deficits instead of its own rank.
  const pressure = (a:Option) => e.incoming*(1.58-.4*(a.spells[0].edge+a.spells[1].edge));
  for(let pass=0;pass<(style<4 ? 2 : 1);pass++)for(let slot=4;slot>=1;slot--) {
    const pool = team[slot].card.support ? guests : own;
    const rest = team.filter((_,i) => i!==slot);
    const fixed = rest.map(b => maskOf(b,rest));
    let high = -Infinity, pick = team[slot];
    for(let i=0;i<pool.length;i++) {
      if(!(i%128) && stop())return;
      const t = pool[i];
      if(mutual && slot===1 && (a.partner!==t.who || t.partner!==a.who))continue;
      if(!t.card.support && rest.some(y => !y.card.support && t.card.name === y.card.name))continue;
      const s = t.strength[maskOf(t,rest)];
      let total = s.total, bonus = s.bonus, margin = life(s)-pressure(t);
      for(let k=0;k<rest.length;k++) {
        const b = rest[k], r = b.strength[fixed[k]|b.bits[t.who]];
        total += r.total;
        bonus += r.bonus;
        margin += life(r)-pressure(b);
      }
      const partner = slot === 1 ? t : team[1], assistant = slot === 2 ? t : team[2];
      const active = a.strength[fixed[0]|a.bits[t.who]], isPaired = isDuo(a,end,partner);
      const ordinary = hit(e,active,a.spells,end,isPaired,false);
      const peak = hit(e,active,a.spells,end,isPaired,true,partner.spells[before],prep,assistant.spells[helper]);
      const available = (total-ordinary)*(.48+.44*e.early);
      const deficit = Math.max(0,e.hp*(paired ? 1 : 1.13)-available);
      if(paired) {
        team[slot] = t;
        bonus += duoAdjustment(team);
      }
      const score = peak+(paired ? 1.3 : .85)*bonus+.055*total+Math.min(0,margin)*(paired ? 1.5 : 1.8)
        - deficit*(paired ? 1.28 : 1.4)+random()*variance;
      if(score<=high || (canFinish && !canFinish([...rest,t].map(b => b.card))))continue;
      high = score;
      pick = t;
    }
    team[slot] = pick;
  }
  return team;
}

// Enumerate the remaining three disjoint pairs. Once a setup pair and a
// closer are fixed there are only 15 matchings, with one, two or three of
// the opening pairs used for a turn 3, 4 or 5 finish.
function schedule(e:Exam, team:Option[], end:number) {
  const sorted = team.slice().sort((a,b) => Number(a.card.support)-Number(b.card.support));
  const state = team.map(a => a.strength[maskOf(a,team)]);
  // Recovery informed the roster choice, but the opening may omit those
  // spells or draw them too late. Use initial HP for turn selection.
  const health = state.reduce((sum,s) => sum+s.hp,0);
  const ids = team.flatMap(a => a.spells.map(s => sorted.indexOf(a)+'-M'+s.m));
  const owner = (i:number) => team[i>>1];
  const magic = (i:number) => owner(i).spells[i&1];
  const duo = (i:number,j:number) => isDuo(owner(i),i&1,owner(j));
  const estimate = (i:number,j:number,second:boolean) =>
    hit(e,state[i>>1],owner(i).spells,i&1,duo(i,j),false,second ? magic(j) : undefined,undefined,undefined,owner(i)===owner(j));
  function pair(i:number,j:number) {
    const edge = magic(i).edge+magic(j).edge;
    const first = estimate(i,j,false);
    // Two moves, each worth .5 for neutral, +1.5/-1.5 for advantage/
    // disadvantage and -.0045 per move, plus 3 for each activated DUO.
    return {i,j,first,damage:first+estimate(j,i,true),edge,
      bonus:.991+1.5*edge+3*(Number(duo(i,j))+Number(duo(j,i)))};
  }
  type Pair = ReturnType<typeof pair>;
  const pairs = ids.map((_,i) => ids.map((_,j) => pair(i,j)));
  let high = -Infinity, best:Pair[] = [];
  for(let partner=2;partner<10;partner++)for(let helper=2;helper<10;helper++) {
    if(partner === helper)continue;
    if(partner>3 && !duo(end,partner) && !magic(partner).boosts.some(b => b.shared))continue;
    const last = pairs[partner][end], setup = pairs[helper][1-end];
    const burst = hit(e,state[0],team[0].spells,end,duo(end,partner),true,magic(partner),magic(1-end),magic(helper));
    const open = ids.map((_,i) => i).filter(i => i>=2 && i !== partner && i !== helper);
    const turns:Pair[] = [];
    function consider(n:number,damage:number,bonus:number,edge:number) {
      const turn = n+2;
      const prior = damage+(n===1 ? e.early : 1)*setup.damage+last.first;
      const offset = prior-e.hp;
      // Spells have stochastic damage and enemy actions. Prefer landing a
      // little below the KO threshold, with room for the last attack.
      const miss = Math.max(0,-offset-.04*e.hp)+.6*Math.max(0,offset-.055*e.hp);
      const pressure = e.incoming*(2*turn-1-.5*(edge+setup.edge+last.edge));
      // Normalize the simulator's .144, .138, .132, .126, .120 by .150.
      const score = (e.hp+burst+bonus+setup.bonus+last.bonus-miss)*(1-.04*turn)
        - Math.max(0,pressure-health)*.6;
      if(score>high) {
        high = score;
        best = [...turns,setup,last];
      }
    }
    function match(bits:number,damage:number,bonus:number,edge:number) {
      for(let x=5;x>0;x--)if(bits&(1<<x)) {
        bits ^= 1<<x;
        for(let y=0;y<x;y++)if(bits&(1<<y)) {
          const i = open[x], j = open[y];
          const p = pairs[i][j].damage >= pairs[j][i].damage ? pairs[i][j] : pairs[j][i];
          turns.push(p);
          const d = damage+p.damage*(turns.length<=2 ? e.early : 1);
          consider(turns.length,d,bonus+p.bonus,edge+p.edge);
          match(bits^(1<<y),d,bonus+p.bonus,edge+p.edge);
          turns.pop();
        }
      }
    }
    match(63,0,0,0);
  }
  const plan = best.map(({i,j}):[string,string] => [ids[i],ids[j]]);
  return {cards:sorted.map(a => a.card),plan,estimate:high};
}

export function* basicProposals(input:SearchInput, catalog:Catalog, nonce:string, stop:()=>boolean,
  lane:number):Generator<Candidate> {
  if(input.preset.kind !== 'BASIC' || stop())return;
  const challengeIds = challengeVariants(input)[0];
  const space = basicSpace(input,catalog,stop,challengeIds);
  if(!space)return;
  const {e,own,borrowed,guests} = space;
  const paired = lane%2 === 1;
  const canFinish = createCompletionCheck(input,catalog,input.roster,guests);
  const rows = [...anchors(e,own,paired),...anchors(e,borrowed,paired)].sort((a,b) => b.rank-a.rank);
  const useful:Anchor[] = [], mutual:Anchor[] = [];
  const edges = (pool:Option[])=>new Set(pool.filter(o=>o.partner>=0).map(o=>o.who+'/'+o.partner));
  const regular = paired ? edges(own) : undefined, support = paired ? edges(borrowed) : undefined;
  for(const row of rows) {
    if(stop())return;
    const {a,end} = row;
    if(canFinish && !canFinish([a.card]))continue;
    if(useful.length<16)useful.push(row);
    if(paired && a.spells[end].m===2 && a.partner>=0) {
      const reverse = a.partner+'/'+a.who;
      if(regular?.has(reverse) || (!a.card.support && support?.has(reverse)))mutual.push(row);
    }
    if(useful.length===16 && (!paired || mutual.length>=8))break;
  }
  if(!useful.length)return;
  const random = formationRandom(nonce+'/basic/'+lane);
  const seen = new Set<string>(), pending:Candidate[] = [], first:Candidate[] = [];
  const width = Math.min(paired ? 7 : 5,useful.length);
  for(let i=0;i<80 && !stop();i++) {
    const style = 2*Math.floor(i/width)+Number(paired);
    const lock = mutual.length>0 && (i%width)%2===1;
    const row = lock ? mutual[Math.floor(i/2)%mutual.length]
      : useful[i%width === 0 ? 0 : i<width ? i : Math.floor(random()**2*useful.length)];
    const team = assemble(e,row,own,borrowed,style,random,canFinish,stop,lock);
    if(stop())return;
    if(!team)continue;
    const {cards,plan,estimate} = schedule(e,team,row.end);
    if(!plan.length || !candidateSatisfiesConstraints(input,{cards},catalog))continue;
    const policy:PolicyKind = plan.length === 3 ? 'effects-finish-3' : plan.length === 4 ? 'effects-finish-4' : 'effects-finish-5';
    const base = withPolicy({id:'',challengeIds,cards,cost:0,estimate,policy},policy);
    const ordered = withPlan(base,plan,'flexible');
    const adaptive = withPolicy(base,paired ? (i<width ? 'effects-tail' : 'effects-score') : 'learned-hand-v3');
    // One worker streams a planned finish immediately. A second worker can
    // compare a small batch by plan value, then try adaptive play first.
    const [primary,secondary] = paired ? [adaptive,ordered] : [ordered,adaptive];
    if(!seen.has(primary.id)) {
      seen.add(primary.id);
      if(paired)first.push(primary);
      else yield primary;
    }
    for(const c of [secondary,base])if(!seen.has(c.id)) { pending.push(c); seen.add(c.id); }
    if(i%width === width-1) {
      first.sort((a,b) => b.estimate-a.estimate);
      pending.sort((a,b) => b.estimate-a.estimate);
      for(const queue of [first,pending])while(queue.length && !stop())yield queue.shift()!;
    }
  }
  for(const queue of [first,pending])while(queue.length && !stop())yield queue.shift()!;
}
