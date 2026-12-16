import {getBuddyStatusForCharacter,getBuddyStatusSummary,type BuddyAttribute} from '@/utils/buddyEffects';
import {recalculateATK,recalculateHP,magicDict,healDict,healContinueDict,atkbuffDict,dmgbuffDict} from '@/utils/calculations';
import {parseMagicBuffsFromEtc} from '@/utils/buffParser';
import {criticalRatePowerScale} from '@/utils/criticalRates';
import {evasionRateByPower} from '@/utils/evasionRates';
import {candidateSatisfiesConstraints,cardVariants,challengeVariants,examUsesSupport,withPlan,withPolicy} from './variants';
import {createCompletionCheck} from './completion';
import {formationRandom} from './learnedFormation';
import type {Catalog} from './candidateGenerator';
import type {SearchInput,SearchCard,Candidate} from './types';

const beats:Record<string,string>={火:'木',木:'水',水:'火'};
const edge=(a:string,b:string)=>beats[a]===b?1:beats[b]===a?-1:0;
function encounter(input:SearchInput,ids:string[]){
  const p=input.preset,actions=p.enemies.flatMap(e=>e.actions);
  const rules=(p.specialChallenges??[]).filter(c=>ids.includes(c.id)).flatMap(c=>c.effects);
  const pressure=rules.reduce((v,c)=>v+(['playerDamageTakenUp','enemyAttackUp'].includes(c.kind)?(c.value??0)*Math.min(5,c.duration??1)/500:0),1);
  const incoming=pressure*actions.reduce((v,a)=>v+a.estimatedDamage,0)/Math.max(1,actions.length)/1000;
  const freeze=rules.some(c=>c.kind==='playerFreeze'&&(c.duration??1)>=3);
  const curse=rules.some(c=>c.kind==='playerCurse');
  const attr=new Map(['火','水','木','無'].map(a=>{
    const counter=actions.length?actions.reduce((v,t)=>v+edge(a,t.element??p.enemyElement),0)/actions.length:edge(a,p.enemyElement);
    const nullified=rules.some(c=>c.kind==='enemyDamageNull'&&c.attribute===a);
    return [a,{attack:(a==='無'?1.1:1+.50*counter)*(nullified?.55:1),avoid:.5*counter*incoming}];
  }));
  return {freeze,curse,incoming,attr,unified:examUsesSupport(p)};
}
type Encounter=ReturnType<typeof encounter>;
type StrikeEffect={
  type:'cleanse'|'attack'|'damage'|'critical';
  both:boolean;
  amount:number;
  attr?:BuddyAttribute;
};
type Strike={
  attr:BuddyAttribute;
  power:number;
  duoPower:number;
  hits:number;
  vs:number;
  effects:StrikeEffect[];
  priority:number;
};
export type AttackUnit={
  card:SearchCard;id:number;who:number;link:Uint8Array;profiles:Profile[];mobility:number;
  attack:number;duo?:number;spells:Strike[];
};
type Unit=AttackUnit;
type Profile={
  power:number;hp:number;chain:number;bonus:number;
  attackRate:number;damage0:number;damage1:number;critical:number;frozen:boolean;
};
type Row={team:Unit[];score:number};
// Estimate damage and effective HP in thousands. The low three bits select
// active buddies and the high bit denotes a legal DUO partner. These values
// only order proposals. Every candidate still needs independent battle trials.
function equip(card:SearchCard,id:number,c:Catalog[string],e:Encounter,characters:Map<string,number>,
  parsed:ReturnType<typeof parseMagicBuffsFromEtc>):Unit{
  const hp=recalculateHP(c,card.level,card.totsu===4)/1000;
  const atk=recalculateATK(c,card.level,card.totsu===4)/1000;
  const link=new Uint8Array(characters.size);
  const partners=[];
  for(let k=1;k<=3;k++){
    const who=characters.get(c['buddy'+k+'c']);
    if(who===undefined)continue;
    const s=getBuddyStatusForCharacter(c,k,{totsu:card.totsu,isActive:true});
    link[who]|=1<<partners.length;
    partners.push({...getBuddyStatusSummary(s,card.buddyLevels[k-1]),
      freezeImmune:s.includes('凍結無効'),curseImmune:s.includes('呪い無効'),block:s.includes('被ダメージDOWN')});
  }
  const duo=characters.get(c.duo);
  const hasDuo=duo!==undefined&&c.rare==='SSR'&&card.magicLevels[1]>=5&&card.selectedMagic.includes(2);
  if(hasDuo)link[duo]|=8;
  let instant=0,regen=0,guard=0,shield=0,cleanse=0,buff=0;
  const spells=card.selectedMagic.map(m=>{
    const lv=card.magicLevels[m-1],prefix='magic'+m;
    const attr=c[prefix+'atr'] as BuddyAttribute,pow=c[prefix+'pow'] as string;
    const match=e.attr.get(attr)??{attack:1,avoid:0};
    let boost=0,priority=0;
    const effects:StrikeEffect[]=[];
    guard+=match.avoid;
    for(const b of parsed){
      if(b.magicOption!=='M'+m)continue;
      const n=Math.min(5,b.durationTurns??1),key='('+b.powerOption+')'+lv;
      const ally=b.targetType==='allyAll'?2.5:b.targetType==='allySelected'?1.5:1;
      const both=b.targetType==='allyAll'||b.targetType==='allySelected';
      switch(b.buffOption){
        case '回復': instant+=atk*(healDict['回復'+key]??0);break;
        case '継続回復': regen+=Math.min(3,n)*(healContinueDict['継続回復'+key]??0);break;
        case '回避': shield+=(evasionRateByPower[b.powerOption]??10)*.015*e.incoming*ally;break;
        case '被ダメージDOWN': case '属性被ダメージDOWN': shield+=e.incoming*.23*ally;break;
        case '暗闇':case 'ダメージDOWN':case '属性ダメDOWN':case 'ATKDOWN':
          guard+=e.incoming*.19*(1+.2*(n-1))*(b.targetType==='opponentAll'?2:1);break;
        case 'デバフ解除':case '凍結無効':
          cleanse+=ally;
          effects.push({type:'cleanse',both,amount:0});
          if(e.freeze)priority+=ally;
          break;
        case 'ATKUP':case 'ダメージUP':case '属性ダメUP':case 'クリティカル':{
          const type=b.buffOption==='ATKUP'?'attack':b.buffOption==='クリティカル'?'critical':'damage';
          const amount=type==='attack'?Number(atkbuffDict['ATKUP'+key]??0):
            type==='critical'?(criticalRatePowerScale[b.powerOption]??0)/100:
            Number(dmgbuffDict[(b.attributeOption?'属性ダメUP':'ダメUP')+key]??0);
          effects.push({type,both,amount,attr:b.attributeOption});
          priority+=.2*(n-1)*ally;
          if(!b.attributeOption||attr===b.attributeOption)
            boost+=amount*(type==='critical'?.45:1)*(.88+.12*n)*ally;
          buff+=e.unified?ally:1;
          break;
        }
      }
    }
    const base=atk*match.attack;
    const hits=pow?.includes('3連')?2.4:pow?.includes('連')?1.8:1;
    const power=magicDict[pow+'Lv'+lv]??1,duoPower=m===2&&hasDuo?(magicDict['デュオ魔法Lv'+lv]??1):0;
    return {attr,boost,normal:base*hits*power,duo:base*2.4*duoPower,
      hits,power,duoPower,vs:match.attack,effects,priority};
  });
  const normalPoints=e.unified?0:spells.reduce((s,a)=>s+(a.hits>1?.50:0)+a.vs*.50,0);
  // A self buff also affects the other spell from the same card when both
  // are played together. Estimate this alternative to spending M2 as a DUO.
  const joint=spells.flatMap(s=>s.effects);
  const together=spells.map(s=>{
    let atk=0,damage=0,critical=0;
    for(const b of joint){
      if(b.attr&&s.attr!==b.attr)continue;
      if(b.type==='attack')atk+=b.amount;
      if(b.type==='damage')damage+=b.amount;
      if(b.type==='critical')critical+=b.amount;
    }
    return {atk,damage,critical};
  });
  const profiles:Profile[]=[];
  let min=Infinity,max=-Infinity;
  for(let mask=0;mask<(hasDuo?16:8);mask++){
    let hpUp=0,atkUp=0,restore=0,critical=1,protection=0,freeze=e.freeze,curse=e.curse;
    let s0=0,s1=0;
    for(let k=0;k<partners.length;k++)if(mask&(1<<k)){
      const b=partners[k];
      hpUp+=b.hpRate;atkUp+=b.atkRate;restore+=3*b.continueHealRate;
      critical=Math.max(critical,b.criticalMultiplier);
      s0+=b.damageRate+(b.attributeDamageRates[spells[0].attr]??0);
      s1+=b.damageRate+(b.attributeDamageRates[spells[1].attr]??0);
      if(b.block)protection+=.32*e.incoming;
      if(b.freezeImmune)freeze=false;
      if(b.curseImmune)curse=false;
    }
    const enabled=freeze?Math.min(1,.16+.25*cleanse):1;
    const chain=Number(!!(mask&8));
    const hit=(j:number)=>{
      const a=spells[j];
      return (chain&&a.duo||a.normal)*(1+(j?s1:s0)+enabled*a.boost);
    };
    let power=(hit(0)+hit(1))*(1+atkUp)*critical;
    if(!e.unified&&joint.length){
      let paired=0;
      for(let j=0;j<2;j++){
        const s=spells[j],v=together[j];
        const ratio=s.power+(v.damage+(j?s1:s0))/(s.attr==='無'?1.1:1);
        paired+=atk*(1+atkUp+v.atk)*s.vs*s.hits*ratio*Math.min(1.25,critical+.25*v.critical);
      }
      power=Math.max(power,paired);
    }
    const blood=hp*(1+hpUp);
    const durability=blood+guard+protection+enabled*shield+
      (curse?.3:1)*(.82*instant+blood*(restore+regen*.8));
    const bonus=enabled*buff+cleanse*(e.freeze?2:.2)+normalPoints;
    profiles.push({power,hp:durability,chain,bonus,attackRate:atkUp,damage0:s0,damage1:s1,critical,frozen:freeze});
    min=Math.min(min,power+durability);max=Math.max(max,power+durability);
  }
  return {id,card,who:characters.get(c.chara)!,profiles,link,mobility:max-min,attack:atk,duo:hasDuo?duo:undefined,spells};
}

