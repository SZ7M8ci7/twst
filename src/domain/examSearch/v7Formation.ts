import model from '@/assets/examModels/formation-v7.json';
import { getBuddyStatusForCharacter, getBuddyStatusSummary, type BuddyAttribute } from '@/utils/buddyEffects';
import { recalculateATK, recalculateHP, magicDict, healDict, healContinueDict, atkbuffDict, dmgbuffDict } from '@/utils/calculations';
import { parseMagicBuffsFromEtc } from '@/utils/buffParser';
import { criticalRatePowerScale } from '@/utils/criticalRates';
import { evasionRateByPower } from '@/utils/evasionRates';
import { candidateSatisfiesConstraints, cardVariants, challengeVariants, examUsesSupport, withPolicy } from './variants';
import { createCompletionCheck } from './completion';
import { formationRandom } from './learnedFormation';
import type { Candidate, PolicyKind, SearchCard, SearchInput } from './types';
import type { Catalog } from './candidateGenerator';

type Kind=SearchInput['preset']['kind'];
const policies:Record<Kind,PolicyKind>={BASIC:'effects-tail',ATTACK:'effects-duo',DEFENCE:'effects-score'};
export const formation7Features=['damage','hp','recovery','defence','advantage','duo','boost','critical','protection','peak','damageCovered','hpCovered'];
// Prior in the units of a 1,000 HP / damage change. Paired preferences fit a
// bounded correction to prevent unlikely high-scoring examples dominating a role.
export const formation7Prior:Record<Kind,number[]>={
  BASIC:   [.07,.008,.01,.01,.5,2.6,.45,.7,.6,1,.34,.14],
  ATTACK:  [.34,.014,.015,.04,.95,.7,1.35,.55,.65,.14,.65,.38],
  DEFENCE: [.015,1,.86,1,1,.12,.14,.17,.9,.06,.26,.04],
};
const beats:Record<string,string>={火:'木',木:'水',水:'火'};
const edge=(a:string,b:string)=>beats[a]===b?1:beats[b]===a?-1:0;
const kinds=['curse','freeze','blind','burn'];
const effects=['playerCurse','playerFreeze','playerBlind','playerBurn'];
const immunities=['呪い無効','凍結無効','暗闇無効','やけど無効'];

function exam(input:SearchInput,ids:string[]){
  const p=input.preset;
  const actions=p.enemies.flatMap(e=>e.actions);
  const rules=(p.specialChallenges??[]).filter(c=>ids.includes(c.id)).flatMap(c=>c.effects);
  const present=kinds.map((k,i)=>actions.some(a=>a.effectKind===k)||rules.some(r=>r.kind===effects[i]));
  const healing=rules.reduce((v,r)=>v+(r.kind==='enemyContinueHeal'?(r.value??0)*(r.duration??1):0),0);
  const hp=rules.reduce((v,r)=>r.kind==='enemyMaxHp'&&r.value?r.value:v,p.enemyHp)+healing;
  const attack=actions.reduce((s,a)=>s+a.estimatedDamage,0)/Math.max(1,actions.length);
  const pressure=rules.reduce((s,r)=>s+(['enemyAttackUp','playerDamageTakenUp'].includes(r.kind)?(r.value??0)*Math.min(5,r.duration??1)/500:0),1);
  const match=new Map(['火','水','木','無'].map(attr=>{
    const ratio=actions.reduce((s,a)=>s+edge(attr,a.element??p.enemyElement),0)/Math.max(1,actions.length);
    const resist=actions.reduce((s,a)=>s+edge(attr,a.element??p.enemyElement)*a.estimatedDamage,0)/Math.max(1,actions.length);
    const nullified=rules.some(r=>r.kind==='enemyDamageNull'&&r.attribute===attr);
    return [attr,{ratio,resist:resist/1000,scale:(1+.5*ratio)*(attr==='無'?1.1:1)*(nullified?.65:1)}];
  }));
  return {kind:p.kind,damageGoal:hp/1000,hpGoal:(p.kind==='ATTACK'?10:8)*attack*pressure/1000,
    attack:attack*pressure/1000,present,match};
}
type Exam=ReturnType<typeof exam>;
interface Node {
  card:SearchCard;
  who:number;
  link:Uint8Array;
  x:number[][];
  linear:number[];
  possible:number;
}

