import { atkbuffDict, dmgbuffDict, healDict, healContinueDict, magicDict, recalculateATK, recalculateHP } from '@/utils/calculations';
import { getBuddyStatusForCharacter, getBuddyStatusSummary } from '@/utils/buddyEffects';
import { parseMagicBuffsFromEtc } from '@/utils/buffParser';
import { criticalRatePowerScale } from '@/utils/criticalRates';
import type { Candidate, PolicyKind, SearchCard, SearchInput } from './types';
import { cardVariants, examUsesSupport, withPolicy } from '@/domain/examSearch/variants';
import type { Catalog } from './candidateGenerator';

// Only these quantities cross the boundary into the fitted model. Names are used
// inside the rules engine for ownership, DUO and buddy activation.
export const formationFeatures = ['damage', 'peak', 'duos', 'hp', 'healing', 'guard', 'buddyAtk',
  'buddyHp', 'boost', 'killMargin', 'survivalMargin', 'curseProtection', 'freezeProtection',
  'blindProtection', 'burnProtection', 'advantage', 'critical', 'cleanse', 'dispel'];
export type FormationWeights = Record<string, number[]>;
const policies: Record<SearchInput['preset']['kind'], PolicyKind> =
  { BASIC: 'effects-finish-4', ATTACK: 'effects-duo', DEFENCE: 'effects-score' };
const beats: Record<string,string> = { 火:'木', 木:'水', 水:'火' };
const matchup = (a: string,b: string) => beats[a]===b ? 1.5 : beats[b]===a ? 0.5 : 1;
const clip = (v:number) => Math.max(-1, Math.min(1,v));
const statusNames = ['呪い','凍結','暗闇','やけど'];