// Balance outgoing damage against how many actions the team is likely to
// survive. A ten-turn limit does not imply ten turns of usable attacks.
type Style={health:number;chain:number;buff:number;noise:number;path?:boolean};
function extend(team:Unit[],pool:Unit[],style:Style,limit:number,noise:()=>number,canFinish:ReturnType<typeof createCompletionCheck>){
  const active=team.map(a=>team.reduce((m,b)=>a===b?m:m|a.link[b.who],0));
  const cache:Pick<Profile,'power'|'hp'|'chain'|'bonus'>[]=[],rows:Row[]=[];
  let low=-Infinity;
  for(const a of pool){
    if(style.path&&team.length&&a.duo!==team[team.length-1].who)continue;
    let mask=0,duplicate=false;
    for(const b of team){
      if(a.id===b.id){duplicate=true;break;}
      mask|=a.link[b.who];
    }
    if(duplicate)continue;
    let fixed=cache[a.who];
    if(!fixed){
      fixed=cache[a.who]={power:0,hp:0,chain:0,bonus:0};
      for(let j=0;j<team.length;j++){
        const b=team[j],p=b.profiles[active[j]|b.link[a.who]];
        fixed.hp+=p.hp;fixed.power+=p.power;fixed.chain+=p.chain;fixed.bonus+=p.bonus;
      }
    }
    const p=a.profiles[mask],power=p.power+fixed.power,hp=p.hp+fixed.hp;
    const score=power+style.health*hp+style.chain*(p.chain+fixed.chain)+style.buff*(p.bonus+fixed.bonus)
      +.08*(4-team.length)*a.mobility+style.noise*(noise()-.5);
    if(score<=low)continue;
    const expanded=[...team,a];
    if(canFinish&&!canFinish(expanded.map(t=>t.card)))continue;
    rows.push({team:expanded,score});
    if(rows.length>=limit*3){
      rows.sort((x,y)=>y.score-x.score);rows.length=limit;low=rows[limit-1].score;
    }
  }
  return rows.sort((x,y)=>y.score-x.score).slice(0,limit);
}