// For a fixed spell pair, only the three partners and the DUO target affect
// its profile. Resolve the at most 16 activation states just once.
function profile(c:SearchCard,raw:Catalog[string],e:Exam,chars:Map<string,number>,
  parsed:ReturnType<typeof parseMagicBuffsFromEtc>):Node {
  const who=chars.get(raw.chara)!;
  const link=new Uint8Array(chars.size);
  const atk=recalculateATK(raw,c.level,c.totsu===4)/1000;
  const hp=recalculateHP(raw,c.level,c.totsu===4)/1000;
  const statuses:number[]=[];
  const protect=(s:string)=>immunities.reduce((v,k,i)=>v+Number(e.present[i]&&s.includes(k))*(i===0?1:1<<i),0);
  const partners=[] as ReturnType<typeof getBuddyStatusSummary>[];
  for(let k=1;k<=3;k++){
    const target=chars.get(raw['buddy'+k+'c']);
    if(target==null)continue;
    const s=getBuddyStatusForCharacter(raw,k,{totsu:c.totsu,isActive:true});
    link[target]|=1<<partners.length;
    partners.push(getBuddyStatusSummary(s,c.buddyLevels[k-1]));
    statuses.push(protect(s));
  }
  const duo=chars.get(raw.duo);
  const duoBit=duo!=null&&raw.rare==='SSR'&&c.magicLevels[1]>=5&&c.selectedMagic.includes(2)?1<<partners.length:0;
  if(duoBit&&duo!=null)link[duo]|=duoBit;
  let heal=0,regen=0,guard=0,advantage=0,boost=0,crit=0,shield=0,cleanse=0;
  const spells=c.selectedMagic.map(m=>{
    const lv=c.magicLevels[m-1],attr=raw['magic'+m+'atr'] as BuddyAttribute,pow=String(raw['magic'+m+'pow']??'');
    const match=e.match.get(attr)??{ratio:0,resist:0,scale:1};
    const active=parsed.filter(b=>b.magicOption==='M'+m);
    let power=0;
    const text=String(raw['magic'+m+'heal']??'');
    const instant=text.replace(/継続回復/g,'').match(/回復\(([^)]+)\)/);
    if(instant&&!active.some(b=>b.buffOption==='回復'))heal+=atk*(healDict['回復('+instant[1]+')'+lv]??0);
    const continuous=text.match(/継続回復\(([^)]+)\)/);
    if(continuous&&!active.some(b=>b.buffOption==='継続回復'))regen+=3*(healContinueDict['継続回復('+continuous[1]+')'+lv]??0);
    for(const b of active){
      const d=Math.min(5,b.durationTurns??1),key='('+b.powerOption+')'+lv;
      const ally=b.targetType==='allyAll'?3:b.targetType==='allySelected'?1.6:1;
      const exposure=1+.42*(d-1);
      switch(b.buffOption){
        case '回復': heal+=atk*(healDict['回復'+key]??0)*ally;break;
        case '継続回復': regen+=(healContinueDict['継続回復'+key]??0)*Math.min(3,d)*ally;break;
        case '回避': {
          const chance=(evasionRateByPower[b.powerOption]??14.8)/100;
          guard+=Math.min(1,.22+chance)*exposure*(e.attack+3.2);break;
        }
        case '暗闇':case '被ダメージDOWN':case '属性被ダメージDOWN':
        case 'ATKDOWN':case 'ダメージDOWN':case '属性ダメDOWN':
          guard+=.25*exposure*(e.attack+1.6);break;
        case 'デバフ解除': cleanse+=ally;break;
        case 'ATKUP':case 'ダメージUP':case '属性ダメUP': {
          const amount=b.buffOption==='ATKUP'?atkbuffDict['ATKUP'+key]:dmgbuffDict[(b.attributeOption?'属性ダメUP':'ダメUP')+key];
          const applies=!b.attributeOption||b.attributeOption===attr;
          if(applies)power+=Number(amount??0);
          boost+=exposure*ally*(applies?1:.5)*(.6+Number(amount??0));break;
        }
        case 'クリティカル': {
          const rate=(criticalRatePowerScale[b.powerOption]??0)/100;
          power+=.25*rate;crit+=Math.sqrt(rate)*exposure*ally;break;
        }
      }
      shield|=protect(b.buffOption);
    }
    const hits=pow.includes('3連')?2.4:pow.includes('連')?1.8:1;
    const base=atk*match.scale*(1+power);
    advantage+=match.ratio;
    guard+=.55*match.resist;
    return {attr,damage:base*hits*(magicDict[pow+'Lv'+lv]??1),duo:m===2?base*2.4*(magicDict['デュオ魔法Lv'+lv]??1):0};
  });
  const x:number[][]=[];
  const masks=1<<(partners.length+Number(!!duoBit));
  for(let mask=0;mask<masks;mask++){
    let atkUp=0,hpUp=0,restore=regen,critUp=1,b0=0,b1=0,immune=shield;
    for(let j=0;j<partners.length;j++)if(mask&(1<<j)){
      const b=partners[j];
      atkUp+=b.atkRate;hpUp+=b.hpRate;restore+=3*b.continueHealRate;
      b0+=b.damageRate+(b.attributeDamageRates[spells[0].attr]??0);
      b1+=b.damageRate+(b.attributeDamageRates[spells[1].attr]??0);
      critUp=Math.max(critUp,b.criticalMultiplier);
      immune|=statuses[j];
    }
    const blood=hp*(1+hpUp);
    const recovery=(heal+blood*restore)*(e.present[0]&&!(immune&1)?Math.min(1,.36+.35*cleanse):1);
    const duo=Number(!!(duoBit&mask));
    const scale=(1+atkUp)*critUp;
    const a=scale*(1+b0)*(duo&&spells[0].duo||spells[0].damage);
    const b=scale*(1+b1)*(duo&&spells[1].duo||spells[1].damage);
    const protection=Number(!!(immune&1))+Number(!!(immune&2))+Number(!!(immune&4))+Number(!!(immune&8))+.5*cleanse;
    x.push([a+b,blood,recovery,guard,advantage,duo,boost,crit+4*(critUp-1),protection,Math.max(a,b)]);
  }
  return {card:c,who,link,x,linear:[],possible:0};
}

