import {basicSpace,type BasicSpace} from './v8Basic';
import {duoAdjustment,routes} from './v8BasicMoves';
import {candidateSatisfiesConstraints,challengeVariants,withPlan,withPolicy} from './variants';
import type {Candidate,SearchInput} from './types';
import type {Catalog} from './candidateGenerator';

type Option=BasicSpace['own'][number];
interface Variant9 {
  option:Option;
  score:number;
  damage:number;
  largest:number;
  bonus:number;
  life:number;
  crossing:number;
  ready:number;
}
interface Configuration9 {open:Variant9;last:Variant9}
interface Family9 {
  id:number;
  guest:boolean;
  who:number;
  path:Option;
  options:Configuration9[];
  upside:Configuration9;
}
interface Branch9 {
  family:Family9[];
  closing:number;
  score:number;
  team:Option[];
  count:number;
}
const indexOfCard=(card:Option)=>Number(card.card.support)+'/'+card.card.name;
const canonical=(a:Option,b:Option)=>Number(a.card.support)-Number(b.card.support)||a.card.name.localeCompare(b.card.name);

// Opening power and damage beyond the KO have very different values in
// BASIC. Cache a choice of two spells for each role and each possible set
// of active links. The exact firing order is evaluated after five slots.
function families9(space:BasicSpace,stop:()=>boolean){
  const grouped=new Map<string,Option[]>();
  const {hit,e}=space;
  const result:Family9[]=[];
  for(const t of [...space.own,...space.borrowed]){
    const key=indexOfCard(t);
    let bucket=grouped.get(key);
    if(!bucket)grouped.set(key,bucket=[]);
    bucket.push(t);
  }
  for(const pool of grouped.values()){
    if(stop())return [];
    const path=pool.find(a=>a.partner>=0)??pool[0];
    const options:Configuration9[]=[];
    for(let k=0;k<path.strength.length;k++){
      let open:Variant9|undefined,last:Variant9|undefined;
      let peak=-Infinity;
      for(const x of pool){
        const s=x.strength[k&(x.strength.length-1)];
        if(!s)continue;
        const edge=x.spells[0].edge+x.spells[1].edge;
        const life=s.hp+s.sustain+.44*e.incoming*edge;
        const assist=x.spells.reduce((v,a)=>v+a.boosts.reduce((r,b)=>r+
          ((b.shared||b.exposure)&&(!e.freeze||s.immune)?.84*(b.atk+b.damage+.25*b.crit):0),0),0);
        const bonus=s.bonus+assist*7;
        const score=bonus+.12*s.total+.029*life;
        for(let i=0;i<2;i++){
          const duo=s.duo&&x.spells[i].m===2;
          const first=hit(e,s,x.spells,i,duo,false);
          const tail=hit(e,s,x.spells,i,duo,true,undefined,x.spells[i^1]);
          const same=hit(e,s,x.spells,i,false,true,x.spells[i^1],undefined,undefined,true);
          const gain=Math.max(tail,same-(duo?5:0));
          const ready=Number(duo);
          const crossing=gain+.35*bonus+.44*x.spells[i].edge;
          const row={option:x,score,damage:s.total,largest:first,bonus,life,crossing,ready};
          if(!open||score>open.score)open=row;
          const estimate=crossing+.1*(s.total-first)+.016*life;
          if(estimate>peak){last=row;peak=estimate;}
        }
      }
      options[k]={open:open!,last:last!};
    }
    result.push({id:result.length+1,guest:path.card.support,who:path.who,path,options,upside:options[path.possible]});
  }
  return result;
}

