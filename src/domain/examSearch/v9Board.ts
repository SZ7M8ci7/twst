import { getBuddyStatusForCharacter, getBuddyStatusSummary, type BuddyAttribute } from '@/utils/buddyEffects';
import { recalculateHP, recalculateATK, atkbuffDict, dmgbuffDict } from '@/utils/calculations';
import { parseMagicBuffsFromEtc, type ParsedBuff } from '@/utils/buffParser';
import { criticalRatePowerScale } from '@/utils/criticalRates';
import { defenceScenario, defenceMagic } from './v8Defence';
import { examUsesSupport } from './variants';
import type { Catalog } from './candidateGenerator';
import type { SearchInput, SearchCard, Candidate, MagicSlot } from './types';

// Public, order-independent descriptions. Units are 1,000 HP and 1,000 damage.
// Neither the encoders nor the policy can access a battle seed or the draw pile.
export const strongAgainst:Record<string,string>={火:'木',木:'水',水:'火'};
export const edge9=(a:string,b:string)=>strongAgainst[a]===b?1:strongAgainst[b]===a?-1:0;
export function field9(input:SearchInput,ids:string[]){
  const p=input.preset,df=defenceScenario(input,ids);
  const acts=p.enemies.flatMap(x=>x.actions),n=Math.max(1,acts.length);
  const rules=(p.specialChallenges??[]).filter(c=>ids.includes(c.id)).flatMap(c=>c.effects);
  const curve=(kind:string,turn:number)=>rules.reduce((a,e)=>a+(e.kind===kind&&(e.duration??1)>=turn?(e.value??0)/100:0),0);
  const attenuation=Array.from({length:10},(_,i)=>1-curve('playerAttackDown',i+1)-curve('playerDamageDown',i+1)*.74-
    curve('enemyDamageReduction',i+1)*.73-curve('playerBlind',i+1)*.47-curve('enemyEvasion',i+1)*.47);
  const turns=(kind:string)=>rules.reduce((v,r)=>r.kind===kind?Math.max(v,r.duration??1):v,0);
  const freeze=turns('playerFreeze'),curse=turns('playerCurse'),blind=turns('playerBlind');
  const extraHp=acts.reduce((s,a)=>s+(a.effectKind==='heal'?a.effectValue??0:a.effectKind==='continueHeal'?
    (a.effectValue??0)*Math.min(3,a.duration??1):0),0)/n/1000;
  const elements=new Set(acts.map(a=>a.element??p.enemyElement));
  const mean=acts.reduce((s,a)=>s+a.estimatedDamage,0)/n;
  const elementLoss=['火','木','水','無'].map(element=>{
    const group=acts.filter(a=>(a.element??p.enemyElement)===element);
    return group.length&&mean?df.loss*group.reduce((s,a)=>s+a.estimatedDamage,0)/(mean*group.length):df.loss;
  });
  const matches=new Map(['火','水','木','無'].map(a=>{
    let good=0,bad=0;
    for(const act of acts){
      const z=edge9(a,act.element??p.enemyElement);
      good+=Number(z>0)/n;bad+=Number(z<0)/n;
    }
    return [a,{good,bad,scale:1+.5*(good-bad),best:good>0?1.5:bad>.999?.5:1,
      blocked:rules.reduce((m,r)=>r.kind==='enemyDamageNull'&&r.attribute===a?Math.max(m,r.duration??1):m,0)}];
  }));
  const unified=examUsesSupport(p);
  return {...df,kind:p.kind,unified,role:(unified?'unified/':'normal/')+p.kind,
    meanHit:mean/1000,positions:p.enemies.length,
    mixed:elements.size>1,elementLoss,elements9:acts.map(a=>a.element??p.enemyElement),attacking:p.kind==='ATTACK',rules,freeze,curse,blind,extraHp,attenuation,matches};
}
export type Field9=ReturnType<typeof field9>;