function prune(rows:Row[],width:number){
  const keys=new Set<string>(),result:Row[]=[];
  for(const r of rows.sort((a,b)=>b.score-a.score)){
    const key=r.team.map(t=>t.id).sort((a,b)=>a-b).join(',');
    if(keys.has(key))continue;
    keys.add(key);result.push(r);
    if(result.length>=width)break;
  }
  return result;
}

export function activity(team:Unit[]){
  return team.map((a,i)=>{
    let mask=0;
    for(let j=0;j<team.length;j++)if(i!==j)mask|=a.link[team[j].who];
    return a.profiles[mask];
  });
}

type Pair={a:number;b:number;damage:number;points:number;first:number;start:number;value:number};
type Spell={unit:Unit;skill:Strike;profile:Profile;bonus:number;id:string};

// Both effects are activated before either attack. A cleanse in the second
// slot cannot recover a boost already blocked in the first. DUO and support
// effects are evaluated for the actual partner in this pair.
function projectedPair(spells:Spell[],a:number,b:number,weight:number):Pair{
  const left=spells[a],right=spells[b];
  let points=0,damage=0,first=0;
  for(let slot=0;slot<2;slot++){
    const spell=slot?right:left,other=slot?left:right;
    const p=spell.profile,m=spell.skill;
    const duo=m.duoPower>0&&spell.unit.duo===other.unit.who;
    let frozen=p.frozen,atk=1+p.attackRate,extra=spell.bonus,crit=p.critical;
    for(let j=0;j<2;j++){
      const source=j?right:left;
      for(const effect of source.skill.effects){
        if(source.unit!==spell.unit&&!effect.both)continue;
        if(effect.type==='cleanse'){frozen=false;continue;}
        if(frozen)continue;
        if(j===slot)points+=120;
        if(effect.attr&&m.attr!==effect.attr)continue;
        if(effect.type==='attack')atk+=effect.amount;
        else if(effect.type==='damage')extra+=effect.amount;
        else crit=Math.min(1.25,crit+effect.amount*.25);
      }
    }
    const perHit=(duo?m.duoPower:m.power)+extra/(m.attr==='無'?1.1:1);
    const value=spell.unit.attack*atk*crit*perHit*(duo?2.4:m.hits)*m.vs;
    if(slot===0)first=value;
    damage+=value;
    points+=(duo||m.hits>1?180:120)+(m.attr==='無'?0:60*(m.vs-1));
  }
  const start=left.skill.priority+right.skill.priority;
  return {a,b,damage,points,first,start,value:damage+weight*points+.0001*first};
}

