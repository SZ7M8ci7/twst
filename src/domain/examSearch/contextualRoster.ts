import characters from '@/assets/characters_info.json';
import { getBuddyStatusForCharacter, getBuddyStatusSummary } from '@/utils/buddyEffects';
import { parseMagicBuffsFromEtc } from '@/utils/buffParser';
import { magicDict, recalculateATK, recalculateHP } from '@/utils/calculations';
import { criticalRatePowerScale } from '@/utils/criticalRates';
import { evasionRateByPower } from '@/utils/evasionRates';
import { buildConstrainedEnemyActionDeck } from '@/utils/enemyActionDeck';
import type { ExamPresetDefinition, ExamSpecialChallengeEffect } from '@/utils/examPresets';
import { formationFeatures, formationRandom, formationSpace, type FormationWeights } from './learnedFormation';
import { candidateSatisfiesConstraints, cardVariants, examUsesSupport, upgradeCost, upgradeTargets } from './variants';
import { additionalLevelCost } from './levelAllocation';
import type { Catalog } from './candidateGenerator';
import type { Candidate, RosterCard, SearchCard, SearchInput } from './types';

export const contextualFeatures = [
  ...formationFeatures, 'ruleDamage', 'earlyRuleDamage', 'incomingDamage', 'earlyIncomingDamage',
  'damageToEnemyHp', 'hpAgainstIncoming', 'curseExposure', 'freezeExposure', 'survivalEffects',
  'burnHpAtRisk', 'enemyGutsFollowUp', 'buffRemovalExposure', 'availableEnemyHealingToBlock',
  'availableDuoPartner', 'availableBuddyPartner', 'availableReverseDuo', 'availableReverseBuddy',
];

const dorms = new Map(characters.map(c => [c.name_ja, c.dorm]));
const affinity = (a: string, b: string) => {
  const beats: Record<string, string> = { 火: '木', 水: '火', 木: '水' };
  return beats[a] === b ? 1.5 : beats[b] === a ? 0.5 : 1;
};

