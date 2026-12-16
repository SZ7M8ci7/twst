import {basicSpace,type BasicSpace} from './v8Basic';
import {candidateSatisfiesConstraints,challengeVariants,withPlan,withPolicy} from './variants';
import {canonicalFormation} from './v9Identity';
import type {SearchInput,Candidate} from './types';
import type {Catalog} from './candidateGenerator';
import {parseMagicBuffsFromEtc} from '@/utils/buffParser';

type Kit=BasicSpace['own'][number];
type Spell=Kit['spells'][number];
type Pair={a:Kit;i:number;b:Kit;j:number;weight:number};
type Line={slots:Kit[];casts:number[];value:number};
const index=(u:Kit)=>u.spells.findIndex(x=>x.m===2);
const weight=(u:Kit)=>u.strength[u.possible].total+4*u.strength[u.possible].bonus;
const label=(u:Kit)=>u.card.name+Number(u.card.support);
const available=(u:Kit,group:Kit[])=>!group.some(t=>t.card.support&&u.card.support||label(t)===label(u));
const unique=(items:Kit[],limit:number)=>{
  const kept:Kit[]=[],seen=new Set<string>();
  for(const u of items.sort((a,b)=>weight(b)-weight(a))){
    if(seen.has(label(u)))continue;
    seen.add(label(u));kept.push(u);
    if(kept.length===limit)break;
  }
  return kept;
};

// A DUO can benefit from a personal setup on turn 2 and a separate
// two-spell setup on turn 3. The companion's other spell is then free
// to trigger an earlier DUO. Keep this less frequent pattern as a separate
// proposal source, outside the score and draw simulation.
function pairs(space:BasicSpace,stop:()=>boolean){
  const {e,hit,own,borrowed}=space;
  const options:Pair[]=[];
  const byWho=new Map<number,Kit[]>();
  for(const b of own.concat(borrowed)){
    if(!byWho.has(b.who))byWho.set(b.who,[]);
    byWho.get(b.who)!.push(b);
  }
  for(const a of own.concat(borrowed)){
    if(stop())return [];
    const i=index(a);
    if(i<0||a.partner<0||a.spells[i].edge<.5)continue;
    const p=hit(e,a.strength[a.possible],a.spells,i,true,true,undefined,a.spells[i^1]);
    if(p<e.hp*.18)continue;
    for(const b of byWho.get(a.partner)??[]){
      if(!available(b,[a])||Number(a.card.support)+Number(b.card.support)!==Number(!!borrowed.length))continue;
      const spare=index(b);
      if(spare<0||b.partner<0)continue;
      const j=spare^1;
      const peak=hit(e,a.strength[a.bits[b.who]],a.spells,i,true,true,b.spells[j],a.spells[i^1]);
      const score=.74*peak+.26*p+1.45*b.spells[spare].edge+1.05*a.spells[i^1].edge+.032*weight(b);
      options.push({a,b,i,j,weight:score});
    }
  }
  const groups=new Set<string>(),fins=new Map<string,number>(),out:Pair[]=[];
  for(const t of options.sort((a,b)=>b.weight-a.weight)){
    const k=label(t.a),key=k+'|'+label(t.b);
    const count=fins.get(k)??0;
    if(groups.has(key)||count>=4)continue;
    out.push(t);groups.add(key);fins.set(k,count+1);
    if(out.length===16)break;
  }
  return out;
}

function price(space:BasicSpace,pair:Pair,c:Kit,d:Kit,f:Kit,aid:Spell,setup:Spell):Line{
  const {hit,e}=space;
  const {a,i,b,j}=pair;
  const slots=[a,b,c,d,f];
  const stats=slots.map(t=>t.strength[slots.reduce((m,x)=>t===x?m:m|t.bits[x.who],0)]);
  const unit=(x:number)=>slots[x>>1];
  const spell=(x:number)=>unit(x).spells[x&1];
  const duo=(x:number,y:number)=>spell(x).m===2&&unit(x).partner===unit(y).who;
  const atk=(x:number,y:number,follow=false,helper?:Spell)=>hit(e,stats[x>>1],unit(x).spells,x&1,duo(x,y),false,
    follow?spell(y):undefined,undefined,helper,unit(x)===unit(y));
  const order=(x:number,y:number)=>{
    const l=atk(x,y)+atk(y,x,true),r=atk(y,x)+atk(x,y,true);
    return l>=r?{u:x,v:y,p:l}:{u:y,v:x,p:r};
  };
  const prep=i^1,mate=2+j;
  const q=order(mate^1,6+index(d)),w=order(prep,8+index(f)),v=order(4,5);
  const before=atk(mate,i,false,aid);
  const peak=hit(e,stats[0],a.spells,i,true,true,b.spells[j],setup,aid);
  const casts=[q.u,q.v,w.u,w.v,v.u,v.v,mate,i];
  let element=0,duos=0;
  for(let k=0;k<8;k++){
    element+=spell(casts[k]).edge;
    duos+=Number(duo(casts[k],casts[k^1]));
  }
  const expected=e.hp+e.recover*7;
  const damage=e.early*(q.p+w.p)+v.p+before;
  const hp=stats.reduce((s,h)=>s+h.hp+h.sustain,0);
  const penalty=Math.max(0,e.incoming*(8-.45*element)-hp);
  const gap=expected-damage;
  const gain=expected+peak+1.5*element+3*duos;
  const value=gain-.95*Math.max(0,gap-.026*expected)-1.14*Math.max(0,-gap-.019*expected)-
    .14*Math.abs(gap-.006*expected)-.55*penalty;
  return {slots,casts,value};
}