function beam9(space:BasicSpace,stop:()=>boolean,width:number){
  const families=families9(space,stop);
  const {e}=space,support=space.borrowed.length>0;
  const own=families.filter(u=>!u.guest),guest=families.filter(u=>u.guest);
  // Use mixed-radix keys where possible. The fallback handles very large
  // custom rosters without collisions from rounding to a JS number.
  const radix=families.length+1,small=radix**5<Number.MAX_SAFE_INTEGER;
  let branches:Branch9[]=[{family:[],score:0,closing:0,team:[],count:0}];
  let work=0;
  const team:Option[]=[],family:Family9[]=[],picks:Configuration9[]=[];
  for(let n=1;n<=5;n++){
    const seen=new Set<number|string>();
    let next:Branch9[]=[],floor=-Infinity;
    const prune=(limit:number)=>{
      const kept:Branch9[]=[];
      const each=new Map<number,number>();
      const per=Math.max(5,Math.ceil(width*(n===5?.066:.048)));
      let borrowed=0,free=0;
      next.sort((a,b)=>b.score-a.score);
      for(const t of next){
        const used=each.get(t.closing)??0;
        const has=t.family.some(x=>x.guest);
        if(used>=per&&kept.length>=limit*.16)continue;
        if(support&&n<5&&(has?borrowed>=limit*.65:free>=limit*.80))continue;
        if(has)borrowed++;else free++;
        each.set(t.closing,used+1);kept.push(t);
        if(kept.length===limit)break;
      }
      next=kept;
      if(kept.length>=limit)floor=kept[kept.length-1].score-1.5;
    };
    const freedom=(5-n)/5;
    for(const prefix of branches){
      const has=prefix.family.some(x=>x.guest);
      const pool=has?own:support&&n===5?guest:families;
      for(const x of pool){
        if((work++&511)===0&&stop())return [];
        let pos=0,duplicate=false;
        for(const p of prefix.family){
          if(p===x){duplicate=true;break;}
          if(p.id<x.id)pos++;
        }
        if(duplicate)continue;
        let code=0;
        for(let i=0;i<n;i++){
          const a=family[i]=i===pos?x:prefix.family[i-Number(i>pos)];
          code=code*radix+a.id;
        }
        const key=small?code:family.map(y=>y.id).join('/');
        if(seen.has(key))continue;
        seen.add(key);
        let life=0,damage=0,bonus=0,slope=0,peak=-Infinity,closing=0,count=0;
        for(let i=0;i<n;i++){
          const unit=family[i];
          let mask=0;
          for(let j=0;j<n;j++)if(i!==j)mask|=unit.path.bits[family[j].who];
          const p=picks[i]=unit.options[mask];
          const {open,last}=p;
          team[i]=open.option;
          const optimistic=unit.upside;
          const strength=last.crossing+.56*freedom*(optimistic.last.crossing-last.crossing);
          if(strength>peak){peak=strength;closing=i;}
          life+=open.life;
          damage+=open.damage;
          bonus+=open.bonus;
          count+=Number(open.option.partner>=0&&open.option.strength[mask].duo);
          slope+=optimistic.open.score-open.score;
        }
        const a=picks[closing];
        team[closing]=a.last.option;
        const protection=life+a.last.life-a.open.life;
        const before=damage+a.last.damage-a.open.damage-a.last.largest;
        const turnCost=e.incoming*(1.53*n)-protection;
        const target=e.hp*(.236*n-.06);
        const expect=before*(.54+.46*e.early);
        const deficit=Math.max(0,target-expect);
        const balance=.074*Math.min(expect,target+11)-.55*deficit;
        const pairs=n===5?duoAdjustment(team):0;
        const value=peak+1.13*(bonus+a.last.bonus-a.open.bonus)+balance+
          .35*freedom*slope+.97*pairs+.26*count-.86*Math.max(0,turnCost);
        if(value<=floor)continue;
        next.push({family:family.slice(),score:value,closing:family[closing].id,team:team.slice(),count});
        if(next.length>=width*14)prune(width*2);
      }
    }
    prune(width);
    branches=next;
  }
  return branches;
}

// Each path keeps distinct finishers. An owned card and a borrowed copy
// have separate identities. The same card cannot fill two owned positions.
export function* duoTeams9(input:SearchInput,catalog:Catalog,stop:()=>boolean,width=136,limit=24):Generator<Candidate>{
  if(stop()||input.preset.kind!=='BASIC')return;
  const challengeIds=challengeVariants(input)[0];
  const space=basicSpace(input,catalog,stop,challengeIds);
  if(!space)return;
  const branches=beam9(space,stop,width);
  const scheduled:Candidate[]=[];
  const seen=new Set<string>();
  for(const b of branches){
    if(stop())return;
    const team=b.team.sort(canonical),cards=team.map(t=>t.card);
    if(!candidateSatisfiesConstraints(input,{cards},catalog))continue;
    const r=routes(space,team,stop);
    if(!r.length)continue;
    const check=r.slice().sort((x,y)=>y.value+.72*y.duos-(x.value+.72*x.duos))[0];
    const plan=check.plan;
    const policy=plan.length===4?'effects-finish-4':plan.length===3?'effects-finish-3':'effects-finish-5';
    const estimate=check.value+.08*b.score+.52*check.duos;
    const base=withPolicy({id:'',cost:0,challengeIds,policy,cards,estimate},policy);
    const candidate=withPlan(base,plan,'flexible');
    if(!seen.has(candidate.id))scheduled.push(candidate);
    seen.add(candidate.id);
    if(scheduled.length>=limit)break;
  }
  scheduled.sort((a,b)=>b.estimate-a.estimate);
  for(const c of scheduled){
    if(stop())return;
    yield c;
  }
}