// Public-action forecast. Keep initial challenge duration and its target in each
// spell's estimate. A fixed action occupies its own draw; other draws use the
// remaining public pool. These are estimates for ranking, not simulated battles.
function examForecast(p: ExamPresetDefinition, ids: string[]) {
  const turns = p.kind === 'ATTACK' ? 10 : 5;
  const all = p.enemies.flatMap(e => e.actions).filter(a => a.estimatedDamage > 0 || a.keepInDeckWhenDamageZero || (a.effectKind && a.effectKind !== 'none'));
  const identified = all.map((a,i)=>({...a,identity:String(i)}));
  const rng=formationRandom('public-action-forecast');
  const decks=Array.from({length:8},()=>buildConstrainedEnemyActionDeck(identified,rng)).filter(d=>d!==null);
  const firstDraws=Array.from({length:10},(_,i)=>decks.length?decks.flatMap(d=>d?.[i]?[d[i]]:[]):all);
  const shuffledFirst=decks.length?decks.flatMap(d=>d??[]):all;
  const draws=Array.from({length:turns*2},(_,i)=>i<10?firstDraws[i]:shuffledFirst);
  const effects = (p.specialChallenges ?? []).filter(c => ids.includes(c.id)).flatMap(c => c.effects);
  const hp = effects.reduce((v, e) => e.kind === 'enemyMaxHp' && e.value ? e.value : v, p.enemyHp);
  let healing = effects.reduce((v,e) => v + (e.kind === 'enemyContinueHeal' ? (e.value ?? 0) * Math.min(e.duration ?? 1, turns) : 0), 0);
  const timed=Array.from({length:turns},()=>[] as {a:typeof all[number];probability:number}[]);
  draws.forEach((pool,i)=>{
    const start=Math.floor(i/2);
    for(const a of pool) {
      const duration=Math.max(1,a.duration??1), probability=1/pool.length;
      if(a.effectKind==='heal'||a.effectKind==='continueHeal')
        healing+=(a.effectValue??0)*probability*(a.effectKind==='heal'?1:Math.min(turns-start,duration));
      if(!a.effectKind||a.effectKind==='none')continue;
      for(let t=start;t<Math.min(turns,start+duration);t++)timed[t].push({a,probability});
    }
  });
  const cache = new Map<string, number[]>();
  function forecast(dorm: string, attr: string) {
    const key = dorm+'|'+attr;
    const cached = cache.get(key);
    if (cached) return cached;
    const targets = (e: ExamSpecialChallengeEffect) => !e.dorm || (e.dormMode === 'exclude' ? e.dorm !== dorm : e.dorm === dorm);
    const applicable = effects.filter(targets);
    const mean = [0,0,0,0,0,0,0,0,0];
    for (let turn=1; turn<=turns; turn++) {
      const active = applicable.filter(e => turn <= (e.duration ?? 1));
      const rate = (name: ExamSpecialChallengeEffect['kind'], fallback: number, element?: string) =>
        active.filter(e => e.kind === name && (!e.attribute || e.attribute === element))
          .reduce((v,e) => v + (e.value ?? fallback)/100, 0);
      let offense = Math.max(0,1-rate('playerAttackDown',20,attr)) * Math.max(0,1-rate('playerDamageDown',5,attr));
      offense *= Math.max(0,1-rate('enemyDamageReduction',8.75,attr)) * Math.max(0,1-rate('enemyEvasion',14.8));
      offense *= Math.max(0,1-rate('playerBlind',21.6));
      if (active.some(e=>e.kind==='enemyDamageNull' && (!e.attribute || e.attribute===attr))) offense=0;
      let out=0, inc=0, curse=Number(active.some(e=>e.kind==='playerCurse')), freeze=Number(active.some(e=>e.kind==='playerFreeze'));
      let burn=rate('playerBurn',16), guts=0, removal=0, attackUp=0, damageUp=0, block=0;
      for(const {a,probability} of timed[turn-1]){
        const side=a.effectTarget;
        const target=side==='相手全体'||side==='味方全体'?1:side==='相手選択'?2/5:
          side==='相手'||['burn','curse','freeze','blind','atkDown','damageDown','buffRemoval'].includes(a.effectKind??'')?1/5:1/Math.max(1,p.enemies.length);
        const mass=target*probability, value=(fallback:number)=>(a.effectValue||fallback)/100*mass;
        if(a.effectAttribute && a.effectAttribute!==attr && ['damageTakenDown','atkDown','damageDown'].includes(a.effectKind??''))continue;
        switch(a.effectKind){
          case 'atkUp': attackUp+=value(20);break;
          case 'damageUp': damageUp+=value(5);break;
          case 'atkDown': block+=value(20);break;
          case 'damageDown': block+=value(5);break;
          case 'damageTakenDown': block+=value(22.5);break;
          case 'evasion': block+=value(14.8);break;
          case 'blind': block+=value(21.6);break;
          case 'burn': burn+=value(16);break;
          case 'curse': curse+=mass;break;
          case 'freeze': freeze+=value(100);break;
          case 'guts': guts+=mass;break;
          case 'buffRemoval': case 'debuffRemoval': removal+=mass;break;
        }
      }
      offense*=Math.max(0,1-Math.min(1,block));
      for (let draw=0; draw<2; draw++) {
        const actions=draws[(turn-1)*2+draw];
        const scale=0.5/Math.max(1,actions.length);
        for(const a of actions) {
          const element=a.element??p.enemyElement;
          out += affinity(attr,element)*offense*scale;
          const pressure=(1+rate('enemyDamageUp',5,element))*(1+rate('enemyAttackUp',32))
            *(1+.25*rate('enemyCritical',criticalRatePowerScale.小))*(1+rate('playerDamageTakenUp',8.75,element));
          const observedBonus=a.effectKind==='atkUp'?(a.effectValue||20)/100:a.effectKind==='damageUp'?(a.effectValue||5)/100:0;
          inc += a.estimatedDamage*affinity(element,attr)*pressure*(1+attackUp+damageUp)/(1+observedBonus)*scale;
        }
      }
      mean[0]+=out/turns; mean[1]+=inc/turns;
      if(turn<=2){mean[2]+=out/2;mean[3]+=inc/2;}
      mean[4]+=Math.min(1,curse)/turns;mean[5]+=Math.min(1,freeze)/turns;
      mean[6]+=burn;mean[7]+=Math.min(1,guts)/turns;mean[8]+=Math.min(1,removal)/turns;
    }
    cache.set(key,mean);
    return mean;
  }
  return {hp: Math.max(1,hp+healing), healing, forecast};
}