// All 10 spells must be spent exactly once per cycle. Optimizing DUOs
// independently can reuse the same partner spell and inflate the forecast.
// Enumerating the unmatched bit of lowest index avoids permutation duplicates.
function match(spells:Spell[],weight:number){
  const pairs:Pair[]=[];
  for(let i=0;i<10;i++)for(let j=i+1;j<10;j++){
    const left=projectedPair(spells,i,j,weight),right=projectedPair(spells,j,i,weight);
    pairs[i*10+j]=left.value>=right.value?left:right;
  }
  const memo=new Float64Array(1024),chosen=new Uint8Array(1024);
  const value=(mask:number):number=>{
    if(!mask||memo[mask])return memo[mask];
    const low=mask&-mask,i=31-Math.clz32(low),remaining=mask^low;
    let best=-Infinity;
    for(let bits=remaining;bits;bits&=bits-1){
      const bit=bits&-bits,j=31-Math.clz32(bit),key=i*10+j;
      const v=pairs[key].value+value(remaining^bit);
      if(v>best){best=v;chosen[mask]=key;}
    }
    return memo[mask]=best;
  };
  value(1023);
  const selected:Pair[]=[];
  for(let mask=1023;mask;){
    const pair=pairs[chosen[mask]];
    if(!pair)break;
    selected.push(pair);
    mask^=(1<<pair.a)|(1<<pair.b);
  }
  return selected;
}