function magic9(field:Field9,c:SearchCard,raw:Catalog[string],parsed:ParsedBuff[],m:MagicSlot){
  const x=defenceMagic(c,m,raw,parsed,field);
  const lv=c.magicLevels[m-1],attr=x.attr;
  const vs=field.matches.get(attr)??{good:0,bad:0,best:1,scale:1,blocked:0};
  let selfAtk=0,selfDamage=0,selfCrit=0,shareAtk=0,shareDamage=0,shareCrit=0,buffs=0,enduring=0,
    durable=0,sharedGuard=0,antiHeal=0,guts=0;
  let restrict:BuddyAttribute|undefined;
  let weaken=0,reduce=0,linkedAttack=0,linkedDamage=0,carry=0;
  for(const b of parsed){
    if(b.magicOption!=='M'+m)continue;
    const ally=b.targetType==='allyAll'||b.targetType==='allySelected';
    const key='('+b.powerOption+')'+lv;
    let effect=0;
    switch(b.buffOption){
      case 'ATKDOWN':{
        const d=Math.abs(Number(atkbuffDict['ATKDOWN'+key]??0));
        const many=b.targetType==='opponentSelected'||b.targetType==='opponentAll';
        weaken+=d;
        if(many)linkedAttack+=d;
        carry+=d*Math.max(0,(b.durationTurns??1)-1)*(many?1.65:1);
        break;
      }
      case 'ダメージDOWN': case '属性ダメDOWN':{
        const share=b.attributeOption?field.match.get(b.attributeOption)?.share??0:1;
        const d=Math.abs(Number(dmgbuffDict[(b.attributeOption?'属性ダメDOWN':'ダメDOWN')+key]??0))*share;
        const many=b.targetType==='opponentSelected'||b.targetType==='opponentAll';
        reduce+=d;
        if(many)linkedDamage+=d;
        carry+=d*Math.max(0,(b.durationTurns??1)-1)*(many?1.65:1);
        break;
      }
      case 'ATKUP':{
        const rate=Number(atkbuffDict['ATKUP'+key]??0);
        selfAtk+=rate;if(ally)shareAtk+=rate;
        effect=rate;buffs++;break;
      }
      case 'ダメージUP': case '属性ダメUP':{
        const rate=Number(dmgbuffDict[(b.attributeOption?'属性ダメUP':'ダメUP')+key]??0);
        if(!b.attributeOption||b.attributeOption===attr)selfDamage+=rate;
        if(ally){shareDamage+=rate;restrict=b.attributeOption;}
        effect=rate;buffs++;break;
      }
      case 'クリティカル':{
        const chance=(criticalRatePowerScale[b.powerOption]??(b.powerOption==='1/1'?100:b.powerOption==='1/2'?50:0))/100;
        selfCrit+=chance;if(ally)shareCrit+=chance;
        effect=chance*.25;buffs++;break;
      }
      case '回避':case '被ダメージDOWN':case '属性被ダメージDOWN':
        if(ally)sharedGuard++;break;
      default:
        if(b.buffOption==='ガッツ')guts++;
        if(b.buffOption==='呪い')antiHeal++;
    }
    if(effect>0&&(b.durationTurns??1)>1){
      enduring+=effect*(ally?1.55:1);
      durable=Math.max(durable,b.durationTurns??1);
    }
  }
  const duo=m===2&&raw.rare==='SSR'&&lv>=5&&raw.duo?String(raw.duo):'';
  return {...x,attr,vs,m,duoWho:duo,selfAtk,selfDamage,selfCrit,shareAtk,shareDamage,shareCrit,
    weaken,reduce,linkedAttack,linkedDamage,carry,
    buffs,restrict,enduring,durable,sharedGuard,guts,antiHeal,hitCount:x.hits>2?3:x.hits>1?2:1};
}
export type Magic9=ReturnType<typeof magic9>;