export function contextualSpace(input: SearchInput, catalog: Catalog, challengeIds = (input.preset.specialChallenges??[])
  .filter(c=>input.challengeLocks[c.id]!=='off').map(c=>c.id), includeTraining = false) {
  const base = formationSpace(input,catalog,challengeIds);
  const rule = examForecast(input.preset,challengeIds);
  const unified = examUsesSupport(input.preset), ownSlots = unified ? 4 : 5;
  const banned = new Set(input.excludedSupportNames);
  const extraCap = Math.min(20, input.additionalLevelCap ?? 0);
  const trainingLevels = [0];
  for (let level = 5; level < extraCap; level += 5) trainingLevels.push(level);
  if (extraCap) trainingLevels.push(extraCap);
  const variants = (roster: RosterCard[],guest: boolean) => roster
    .filter(c=>!guest || !banned.has(c.name)).flatMap(c=>{
      const { rare } = catalog[c.name];
      if (guest || !includeTraining) return cardVariants(c,rare,guest);
      const unique = new Map<string, SearchCard>();
      for (const totsu of [c.totsu,...upgradeTargets(c,rare,input.budget,input.itemsPerLimitBreak)])
        for (const level of trainingLevels) for (const choice of cardVariants(c,rare,false,totsu,level))
          unique.set([choice.level,choice.totsu,...choice.selectedMagic].join('/'),choice);
      return [...unique.values()];
    });
  const own=variants(input.roster,false), guests=unified?variants(input.supports,true):[];
  const parsed = new Map<string, ReturnType<typeof parseMagicBuffsFromEtc>>();
  function makeProfile(c: SearchCard) {
    const raw = catalog[c.name], chara: string = raw.chara, dorm=dorms.get(chara)??'';
    const hp=recalculateHP(raw,c.level,c.totsu===4), atk=recalculateATK(raw,c.level,c.totsu===4);
    if (!parsed.has(c.name)) parsed.set(c.name,parseMagicBuffsFromEtc(raw,{allowM3:true}));
    const selected=parsed.get(c.name)!.filter(b=>c.selectedMagic.some(m=>'M'+m===b.magicOption));
    let damage=0, early=0, incoming=0, earlyIncoming=0, curse=0, freeze=0, duo=0, burn=0, followUp=0, removals=0;
    for (const m of c.selectedMagic) {
      const power=String(raw['magic'+m+'pow']??''), attr=String(raw['magic'+m+'atr']??'無');
      const hit=atk*(attr==='無'?1.1:1)*(power.includes('3連')?2.4:power.includes('連')?1.8:1)*(magicDict[power+'Lv'+c.magicLevels[m-1]]??1);
      const [out,inc,earlyOut,earlyInc,curseRisk,freezeRisk,burnRisk,guts,removal]=rule.forecast(dorm,attr);
      damage+=hit*out;early+=hit*earlyOut;incoming+=inc;earlyIncoming+=earlyInc;
      curse+=curseRisk/2;freeze+=freezeRisk/2;
      burn+=burnRisk*hp/2;followUp+=guts*hit*out/35000;removals+=removal/2;
      if(m===2 && raw.rare==='SSR' && c.magicLevels[1]>=5 && raw.duo)
        duo=2.4*atk*out*(magicDict['デュオ魔法Lv'+c.magicLevels[1]]??1)/30000;
    }
    const immunity=(key:string)=>selected.some(b=>b.buffOption===key || b.buffOption==='デバフ解除');
    const defensive=selected.filter(b=>b.buffOption==='回避'||b.buffOption==='ガッツ')
      .reduce((s,b)=>s+(b.durationTurns??1)*(b.targetType==='allyAll'?5:b.targetType==='allySelected'?2:1)
        *(b.buffOption==='回避'?(evasionRateByPower[b.powerOption]??14.8)/100:1),0)/5;
    const quality=Math.max(.01,(damage/35000+hp/18000)/2);
    const buddy = [1,2,3].map(i=>{
      const status=getBuddyStatusForCharacter(raw,i,{totsu:c.totsu,isActive:true});
      const b=getBuddyStatusSummary(status,c.buddyLevels[i-1]);
      const attrDamage=c.selectedMagic.reduce((sum,m)=>sum+(b.attributeDamageRates[raw['magic'+m+'atr'] as keyof typeof b.attributeDamageRates]??0)/2,0);
      const value=(b.atkRate+b.damageRate+attrDamage+b.criticalMultiplier-1)*damage/35000
        +(b.hpRate+3*b.continueHealRate)*hp/18000+Number(status.includes('呪い無効'))*curse+Number(status.includes('凍結無効'))*freeze;
      return {chara:String(raw['buddy'+i+'c']??''),value};
    }).filter(b=>b.chara && b.value>0);
    const ruleFeatures=[damage/35000,early/35000,incoming/20000,earlyIncoming/20000,
      damage/rule.hp,Math.min(3,hp/Math.max(2500,incoming)),curse*Number(!immunity('呪い無効')),
      freeze*Number(!immunity('凍結無効')),defensive,burn*Number(!immunity('やけど無効'))/20000,followUp,
      removals*selected.length/4,rule.healing/rule.hp*selected.filter(b=>b.buffOption==='呪い').length];
    return {chara,quality,duoName:String(raw.duo??''),duo,buddy,ruleFeatures};
  }
  const profiles = new WeakMap<SearchCard,ReturnType<typeof makeProfile>>();
  function profile(c:SearchCard) {
    let p=profiles.get(c);
    if(!p){p=makeProfile(c);profiles.set(c,p);}
    return p;
  }
  type Entry = {card:SearchCard; value:number};
  function makeIndex(cards:SearchCard[]) {
    const strength = new Map<string, Entry[]>(), duo = new Map<string, Entry[]>(), buddy = new Map<string, Entry[]>();
    const add=(map:Map<string,Entry[]>,name:string,entry:Entry)=>{
      const rows=map.get(name);
      if(rows) rows.push(entry); else map.set(name,[entry]);
    };
    for(const c of cards){
      const p=profile(c);
      add(strength,p.chara,{card:c,value:p.quality});
      if(p.duo) add(duo,p.duoName,{card:c,value:p.duo});
      for(const b of p.buddy) add(buddy,b.chara,{card:c,value:b.value});
    }
    // Five distinct names suffice: at most four owned names can already be fixed.
    for(const map of [strength,duo,buddy]) for(const [key,rows] of map){
      const names=new Set<string>();
      map.set(key,rows.sort((a,b)=>b.value-a.value).filter(r=>{
        if(names.has(r.card.name)||names.size>=5)return false;
        names.add(r.card.name);return true;
      }));
    }
    const strongest=[...strength.values()].flat().sort((a,b)=>b.value-a.value).slice(0,8).map(row=>row.card);
    return {strength,duo,buddy,strongest};
  }
  let indexes: ReturnType<typeof makeIndex>[]|undefined;
  function options(prefix:SearchCard[]) {
    if(prefix.length>=5)return [];
    if(prefix.length===ownSlots)return guests;
    const used=new Set(prefix.filter(c=>!c.support).map(c=>c.name));
    const budget = includeTraining ? input.budget-upgradeCost(input,prefix) : 0;
    const levels = includeTraining ? (input.additionalLevelCap??0)-additionalLevelCost(prefix) : 0;
    return own.filter(c=>!used.has(c.name) && (!includeTraining ||
      (c.totsu-c.originalTotsu)*input.itemsPerLimitBreak<=budget && (c.additionalLevels??0)<=levels));
  }
  function shortlist(prefix:SearchCard[],rng:()=>number) {
    const pool=options(prefix);
    if(pool.length<=64)return pool;
    indexes??=[makeIndex(own),makeIndex(guests)];
    const idx=indexes[Number(prefix.length===ownSlots)], legal=new Set(pool);
    const retained=new Set<SearchCard>();
    const keep=(entries:Entry[]|undefined)=>{
      const entry=entries?.find(row=>legal.has(row.card));
      if(entry)retained.add(entry.card);
    };
    for(const chosen of prefix){
      const p=profile(chosen);
      if(p.duo)keep(idx.strength.get(p.duoName));
      for(const b of p.buddy)keep(idx.strength.get(b.chara));
      keep(idx.duo.get(p.chara));keep(idx.buddy.get(p.chara));
    }
    for(const c of idx.strongest)if(legal.has(c))retained.add(c);
    const shuffled=pool.slice();
    for(let i=0;retained.size<64 && i<pool.length;i++){
      const j=i+Math.floor(rng()*(shuffled.length-i));
      [shuffled[i],shuffled[j]]=[shuffled[j],shuffled[i]];
      retained.add(shuffled[i]);
    }
    return [...retained];
  }
  let previousCards:SearchCard[]|undefined, previous:number[]=[];
  function features(prefix:SearchCard[], next:SearchCard):number[] {
    if(!previousCards || previousCards.length!==prefix.length || previousCards.some((c,i)=>c!==prefix[i])){
      previous=base.describe(prefix);previousCards=prefix.slice();
    }
    const team=[...prefix,next];
    const x=base.describe(team).map((v,i)=>v-previous[i]);
    const p=profile(next);
    let duo=0,buddy=0,reverseDuo=0,reverseBuddy=0;
    if(team.length<5) {
      indexes??=[makeIndex(own), makeIndex(guests)];
      const selected=new Set(team.map(c=>profile(c).chara));
      const used=new Set(team.filter(c=>!c.support).map(c=>c.name));
      for(let role=0;role<indexes.length;role++){
        if((role===0 && team.length>=ownSlots)||(role===1 && !unified))continue;
        const idx=indexes[role];
        const available=(entries:Entry[]|undefined)=>entries?.find(e=>role===1||!used.has(e.card.name))?.value??0;
        if(p.duo && !selected.has(p.duoName))duo=Math.max(duo,p.duo*available(idx.strength.get(p.duoName)));
        for(const b of p.buddy)if(!selected.has(b.chara))buddy=Math.max(buddy,b.value*available(idx.strength.get(b.chara)));
        if(!prefix.some(c=>profile(c).chara===p.chara)){
          reverseDuo=Math.max(reverseDuo,available(idx.duo.get(p.chara)));
          reverseBuddy=Math.max(reverseBuddy,available(idx.buddy.get(p.chara)));
        }
      }
    }
    return x.concat(p.ruleFeatures,[duo,buddy,reverseDuo,reverseBuddy]);
  }
  function candidate(cards: SearchCard[]) {
    return {...base.candidate(cards),cost:upgradeCost(input,cards)};
  }
  return {options,shortlist,features,candidate};
}