export function formationSpace(input: SearchInput, catalog: Catalog, challengeIds: string[]) {
  const p=input.preset, actions=p.enemies.flatMap(e=>e.actions);
  const effects=(p.specialChallenges??[]).filter(c=>challengeIds.includes(c.id)).flatMap(c=>c.effects);
  const enemyHp=effects.reduce((hp,e)=>e.kind==='enemyMaxHp' && e.value ? e.value : hp,p.enemyHp);
  const threats=['curse','freeze','blind','burn'].map((name,i)=>Number(actions.some(a=>a.effectKind===name)
    ||effects.some(e=>e.kind===['playerCurse','playerFreeze','playerBlind','playerBurn'][i])));
  const incoming=actions.reduce((s,a)=>s+a.estimatedDamage,0)/Math.max(1,actions.length);
  const affinity=(attr:string)=>actions.reduce((s,a)=>s+matchup(attr,a.element??p.enemyElement),0)/Math.max(1,actions.length);
  const affinityCache=new Map(['火','水','木','無'].map(a=>[a,affinity(a)]));
  const parsed=new Map<string,ReturnType<typeof parseMagicBuffsFromEtc>>();
  function profile(c:SearchCard) {
    const raw=catalog[c.name], atk=recalculateATK(raw,c.level,c.totsu===4), hp=recalculateHP(raw,c.level,c.totsu===4);
    let buffs=parsed.get(c.name);
    if(!buffs){buffs=parseMagicBuffsFromEtc(raw,{allowM3:true});parsed.set(c.name,buffs);}
    const buddies=[1,2,3].map(i=>{
      const status=getBuddyStatusForCharacter(raw,i,{totsu:c.totsu,isActive:true});
      return {partner:raw['buddy'+i+'c'],...getBuddyStatusSummary(status,c.buddyLevels[i-1]),
        protection:statusNames.map(s=>Number(status.includes(s+'無効')))};
    });
    let heal=0,regen=0,guard=0,boost=0,critical=0,cleanse=0,dispel=0;
    const protection=[0,0,0,0];
    const spells=c.selectedMagic.map(slot=>{
      const lv=c.magicLevels[slot-1], prefix='magic'+slot, attr=raw[prefix+'atr'], power=String(raw[prefix+'pow']??'');
      const edge=affinityCache.get(attr)??1;
      const hits=power.includes('3連')?2.4:power.includes('連')?1.8:1;
      const base=atk*(attr==='無'?1.1:1)*edge;
      const active=buffs!.filter(b=>b.magicOption==='M'+slot);
      for(const b of active){
        const turns=b.durationTurns??1, target=b.targetType==='allyAll'?5:1;
        const exposure=turns*target, key='('+b.powerOption+')'+lv;
        switch(b.buffOption){
          case '回復': heal+=atk*(healDict['回復'+key]??0)*target;break;
          case '継続回復': regen+=(healContinueDict['継続回復'+key]??0)*exposure;break;
          case 'ATKUP': boost+=Number(atkbuffDict['ATKUP'+key]??0)*exposure;break;
          case '属性ダメUP': case 'ダメージUP':
            boost+=Number(dmgbuffDict[(b.attributeOption?'属性ダメUP':'ダメUP')+key]??0)*exposure*
              (b.attributeOption?c.selectedMagic.filter(m=>raw['magic'+m+'atr']===b.attributeOption).length/2:1);break;
          case 'クリティカル': critical+=(criticalRatePowerScale[b.powerOption]??0)/100*exposure;break;
          case '回避': case '暗闇': case 'ATKDOWN': case '被ダメージDOWN': case 'ダメージDOWN':
          case '属性被ダメージDOWN': case '属性ダメDOWN': guard+=exposure*(.5+lv/20);break;
          case 'デバフ解除': cleanse+=target;break;
          case 'バフ解除': dispel++;break;
        }
        statusNames.forEach((s,i)=>{if(b.buffOption===s+'無効')protection[i]+=exposure;});
      }
      const healText=String(raw[prefix+'heal']??'');
      const instant=healText.replace(/継続回復/g,'').match(/回復\(([^)]+)\)/);
      if(instant&&!active.some(b=>b.buffOption==='回復'))heal+=atk*(healDict['回復('+instant[1]+')'+lv]??0);
      const regenPower=healText.match(/継続回復\(([^)]+)\)/);
      if(regenPower&&!active.some(b=>b.buffOption==='継続回復'))regen+=3*(healContinueDict['継続回復('+regenPower[1]+')'+lv]??0);
      return {attr,edge,damage:base*hits*(magicDict[power+'Lv'+lv]??1),
        duo:slot===2&&lv>=5&&raw.rare==='SSR'?base*2.4*(magicDict['デュオ魔法Lv'+lv]??1):0};
    });
    return {card:c,chara:raw.chara,partner:raw.duo,hp,spells,buddies,heal,regen,guard,boost,critical,cleanse,dispel,protection};
  }
  const cache=new WeakMap<SearchCard,ReturnType<typeof profile>>();
  function describe(cards:SearchCard[]):number[] {
    const profiles=cards.map(c=>{let v=cache.get(c);if(!v){v=profile(c);cache.set(c,v);}return v;});
    const chars=new Set(profiles.map(c=>c.chara)), protect=[0,0,0,0];
    let damage=0,peak=0,duos=0,hp=0,healing=0,guard=0,buddyAtk=0,buddyHp=0,boost=0,edge=0,crit=0,cleanse=0,dispel=0;
    for(const c of profiles){
      const active=c.buddies.filter(b=>chars.has(b.partner));
      const atkRate=active.reduce((n,b)=>n+b.atkRate,0),hpRate=active.reduce((n,b)=>n+b.hpRate,0);
      const actualHp=c.hp*(1+hpRate);
      hp+=actualHp;buddyAtk+=atkRate;buddyHp+=hpRate;
      healing+=c.heal+actualHp*(c.regen+active.reduce((s,b)=>s+3*b.continueHealRate,0));
      guard+=c.guard;boost+=c.boost;crit+=c.critical;cleanse+=c.cleanse;dispel+=c.dispel;
      protect.forEach((_,i)=>{protect[i]+=Math.min(5,c.protection[i]+active.reduce((v,b)=>v+5*b.protection[i],0));});
      for(const s of c.spells){
        const duo=s.duo>0&&profiles.some(other=>other!==c&&other.chara===c.partner);
        const bonus=active.reduce((v,b)=>v+b.damageRate+(b.attributeDamageRates[s.attr as '火'|'水'|'木'|'無']??0),0);
        const hit=(duo?s.duo:s.damage)*(1+atkRate)*(1+bonus)*Math.max(1,...active.map(b=>b.criticalMultiplier));
        damage+=hit;peak=Math.max(peak,hit);edge+=s.edge-1;duos+=Number(duo);
      }
    }
    const expectedHeal=healing*(threats[0]?0.4+0.6*Math.min(1,(protect[0]+cleanse)/5):1);
    return [damage/100000,peak/30000,duos/4,hp/80000,expectedHeal/20000,guard/10,buddyAtk/3,buddyHp/3,boost/3,
      clip(damage/Math.max(1,enemyHp)-1),clip((hp+expectedHeal)/(Math.max(1000,incoming)*9)-1),
      ...protect.map((v,i)=>threats[i]*v/5),edge/5,crit/3,cleanse/3,dispel/3];
  }
  const variants=(roster:SearchInput['roster'],support:boolean)=>roster.flatMap(c=>cardVariants(c,catalog[c.name].rare,support));
  const own=variants(input.roster,false),borrow=examUsesSupport(p)?variants(input.supports,true):[];
  const pools=[own,own,own,own,examUsesSupport(p)?borrow:own];
  function randomTeam(rng:()=>number) {
    const cards:SearchCard[]=[];
    for(const pool of pools){
      const choices=pool.filter(v=>v.support||!cards.some(c=>!c.support&&c.name===v.name));
      if(!choices.length)return [];
      cards.push(choices[Math.floor(rng()*choices.length)]);
    }
    return cards;
  }
  function improve(cards:SearchCard[],weights:number[],rng:()=>number,iterations:number) {
    let team=cards;
    const value=(c:SearchCard[])=>describe(c).reduce((s,x,i)=>s+x*weights[i],0);
    let score=value(team);
    for(let n=0;n<iterations;n++){
      const slot=Math.floor(rng()*5),pool=pools[slot], v=pool[Math.floor(rng()*pool.length)];
      if(!v.support&&team.some((c,i)=>i!==slot&&!c.support&&c.name===v.name))continue;
      const next=team.slice();next[slot]=v;
      const predicted=value(next);
      if(predicted>score){team=next;score=predicted;}
    }
    return {team,score};
  }
  const candidate=(cards:SearchCard[])=>withPolicy({cards,challengeIds,cost:0,estimate:0,id:'',policy:policies[p.kind]},policies[p.kind]);
  return {describe,randomTeam,improve,candidate};
}