const charsFor=(catalog:Catalog)=>new Map([...new Set<string>(Object.values(catalog).map(c=>c.chara))].map((c,i)=>[c,i]));
function active(a:Node,team:Node[]){
  let mask=0;
  for(let j=0;j<team.length;j++)if(team[j]!==a)mask|=a.link[team[j].who];
  return mask;
}
// Offline trainer uses the same partner activation and feature definitions.
export function describeFormation7(input:SearchInput,catalog:Catalog,c:Candidate){
  const e=exam(input,c.challengeIds),chars=charsFor(catalog);
  const team=c.cards.map(card=>profile(card,catalog[card.name],e,chars,parseMagicBuffsFromEtc(catalog[card.name],{allowM3:true})));
  const features=Array(12).fill(0);
  for(const a of team){
    const x=a.x[active(a,team)];
    for(let j=0;j<9;j++)features[j]+=x[j];
    features[9]=Math.max(features[9],x[9]);
  }
  features[10]=Math.min(features[0],e.damageGoal);
  features[11]=Math.min(features[1]+features[2]+features[3],e.hpGoal);
  return features;
}

// A few independent objective directions prevent a high-HP anchor crowding out
// a finishing spell, or a single high-burst card crowding out a longer DUO chain.
function views(e:Exam,modelWeights:number[]){
  const fit=modelWeights.slice();
  const prior=formation7Prior[e.kind];
  const alt=prior.map((x,i)=>(x+fit[i])*.5);
  const second=alt.slice(),third=alt.slice();
  if(e.kind==='DEFENCE'){
    second[10]=.54;second[0]=.06;second[9]=.17;
    third[10]=.09;third[1]=1.05;third[2]=1.04;third[3]=1.23;
  }else if(e.kind==='BASIC'){
    second[9]=1.64;second[6]*=1.45;second[7]*=1.4;
    third[5]=5.3;third[4]=1.8;third[11]=.48;
  }else{
    second[10]=1.1;second[0]=.58;second[5]=.85;
    third[11]=1.12;third[1]=.08;third[2]=.13;third[3]=.24;
  }
  return [fit,second,third,prior];
}

