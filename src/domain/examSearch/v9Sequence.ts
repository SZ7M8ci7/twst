import {compile9,field9,resolve9,type Active9,type Spell9} from './v9Board';
import {cardVariants,challengeVariants,candidateSatisfiesConstraints,withPlan,withPolicy} from './variants';
import type {Catalog} from './candidateGenerator';
import type {Candidate,MagicSlot,SearchInput} from './types';

// Each card contributes two distinct spells. A 3-bit field is either empty,
// one spent spell, or 111 when both are committed. All legal loadouts share
// the same small decision graph for each pattern of unlocked third spells.
interface Choice { i:number; j:number; child:number }
const graphs=new Map<number,Choice[][]>();
function graph9(unlocked:number){
  const cached=graphs.get(unlocked);
  if(cached)return cached;
  const rows:Choice[][]=[[]],memo=new Map<number,number>([[32767,0]]);
  const visit=(spent:number):number=>{
    const found=memo.get(spent);
    if(found!==undefined)return found;
    const list:Choice[]=[];
    let usable=0,first=0;
    for(let k=0;k<5;k++){
      const off=k*3,mask=7<<off;
      if((spent&mask)===mask)continue;
      const valid=(unlocked&(1<<k)?7:3)<<off;
      const open=valid&~spent;
      // At least one of the lower two slots is used on an untouched card.
      if(!first)first=open&((spent&mask)?mask:3<<off);
      usable|=open;
    }
    for(let x=first;x;x&=x-1){
      const bit=x&-x,i=31-Math.clz32(bit),left=7<<(3*Math.floor(i/3));
      const partial=spent|((spent&left)?left:bit);
      for(let y=usable&~(bit*2-1);y;y&=y-1){
        const other=y&-y,j=31-Math.clz32(other),right=7<<(3*Math.floor(j/3));
        if((partial&right)===right)continue;
        const next=partial|((partial&right)?right:other);
        list.push({i,j,child:visit(next)});
      }
    }
    memo.set(spent,rows.length);rows.push(list);
    return rows.length-1;
  };
  visit(0);graphs.set(unlocked,rows);
  return rows;
}
interface Cast9 { index:number;owner:number;actor:Active9;spell:Spell9;id:string }
interface Pair { a:Cast9;b:Cast9;first:number;second:number;one:number;two:number;carry:number;move:number }
function cast(a:Cast9,b:Cast9,free:number,prior:number){
  const s=a.spell,x=s.x,y=b.spell.x;
  const use=s.enabled&&x.duoWho===b.actor.who;
  const self=a.owner===b.owner;
  const boost=self?y.selfAtk:y.shareAtk;
  const share=(!y.restrict||x.attr===y.restrict)?(self?y.selfDamage:y.shareDamage):0;
  const crit=Math.min(1,a.actor.crit+(x.selfCrit+(self?y.selfCrit:y.shareCrit))*free);
  const power=a.actor.atk*(a.actor.rateAtk+(x.selfAtk+boost)*free);
  const factor=(use?x.duo:x.base)+s.dmg+(x.selfDamage+share)*free;
  const scale=x.vs.scale+prior*(x.vs.best-x.vs.scale);
  const hit=power*factor*(use?2.4:x.hits)*scale*(1+.25*Math.sqrt(crit));
  const points=120+60*Number(use||x.hitCount>1)+30*(x.vs.good-x.vs.bad);
  return {hit,points};
}
function pair9(a:Cast9,b:Cast9,prior:number){
  const x=a.spell.x,y=b.spell.x;
  const freeA=!a.actor.freeze||x.clear>0;
  const freeB=!b.actor.freeze||y.clear>0||x.clear>1||a.owner===b.owner&&x.clear>0;
  const l=cast(a,b,freeA?1:.12,prior),r=cast(b,a,freeB?1:.12,prior);
  const buff=120*(Number(freeA)*x.buffs+Number(freeB)*y.buffs);
  const carry=a.owner===b.owner?0:
    (freeA?x.enduring*a.actor.atk:0)+(freeB?y.enduring*b.actor.atk:0);
  return {a,b,first:l.hit,second:r.hit,one:buff+l.points,two:buff+l.points+r.points,
    carry:1.65*carry,move:l.hit+r.hit};
}
function orderPairs(pairs:Pair[],last:Pair|undefined){
  const normal=pairs.filter(p=>p!==last);
  normal.sort((a,b)=>b.move-a.move);
  // Place a lasting boost before the other spell on the same card.
  for(const p of normal.slice()){
    if(!p.carry)continue;
    for(const cast of [p.a,p.b]){
      if(!cast.spell.x.enduring)continue;
      const current=normal.indexOf(p);
      const j=[...normal,...(last?[last]:[])].findIndex(v=>v!==p&&
        (v.a.owner===cast.owner||v.b.owner===cast.owner));
      if(j<0||current+1===j)continue;
      normal.splice(current,1);
      normal.splice(j-(current<j?1:0),0,p);
    }
  }
  if(last)normal.push(last);
  return normal;
}
export interface Equipment9 {
  proposal:Candidate;
  raw:Candidate;
  points:number;
  attacks:number;
  power:number;
  route:number;
}
// Projected points are for screening only. Final recommendations are
// validated from scratch, with ordinary draws, debuffs and retirement.
export function equipment9(input:SearchInput,catalog:Catalog,stop:()=>boolean){
  const ids=challengeVariants(input)[0],field=field9(input,ids),compile=compile9(field,catalog);
  const normal=!field.unified;
  const choices=new Map<string,ReturnType<typeof cardVariants>>();
  const variants=(c:Candidate['cards'][number])=>{
    const key=c.name+'-'+c.level+'-'+Number(c.support)+'-'+c.totsu;
    let options=choices.get(key);
    if(!options){
      options=cardVariants(c,catalog[c.name].rare,c.support);
      choices.set(key,options);
    }
    return options;
  };
  return (c:Candidate):Equipment9[]=>{
    if(c.cost||stop()||field.kind!=='ATTACK'||c.challengeIds.length!==ids.length||ids.some(id=>!c.challengeIds.includes(id)))return [];
    const options=c.cards.map(variants);
    const team=options.map(rows=>compile(rows[0]));
    const list:Cast9[]=[];
    let unlocked=0,hp=0,protect=0;
    for(let k=0;k<5;k++){
      const rows=options[k],a=resolve9(team,k);
      hp+=a.hp;
      for(let s=0;s<2;s++){
        const spell=a.spells[s];
        list.push({actor:a,owner:k,index:k*3+s,spell,id:k+'-M'+spell.x.m});
      }
      const third=rows.find(r=>r.selectedMagic.includes(3));
      if(!third)continue;
      unlocked|=1<<k;
      const prev=team[k];
      team[k]=compile(third);
      const alt=resolve9(team,k),spell=alt.spells.find(s=>s.x.m===3)!;
      list.push({actor:alt,owner:k,index:k*3+2,spell,id:k+'-M3'});
      team[k]=prev;
    }
    const pairs:Pair[]=[];
    for(const a of list)for(const b of list)if(a!==b)pairs[15*a.index+b.index]=pair9(a,b,normal?0:.52);
    const graph=graph9(unlocked);
    const n=graph.length;
    const max=new Float64Array(n*2),pick=new Int32Array(n*2),next=new Int32Array(n*2);
    const goal=field.goal;
    const result:Equipment9[]=[];
    const scores=new Float64Array(450);
    for(const weight of normal?[.002,.020,.042]:[.006,.028]){
      if(stop())return result;
      for(let k=0;k<225;k++){
        const p=pairs[k];if(!p)continue;
        scores[k]=p.move+p.carry+weight*p.two;
        scores[k+225]=p.first+p.carry*.46+weight*p.one;
      }
      max[1]=-1e8;
      for(let k=1;k<n;k++){
        let a=-Infinity,b=-Infinity;
        const pos=k*2;
        for(const edge of graph[k]){
          const left=edge.i*15+edge.j,right=edge.j*15+edge.i;
          const full=scores[left]>=scores[right]?left:right;
          const half=scores[left+225]>=scores[right+225]?left+225:right+225;
          const child=edge.child*2;
          const power=scores[full]+max[child];
          if(power>a){a=power;pick[pos]=full;next[pos]=child;}
          const saved=scores[full]+max[child+1],end=scores[half]+max[child];
          if(saved>b){b=saved;pick[pos+1]=full;next[pos+1]=child+1;}
          if(end>b){b=end;pick[pos+1]=half;next[pos+1]=child;}
        }
        max[pos]=a;max[pos+1]=b;
      }
      for(const omit of [0,1]){
        const pairsUsed:Pair[]=[];
        let last:Pair|undefined;
        const equipped:MagicSlot[][]=Array.from({length:5},()=>[]);
        for(let j=(n-1)*2+omit;j>1;j=next[j]){
          const code=pick[j],p=pairs[code%225];
          if(code>=225)last=p;
          pairsUsed.push(p);
          for(const s of [p.a,p.b])equipped[s.owner].push(s.spell.x.m);
        }
        const cards=options.map((choices,i)=>{
          const m=equipped[i].sort();
          return choices.find(v=>v.selectedMagic[0]===m[0]&&v.selectedMagic[1]===m[1])!;
        });
        if(!candidateSatisfiesConstraints(input,{cards},catalog))continue;
        const raw=withPolicy({...c,cards},'effects-duo');
        const order=orderPairs(pairsUsed,last);
        const repeat=pairsUsed.slice().sort((a,b)=>b.move-a.move);
        const plan=(list:Pair[])=>list.map((p):[string,string]=>[p.a.id,p.b.id]);
        let power=0,attacks=0,bonus=0,score=0;
        protect=0;
        for(const p of order){
          for(const a of [p.a,p.b]){
            const x=a.spell,healing=x.instant+x.regen*(a.actor.freeze?.28:.75);
            protect+=x.x.mitigation*.37+healing*.74;
          }
        }
        const spread=normal?Math.max(1.5,goal*.0095):goal*.037;
        for(const p of [...order,...repeat]){
          const before=1/(1+Math.exp((power-goal)/spread));
          const hit=p.first+p.carry*.34;
          const after=1/(1+Math.exp((power+hit-goal)/spread));
          bonus+=before*p.one+after*(p.two-p.one);
          attacks+=before+after;
          score+=before*hit+after*(p.second+p.carry*.6);
          power+=p.move+p.carry*.94;
        }
        const deficit=Math.max(0,field.loss*attacks*(normal?.56:.67)-hp-protect);
        const points=bonus-(642+2.0424*goal)*attacks+4.8*score-32*deficit;
        const extra=repeat.slice(0,Math.max(0,Math.ceil((attacks-10)/2)));
        const proposal=withPlan(raw,plan([...order,...extra]),'turn');
        result.push({proposal,raw,points,attacks,power:power*.5,route:omit});
      }
    }
    return result.sort((a,b)=>b.points-a.points);
  };
}