export function formationRandom(seed:string) {
  let state=2166136261;
  for(const c of seed)state=Math.imul(state^c.charCodeAt(0),16777619);
  return ()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296;};
}

export function learnedCandidates(input: SearchInput,catalog: Catalog,weights:FormationWeights,seed:string,stop:()=>boolean): Candidate[] {
  const key=(examUsesSupport(input.preset)?'unified':'normal')+'/'+input.preset.kind;
  if(weights[key]?.length!==formationFeatures.length||stop())return [];
  const ids=(input.preset.specialChallenges??[]).filter(c=>input.challengeLocks[c.id]!=='off').map(c=>c.id);
  const space=formationSpace(input,catalog,ids),rng=formationRandom(seed);
  const best=new Map<string,{candidate:Candidate;score:number}>();
  for(let start=0;start<14&&!stop();start++){
    const cards=space.randomTeam(rng);
    if(cards.length!==5)break;
    const {team,score}=space.improve(cards,weights[key],rng,40);
    const identity=JSON.stringify(team.map(c=>[c.support,c.name]).sort());
    if(!best.has(identity)||best.get(identity)!.score<score)best.set(identity,{candidate:space.candidate(team),score});
  }
  return [...best.values()].sort((a,b)=>b.score-a.score).slice(0,4).map(x=>x.candidate);
}