/** Fast order proposal for a shortlist only. No hand or enemy draw is read.
 * At play time the simulator follows a turn template only for a visible pair.
 * The ranking below never enters validation or the displayed result. */
export function attackLayout(table:AttackTable,team:Unit[],emphasizeBuffs=false){
  const profiles=activity(team);
  const spells:Spell[]=team.flatMap((unit,i)=>unit.spells.map((skill,j)=>({
    unit,skill,id:i+'-M'+unit.card.selectedMagic[j],profile:profiles[i],
    bonus:j?profiles[i].damage1:profiles[i].damage0,
  })));
  const selected=match(spells,emphasizeBuffs?.030:.013);
  const power=selected.reduce((s,p)=>s+p.damage,0);
  const points=selected.reduce((s,p)=>s+p.points,0);
  const hp=profiles.reduce((s,p)=>s+p.hp,0);
  const early=selected.slice().sort((a,b)=>b.start-a.start||b.damage-a.damage);
  const burst=selected.slice().sort((a,b)=>b.damage-a.damage||b.first-a.first);
  const tuples=(entries:Pair[])=>entries.map((p):[string,string]=>[spells[p.a].id,spells[p.b].id]);
  const plan=tuples(early);
  const follow=tuples(burst);
  const firstCycle=table.unified ? 1.07*power : power;
  // Smooth the action-count boundary. A small loss in total damage is often
  // worthwhile for a buff if both decks still finish on the same action.
  const target=table.target;
  const scale=Math.max(2,(table.unified?.035:.012)*target);
  let actions=0,cumulative=0;
  for(let cycle=0;cycle<2;cycle++){
    for(const pair of burst){
      const ratio=firstCycle/Math.max(1,power);
      actions+=1/(1+Math.exp((cumulative-target)/scale));
      cumulative+=pair.first*ratio;
      actions+=1/(1+Math.exp((cumulative-target)/scale));
      cumulative+=(pair.damage-pair.first)*ratio;
    }
  }
  const required=table.pressure*Math.min(12,Math.max(1,actions-1))*(table.unified?.70:.60);
  const gap=Math.max(0,required-hp);
  const penalty=642+2.0424*target;
  const utility=table.unified
    ? power+.25*hp+.010*points-1.65*gap-2.8*actions
    : .021*(points*actions/10*(emphasizeBuffs?1.22:1)-penalty*actions)+.20*power-1.8*gap;
  return {utility,power,hp,points,actions,plan,follow};
}