export function contextualProposals(input:SearchInput,catalog:Catalog,weights:FormationWeights,seed:string,stop:()=>boolean):Candidate[]{
  const w=weights[(examUsesSupport(input.preset)?'unified':'normal')+'/'+input.preset.kind];
  if(!w || w.length!==contextualFeatures.length || stop())return [];
  const space=contextualSpace(input,catalog), rng=formationRandom(seed), output:Candidate[]=[];
  const seen=new Set<string>();
  for(let attempt=0;attempt<2;attempt++){
    const team:SearchCard[]=[];
    for(let depth=0;depth<5;depth++){
      if(stop())return output;
      const choices=space.shortlist(team,rng);
      if(!choices.length)return output;
      let best:SearchCard|undefined,score=-Infinity;
      for(let i=0;i<choices.length;i++){
        if(i%16===0 && stop())return output;
        const c=choices[i];
        if(attempt && depth===0 && output.length && c.name===output[0].cards[0].name)continue;
        const x=space.features(team,c);
        const value=x.reduce((s,f,j)=>s+f*w[j],0);
        if(value>score){score=value;best=c;}
      }
      if(!best)return output;
      team.push(best);
    }
    const c=space.candidate(team);
    const key=JSON.stringify(team.map(v=>[v.support,v.name]).sort());
    if(!seen.has(key) && candidateSatisfiesConstraints(input,c,catalog)){seen.add(key);output.push(c);}
  }
  return output;
}