function linear(x:number[],w:number[]){
  let v=0;
  for(let j=0;j<9;j++)v+=x[j]*w[j];
  return v;
}

type Improve=(parent:Candidate,round:number,offer:(c:Candidate)=>boolean)=>void;
export interface V7Neighborhood { improve?:Improve; linked?:(style:number)=>Candidate[] }

// Search sets of characters first. Given the other four characters, each
// slot's active buddy/DUO mask is fixed and its best card + spells can be
// chosen without enumerating the Cartesian product of the five inventories.
function linkedTeams(e:Exam,own:Node[],support:Node[],ids:string[],stop:()=>boolean,style:number){
  const df=e.kind==='DEFENCE',bs=e.kind==='BASIC',guest=!!support.length;
  const utility=(x:number[])=>df
    ?guest?x[1]+(style?.55:.23)*x[2]+(style?.64:.31)*x[3]+(style?.13:.20)*x[0]+.46*x[8]+(style?.6:1.5)*x[5]+.26*x[9]
      :x[1]+(style?.5:.09)*x[2]+(style?.56:.23)*x[3]+.018*x[0]+.08*x[8]
    :bs?x[5]*(style?7:3.8)+1.55*x[4]+.065*x[0]+.52*x[6]+.47*x[7]+.055*x[1]
    :x[5]*(style?2:16)+x[0]*.52+x[4]*1.3+x[6]*1.5+x[7]+x[8]+.05*x[1];
  const group=(pool:Node[])=>{
    const rows:{a:Node;v:number[]}[][]=[];
    for(const a of pool)(rows[a.who]??=[]).push({a,v:a.x.map(utility)});
    return rows;
  };
  const groups=group(own),last=guest?group(support):groups;
  const best=(g:typeof groups,limit:number)=>g.flatMap((rows,i)=>rows?.length?
    [{i,top:Math.max(...rows.map(r=>Math.max(...r.v)+.25*r.v[0]))}]:[])
    .sort((a,b)=>b.top-a.top).slice(0,limit).map(o=>o.i);
  const names=best(groups,guest?20:24),fifth=guest?best(last,27):names;
  const hits:{score:number;team:Node[]}[]=[];
  const who=[0,0,0,0,0],team:Node[]=[];
  let low=-Infinity;
  function evaluate(){
    let sum=0,hp=0,damage=0,peak=0;
    for(let k=0;k<5;k++){
      const options=(k===4?last:groups)[who[k]];
      let pick:Node|undefined,high=-Infinity,mask=0;
      for(let j=0;j<options.length;j++){
        const item=options[j],link=item.a.link;
        const active=(k===0?0:link[who[0]])|(k===1?0:link[who[1]])|(k===2?0:link[who[2]])|
          (k===3?0:link[who[3]])|(k===4?0:link[who[4]]);
        const value=item.v[active]+(bs?.3*item.a.x[active][9]:0);
        if(value>high){high=value;pick=item.a;mask=active;}
      }
      if(!pick)return;
      team[k]=pick;
      const x=pick.x[mask];
      sum+=high;damage+=x[0];hp+=x[1]+x[2]+x[3];peak=Math.max(peak,x[9]);
    }
    if(bs)sum+=peak*1.25;
    // Buffs, missed DUOs and an unused last spell can leave a nominally
    // sufficient defensive team short of a KO in a challenge exam.
    if(df&&guest){
      const target=e.damageGoal*(style?1.18:1.10);
      sum-=(style?.13:.20)*Math.max(0,damage-target);
      sum-=1.15*Math.max(0,target-damage);
      sum+=.14*peak;
    }else sum-=Math.max(0,e.damageGoal-damage)*(df?.22:.47);
    if(!df)sum-=Math.max(0,e.hpGoal-hp)*.25;
    if(sum<=low)return;
    hits.push({score:sum,team:team.slice()});
    if(hits.length>=48){
      hits.sort((a,b)=>b.score-a.score);hits.length=32;low=hits[31].score;
    }
  }
  outer:for(let i=0;i<names.length;i++){
    who[0]=names[i];
    for(let j=i+1;j<names.length;j++){
      if(stop())break outer;
      who[1]=names[j];
      for(let k=j+1;k<names.length;k++){
        who[2]=names[k];
        for(let l=k+1;l<names.length;l++){
          who[3]=names[l];
          for(let m=guest?0:l+1;m<fifth.length;m++){who[4]=fifth[m];evaluate();}
        }
      }
    }
  }
  return hits.sort((a,b)=>b.score-a.score).slice(0,32).map(h=>{
    const policy=policies[e.kind],cards=h.team.map(a=>a.card);
    return withPolicy({cards,challengeIds:ids,policy,cost:0,estimate:h.score,id:''},policy);
  });
}