// A strong boost to the other spell can be undervalued by an isolated
// attack estimate. Revisit the equipment after all partners are known.
export function attackLoadout(table:AttackTable,team:Unit[]){
  const attributes=new Map<string,number>();
  for(const a of team)for(const m of a.spells)attributes.set(m.attr,(attributes.get(m.attr)??0)+1);
  return team.map((original,i)=>{
    let best=original,high=-Infinity;
    for(const a of table.byId[original.id]){
      let mask=0;
      for(let j=0;j<team.length;j++)if(j!==i)mask|=a.link[team[j].who];
      const p=a.profiles[mask];
      let share=0;
      for(const m of a.spells){
        share+=.55*m.priority;
        for(const effect of m.effects){
          if(!effect.both)continue;
          if(effect.attr&&(attributes.get(effect.attr)??0)<=original.spells.filter(s=>s.attr===effect.attr).length)continue;
          if(effect.type==='cleanse')share+=table.unified?1:0;
          else share+=.5+Math.min(1.5,effect.amount*(effect.type==='critical'?3:5));
        }
      }
      // A multi-hit spell can score an extra combo on both cycles. Give
      // one such loadout a chance even when its raw power is slightly lower.
      const combo=!table.unified&&a.spells.every(s=>s.hits>1)&&a.spells.some(s=>s.effects.length)?6:0;
      const value=p.power+.22*p.hp+3*p.chain+3.1*share+1.4*p.bonus+combo;
      if(value>high){high=value;best=a;}
    }
    return best;
  });
}

function prepare(input:SearchInput,catalog:Catalog,ids:string[],stop:()=>boolean){
  if(input.preset.kind!=='ATTACK'||stop())return;
  const e=encounter(input,ids),unified=e.unified;
  const excluded=new Set(input.excludedSupportNames);
  const guests=unified?input.supports.filter(c=>!excluded.has(c.name)):[];
  if(input.roster.length<(unified?4:5)||(unified&&!guests.length))return;
  const chars=new Map([...new Set<string>(Object.values(catalog).map(c=>c.chara))].map((name,i)=>[name,i]));
  const canFinish=createCompletionCheck(input,catalog,input.roster,guests);
  let index=0;
  const byName=[new Map<string,Unit[]>(),new Map<string,Unit[]>()];
  const byId:Unit[][]=[];
  const parsedByName=new Map<string,ReturnType<typeof parseMagicBuffsFromEtc>>();
  const pool=(raw:SearchInput['roster'],support:boolean)=>{
    const list:Unit[]=[];
    for(const c of raw){
      if(stop())break;
      if(byName[+support].has(c.name))continue;
      const item=catalog[c.name],id=index++;
      let parsed=parsedByName.get(c.name);
      if(!parsed){
        parsed=parseMagicBuffsFromEtc(item,{allowM3:true});
        parsedByName.set(c.name,parsed);
      }
      const options:Unit[]=[];
      for(const card of cardVariants(c,item.rare,support))options.push(equip(card,id,item,e,chars,parsed));
      list.push(...options);
      byName[+support].set(c.name,options);
      byId.push(options);
    }
    return list;
  };
  const own=pool(input.roster,false),support=pool(guests,true);
  if(stop())return;
  const rules=(input.preset.specialChallenges??[]).filter(c=>ids.includes(c.id)).flatMap(c=>c.effects);
  const target=rules.reduce((value,e)=>e.kind==='enemyMaxHp'&&e.value?e.value:value,input.preset.enemyHp);
  return {own,support,byName,byId,catalog,ids,unified,canFinish,pressure:e.incoming,target:Math.max(1,target/1000)};
}
export type AttackTable=NonNullable<ReturnType<typeof prepare>>;
const tables=new WeakMap<SearchInput,AttackTable>();
export function attackTable(input:SearchInput,catalog:Catalog,ids:string[],stop:()=>boolean){
  if(stop())return;
  const cached=tables.get(input);
  if(cached?.catalog===catalog&&ids.length===cached.ids.length&&ids.every(id=>cached.ids.includes(id)))return cached;
  const table=prepare(input,catalog,ids,stop);
  if(table)tables.set(input,table);
  return table;
}