function player(field:Field9,raw:Catalog[string],card:SearchCard,buffs:ParsedBuff[]){
  const hp=recalculateHP(raw,card.level,card.totsu===4)/1000;
  const atk=recalculateATK(raw,card.level,card.totsu===4)/1000;
  const links:(ReturnType<typeof getBuddyStatusSummary>&{who:string;immuneBurn:boolean;immuneFreeze:boolean;
    immuneCurse:boolean;immuneBlind:boolean;guard:number;evasion:number})[]=[];
  for(let k=1;k<=3;k++){
    const partner=raw['buddy'+k+'c'];if(!partner)continue;
    const status=getBuddyStatusForCharacter(raw,k,{isActive:true,totsu:card.totsu});
    links.push({who:String(partner),...getBuddyStatusSummary(status,card.buddyLevels[k-1]),
      immuneFreeze:status.includes('凍結無効'),immuneBurn:status.includes('やけど無効'),
      immuneCurse:status.includes('呪い無効'),immuneBlind:status.includes('暗闇無効'),
      guard:Number(status.includes('被ダメージDOWN')),evasion:Number(status.includes('回避'))});
  }
  const magic=card.selectedMagic.map(m=>magic9(field,card,raw,buffs,m));
  const duo=magic[0].duoWho||magic[1].duoWho;
  const memo:Active9[]=[];
  const who=String(raw.chara);
  function active(mask:number):Active9{
    if(memo[mask])return memo[mask];
    let rateHp=1,rateAtk=1,crit=0,passive=0,evasion=0,shield=0,buddies=0;
    let freeze=field.freeze,curse=field.curse,burn=field.burn,blind=field.blind;
    const dmg=[0,0];
    for(let i=0;i<links.length;i++){
      if(!(mask&(1<<i)))continue;
      const b=links[i];
      buddies++;rateHp+=b.hpRate;rateAtk+=b.atkRate;crit=Math.max(crit,(b.criticalMultiplier-1)*4);
      passive+=b.continueHealRate*hp;evasion+=b.evasion;shield+=b.guard;
      if(b.immuneFreeze)freeze=0;if(b.immuneCurse)curse=0;if(b.immuneBurn)burn=0;if(b.immuneBlind)blind=0;
      for(let j=0;j<2;j++)dmg[j]+=b.damageRate+(b.attributeDamageRates[magic[j].attr]??0);
    }
    const spells=magic.map((x,j)=>{
      const factor=x.vs.scale*atk;
      const plain=factor*rateAtk*(x.base+dmg[j])*x.hits;
      const enabled=!!x.duoWho&&!!(mask&8);
      const mult=1+.25*Math.sqrt(Math.min(1,crit+x.selfCrit));
      const ampl=factor*(rateAtk+x.selfAtk)*mult;
      const value=ampl*(x.base+dmg[j]+x.selfDamage)*x.hits;
      const paired=enabled?ampl*(x.duo+dmg[j]+x.selfDamage)*2.4:value;
      const cost=x.match.cost;
      return {x,plain,value,paired,extra:paired-value,enabled,dmg:dmg[j],instant:atk*x.heal,regen:hp*x.regen,cost};
    });
    return memo[mask]={who,hp:hp*rateHp,baseHp:hp,atk,rateAtk,crit,passive,shield,evasion,buddies,freeze,curse,burn,blind,spells};
  }
  return {card,who,links:links.map(x=>x.who),duo,active};
}
export interface Spell9 {
  x:Magic9; plain:number; value:number; paired:number; extra:number; enabled:boolean;
  dmg:number; instant:number; regen:number; cost:number;
}
export interface Active9 {
  who:string;hp:number;baseHp:number;atk:number;rateAtk:number;crit:number;passive:number;
  shield:number;evasion:number;buddies:number;freeze:number;curse:number;burn:number;blind:number;
  spells:Spell9[];
}
export type Card9=ReturnType<typeof player>;
export function compile9(field:Field9,catalog:Catalog){
  const cache=new Map<string,Card9>(),buffs=new Map<string,ParsedBuff[]>();
  return (card:SearchCard)=>{
    const key=[card.name,card.level,card.totsu,card.selectedMagic,card.magicLevels,card.buddyLevels,card.support].join('|');
    const old=cache.get(key);
    if(old)return old;
    const raw=catalog[card.name];
    let parsed=buffs.get(card.name);
    if(!parsed){parsed=parseMagicBuffsFromEtc(raw,{allowM3:true});buffs.set(card.name,parsed);}
    const p=player(field,raw,card,parsed);cache.set(key,p);return p;
  };
}
export function resolve9(team:Card9[],index:number){
  const p=team[index];
  let mask=0;
  for(let i=0;i<team.length;i++){
    if(i===index)continue;
    const who=team[i].who;
    if(p.duo===who)mask|=8;
    for(let j=0;j<p.links.length;j++)if(p.links[j]===who)mask|=1<<j;
  }
  return p.active(mask);
}
export function board9(input:SearchInput,c:Candidate,catalog:Catalog){
  const field=field9(input,c.challengeIds),compile=compile9(field,catalog);
  const team=c.cards.map(compile);
  const active=team.map((_,i)=>resolve9(team,i));
  const ids=c.cards.flatMap((card,i)=>card.selectedMagic.map(m=>i+'-M'+m));
  return {field,team,active,ids,spells:active.flatMap(a=>a.spells)};
}
export type Board9=ReturnType<typeof board9>;