// Fix three slots. For each pair of characters the five buddy masks are
// known even before their cards and spells have been chosen. Cache the two
// new cards' best responses against those masks, including the guest slot.
function neighborhood(e:Exam,own:Node[],support:Node[],objectives:number[][],stop:()=>boolean):Improve{
  const all=own.concat(support);
  const key=(c:SearchCard)=>Number(c.support)+c.name+'/'+c.selectedMagic.join();
  const byKey=new Map(all.map(a=>[key(a.card),a]));
  const people=[...new Set(all.map(a=>a.who))];
  const positions=[[0,4],[2,4],[1,3],[1,4],[0,2],[3,4],[0,1],[2,3],[0,3],[1,2]];
  return (parent,round,offer)=>{
    const team=parent.cards.map(c=>byKey.get(key(c))!);
    if(team.some(a=>!a))return;
    const w=objectives[(round+1)%objectives.length].slice();
    if(e.kind==='BASIC'){
      w[5]=round%2?6:10;
      w[4]+=1;w[9]=round%3===2?1.4:.67;
      w[0]=0;w[10]=.38;
    }else if(e.kind==='ATTACK'){
      w[5]+=round%2?2:5;w[6]+=1.5;w[7]+=1;
    }else{
      w[10]=round%3===1?.28:.08;
      w[1]+=round%2?.33:.05;w[2]+=round%2?0:.48;
    }
    const value=(x:number[])=>linear(x,w)+w[9]*x[9]*.42;
    for(let step=0;step<3&&!stop();step++){
      const [i,j]=positions[((round-2)*3+step)%positions.length];
      const fixed=team.filter((_,k)=>k!==i&&k!==j);
      const options=(pool:Node[])=>{
        const table:Node[][]=[],best:number[][]=[];
        for(const a of pool){
          if(!a.card.support&&fixed.some(f=>!f.card.support&&f.card.name===a.card.name))continue;
          const mask=active(a,fixed),row=table[a.who]??=[],scores=best[a.who]??=[];
          for(const who of people){
            const score=value(a.x[mask|a.link[who]]);
            if(score>(scores[who]??-Infinity)){scores[who]=score;row[who]=a;}
          }
        }
        return table;
      };
      const left=options(team[i].card.support?support:own);
      const right=team[i].card.support===team[j].card.support?left:options(team[j].card.support?support:own);
      if(stop())break;
      const ranked:{a:Node;b:Node;score:number}[]=[];
      for(const u of people)for(const v of people){
        if(left===right&&v<=u)continue;
        const a=left[u]?.[v],b=right[v]?.[u];
        if(!a||!b)continue;
        const edit=[...fixed,a,b];
        let score=0,sp=0,hp=0,peak=0;
        for(const node of edit){
          const x=node.x[active(node,edit)];
          score+=linear(x,w);sp+=x[0];hp+=x[1]+x[2]+x[3];peak=Math.max(peak,x[9]);
        }
        score+=w[9]*peak+w[10]*Math.min(e.damageGoal,sp)+w[11]*Math.min(e.hpGoal,hp);
        ranked.push({a,b,score});
      }
      let n=0;
      for(const {a,b} of ranked.sort((a,b)=>b.score-a.score).slice(0,22)){
        const cards=parent.cards.slice();
        cards[i]=a.card;cards[j]=b.card;
        if(offer(withPolicy({...parent,cards},parent.policy))&&++n>=5)break;
      }
    }
  };
}