export function* attackProposals(input:SearchInput,catalog:Catalog,nonce:string,stop:()=>boolean,lane:number):Generator<Candidate>{
  const ids=challengeVariants(input)[0];
  const table=attackTable(input,catalog,ids,stop);
  if(!table)return;
  const {own,support,unified,canFinish}=table;
  const speed=lane%2===1;
  const seen=new Set<string>();
  const rng=formationRandom(nonce+'/attack/'+lane);
  // In a high-pressure exam, a balanced team can get enough actions to KO
  // even if every uncompromising damage build retires. In a regular exam,
  // action count and scoring buffs usually matter more than excess HP.
  const health=unified?[1.3,.55,1.9,.78,1.15,.36]:[.01,.01,.20,.03,.15,.02];
  const chain=unified?[3.6,1.5,2.5,6,.4,3.0]:[.3,.6,1,2,5,.5];
  const buffWeight=[2.5,4.7,1.8,3.4,2,.65];
  for(let round=0;round<10&&!stop();round++){
    // Even and odd workers keep complementary objectives. On a strong
    // roster, a lower clear rate with an earlier KO can win a 300-game set.
    const route=(2*round+lane)%health.length;
    const path=speed&&round%3===1;
    const style={health:health[route],chain:chain[route],buff:unified?.65:buffWeight[route],noise:round<3?0:round*.85,path};
    const width=path?64:round<2?30:40,borrow=unified?(round?Math.floor(5*rng()):(lane%2)*4):-1;
    let beam:Row[]=[{team:[],score:0}];
    for(let j=0;j<5;j++){
      const next:Row[]=[];
      for(const {team} of beam){
        if(stop())return;
        next.push(...extend(team,borrow===j?support:own,style,j===0?width:8,rng,canFinish));
      }
      beam=prune(next,width);
    }
    const changed:Row[]=[];
    for(const row of beam.slice(0,12)){
      let current=row;
      for(const a of row.team){
        if(stop())return;
        const other=current.team.filter(b=>b.id!==a.id);
        const next=extend(other,a.card.support?support:own,{...style,noise:0,path:false},1,rng,canFinish)[0];
        if(next)current=next;
      }
      changed.push(current);
    }
    const candidates=prune([...changed,...beam],width);
    const ranked:{c:Candidate;team:Unit[];layout?:ReturnType<typeof attackLayout>}[]=[];
    const useLayout=speed||round>0;
    for(const {team,score} of candidates){
      if(stop())return;
      const sorted=team.slice().sort((a,b)=>a.id-b.id);
      const cards=sorted.map(t=>t.card);
      if(!candidateSatisfiesConstraints(input,{cards},catalog))continue;
      const c=withPolicy({cards,challengeIds:ids,cost:0,estimate:score,policy:'effects-duo',id:''},'effects-duo');
      if(seen.has(c.id))continue;
      const layout=useLayout?attackLayout(table,sorted,!unified&&speed&&round%3===0):undefined;
      ranked.push({c,team:sorted,layout});
      if(ranked.length>=(useLayout?24:10))break;
    }
    if(useLayout)ranked.sort((a,b)=>b.layout!.utility-a.layout!.utility);
    let offered=0;
    for(const {c,team,layout} of ranked){
      if(stop())return;
      if(seen.has(c.id))continue;
      seen.add(c.id);
      yield c;
      if(stop())return;
      offered++;
      if(offered===1){
        const cards=attackLoadout(table,team).map(a=>a.card);
        const alternate=withPolicy({...c,cards},c.policy);
        if(!seen.has(alternate.id)){
          seen.add(alternate.id);
          yield alternate;
          if(stop())return;
          offered++;
        }
      }
      if(!unified&&speed&&layout&&offered<=3){
        const extra=Math.max(0,Math.min(5,Math.ceil(layout.actions/2)-5));
        yield withPlan(c,[...layout.plan,...layout.follow.slice(0,extra)],'turn');
        offered++;
      }
      if(offered>=(speed?6:8))break;
    }
  }
}