export function boostedTeams9(input:SearchInput,catalog:Catalog,stop:()=>boolean,limit=12){
  const result:Candidate[]=[];
  if(input.preset.kind!=='BASIC'||stop()||limit<=0)return result;
  const ids=challengeVariants(input)[0];
  const space=basicSpace(input,catalog,stop,ids);
  if(!space||space.e.mixed||space.e.freeze)return result;
  const candidates=space.own.filter(k=>k.spells.every(m=>m.boosts.some(x=>x.lasting&&x.shared&&
    (x.damage>0||x.atk>0||x.crit>0))));
  if(!candidates.length)return result;
  // A buff on the third turn can reach another card only if it is
  // party-wide or on the opponent. A self buff used on turn 2 has
  // to last three turns. Match the original descriptors in spell order.
  const saved=[new Map<Spell,Spell>(),new Map<Spell,Spell>()];
  const prior=(u:Kit,m:Spell,personal:boolean)=>{
    const cache=saved[Number(personal)];
    let spell=cache.get(m);
    if(!spell){
      const list=parseMagicBuffsFromEtc(catalog[u.card.name],{allowM3:true}).filter(x=>x.magicOption==='M'+m.m);
      spell={...m,boosts:m.boosts.filter((x,i)=>personal?(list[i]?.durationTurns??1)>=3:
        x.lasting&&(!!x.exposure||list[i]?.targetType==='allyAll'))};
      cache.set(m,spell);
    }
    return spell;
  };
  const opportunities:Line[]=[];
  const closers=pairs(space,stop);
  let work=0;
  for(const pair of closers){
    const {a,b,i}=pair;
    const attr=a.spells[i].attr,setup=prior(a,a.spells[i^1],true);
    const helpers=candidates.map(c=>{
      const each=c.spells.map(m=>prior(c,m,false).boosts.filter(x=>!x.attr||x.attr===attr));
      const boosts=each.every(xs=>xs.some(b=>b.damage>0||b.atk>0||b.crit>0))?each.flat():[];
      const synergy=boosts.reduce((s,x)=>s+x.damage+x.atk+x.crit*.3,0);
      return {c,aid:{...c.spells[0],boosts},synergy};
    }).filter(x=>x.synergy>0&&available(x.c,[a,b])).sort((x,y)=>y.synergy-x.synergy||weight(y.c)-weight(x.c));
    const spare=space.own.filter(t=>t.partner>=0&&available(t,[a,b]));
    const duos=unique(spare.filter(t=>t.partner===b.who&&t.who===b.partner),6);
    if(!duos.length)continue;
    const start=unique(spare.filter(t=>t.partner===a.who),9);
    for(const {c,aid} of helpers.slice(0,8)){
      for(const d of duos)for(const f of start){
        if((work++&31)===0&&stop())return result;
        if(!available(d,[c])||!available(f,[d,c]))continue;
        const line=price(space,pair,c,d,f,aid,setup);
        if(!candidateSatisfiesConstraints(input,{cards:line.slots.map(t=>t.card)},catalog))continue;
        opportunities.push(line);
      }
    }
  }
  const families=new Set<string>();
  const ordered=opportunities.sort((a,b)=>b.value-a.value);
  for(const line of ordered){
    if(stop())return result;
    const cards=line.slots.map(t=>t.card);
    const family=line.slots.map(label).sort().join('/');
    if(families.has(family))continue;
    families.add(family);
    const spells=line.casts.map(x=>(x>>1)+'-M'+line.slots[x>>1].spells[x&1].m);
    const plan=Array.from({length:4},(_,k):[string,string]=>[spells[2*k],spells[2*k+1]]);
    const raw=withPolicy({cards,cost:0,policy:'effects-tail',estimate:line.value,challengeIds:ids,id:''},'effects-tail');
    result.push(canonicalFormation(withPlan(raw,plan,'flexible')));
    if(result.length===limit)break;
  }
  return result;
}