/** Select the five cards and equipped magic jointly. No battle seeds or
 * predicted scores from the subsequent screen are exposed to this function. */
export function* v7Formation(input:SearchInput,catalog:Catalog,nonce:string,stop:()=>boolean,local?:V7Neighborhood):Generator<Candidate>{
  if(stop())return;
  const unified=examUsesSupport(input.preset);
  const excluded=new Set(input.excludedSupportNames);
  const guests=unified?input.supports.filter(c=>!excluded.has(c.name)):[];
  if(input.roster.length<(unified?4:5)||(unified&&!guests.length))return;
  const ids=challengeVariants(input)[0];
  if(!ids)return;
  const e=exam(input,ids),chars=charsFor(catalog);
  const key=(unified?'unified/':'normal/')+e.kind;
  const models:Record<string,number[]>=model.models;
  const fit=models[key];
  if(!fit||fit.length!==formation7Features.length||model.features.join()!==formation7Features.join())
    throw new Error('Missing or incompatible V7 formation policy.');
  const objectives=views(e,fit),rng=formationRandom(nonce+'/v7');
  const canFinish=createCompletionCheck(input,catalog,input.roster,guests);
  const parsed=new Map<string,ReturnType<typeof parseMagicBuffsFromEtc>>();
  const pool=(roster:SearchInput['roster'],support:boolean)=>{
    const group:Node[]=[];
    for(const raw of roster){
      if(stop())break;
      const c=catalog[raw.name];
      let buffs=parsed.get(raw.name);
      if(!buffs){buffs=parseMagicBuffsFromEtc(c,{allowM3:true});parsed.set(raw.name,buffs);}
      for(const card of cardVariants(raw,c.rare,support)){
        const a=profile(card,c,e,chars,buffs);
        // Only reachable links can carry a future-selection bonus.
        for(const x of a.x)for(const w of objectives)a.linear.push(linear(x,w));
        group.push(a);
      }
    }
    return group;
  };
  const own=pool(input.roster,false),support=pool(guests,true);
  if(stop()||!own.length)return;
  if(local){
    local.improve=neighborhood(e,own,support,objectives,stop);
    local.linked=style=>linkedTeams(e,own,support,ids,stop,style);
  }
  const teams=new Set<string>(),appearance=new Map<string,number>();
  const partial=Array.from({length:chars.size},()=>new Float64Array(4));
  const allChars=[...new Set(own.concat(support).map(a=>a.who))];
  for(const a of own.concat(support))for(const who of allChars)a.possible|=a.link[who];
  const rawScore=(x:number[],w:number[])=>linear(x,w)+w[9]*x[9]+w[10]*x[0]+w[11]*(x[1]+x[2]+x[3]);
  function roots(pool:Node[],w:number[]){
    const scores=pool.map(a=>({a,q:.60*rawScore(a.x[0],w)+.40*rawScore(a.x[a.possible],w)}));
    const seen=new Set<string>(),winners:Node[]=[];
    for(const {a} of scores.sort((a,b)=>b.q-a.q)){
      if(seen.has(a.card.name)||(canFinish&&!canFinish([a.card])))continue;
      seen.add(a.card.name);winners.push(a);
    }
    return winners;
  }
  const seeds=new Map<number,Node[]>();
  // For a new card in one position, its character alone determines which
  // buddy and DUO links are activated in the other four positions.
  function pick(team:Node[],borrow:boolean,view:number,shake:number){
    if(stop())return;
    const w=objectives[view],n=team.length,slots=objectives.length;
    const covered=e.damageGoal*(n+1)/5,pressure=e.hpGoal*(n+1)/5;
    const oldMasks=team.map(a=>active(a,team));
    for(const who of allChars){
      const r=partial[who];
      let sp=0,hp=0,top=0,s=0;
      for(let i=0;i<n;i++){
        const a=team[i],mask=oldMasks[i]|a.link[who],x=a.x[mask];
        s+=a.linear[mask*slots+view];sp+=x[0];hp+=x[1]+x[2]+x[3];top=Math.max(top,x[9]);
      }
      r[0]=s;r[1]=sp;r[2]=hp;r[3]=top;
    }
    let high=-Infinity,best:Node|undefined;
    const available=borrow?support:own;
    const cards=canFinish?team.map(a=>a.card):[];
    const future=n<4?.18*(4-n)/3:0;
    outer:for(let j=0;j<available.length;j++){
      const a=available[j],r=partial[a.who];
      let mask=0;
      for(let i=0;i<n;i++){
        const c=team[i];
        if(!borrow&&!c.card.support&&a.card.name===c.card.name)continue outer;
        mask|=a.link[c.who];
      }
      const x=a.x[mask],direct=a.linear[mask*slots+view];
      let score=r[0]+direct+w[9]*Math.max(r[3],x[9])+
        w[10]*Math.min(covered,r[1]+x[0])+w[11]*Math.min(pressure,r[2]+x[1]+x[2]+x[3]);
      if(future){
        const p=a.x[a.possible];
        score+=future*(a.linear[a.possible*slots+view]-direct+w[10]*(p[0]-x[0])+w[9]*(p[9]-x[9]));
      }
      if(shake)score+=shake*(rng()-.5-.045*Math.min(12,appearance.get(a.card.name)??0));
      if(score>high&&(!canFinish||canFinish([...cards,a.card]))){high=score;best=a;}
    }
    return best;
  }
  function emit(team:Node[]){
    if(team.length!==5)return;
    const cards=team.map(a=>a.card).sort((a,b)=>Number(a.support)-Number(b.support));
    const key=JSON.stringify(cards.map(c=>[c.support,c.name]).sort());
    if(teams.has(key)||!candidateSatisfiesConstraints(input,{cards},catalog))return;
    teams.add(key);
    for(const c of cards)appearance.set(c.name,(appearance.get(c.name)??0)+1);
    const policy=policies[e.kind];
    return withPolicy({id:'',cards,cost:0,estimate:0,policy,challengeIds:ids},policy);
  }
  for(let route=0;route<144&&!stop()&&teams.size<144;route++){
    const view=route%4,n=Math.floor(route/4);
    const borrowFirst=unified&&(route+n)%2===0;
    const lane=view*2+Number(borrowFirst);
    if(!seeds.has(lane))seeds.set(lane,roots(borrowFirst?support:own,objectives[view]));
    const starts=seeds.get(lane)!;
    if(!starts.length)continue;
    const first=starts[(unified?Math.floor(n/2):n)%starts.length];
    const team=[first];
    const shake=route<8?0:((route%3===0)?3:1.6);
    while(team.length<5){
      const next=pick(team,unified&&!borrowFirst&&team.length===4,view,shake);
      if(!next)break;
      team.push(next);
    }
    if(team.length<5)continue;
    // Optimise each position against the actual other four. Include the
    // original root after their links have been resolved.
    const initial=team.slice();
    for(let j=0;j<5&&!stop();j++){
      const i=(j+1)%5,old=team.splice(i,1)[0];
      team.splice(i,0,pick(team,old.card.support,view,0)??old);
    }
    if(stop())break;
    const result=emit(team);
    if(result)yield result;
    if(teams.size<144){
      const alternate=emit(initial);
      if(alternate)yield alternate;
    }
  }
}
