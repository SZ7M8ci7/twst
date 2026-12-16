import {basicSpace,type BasicSpace} from './v8Basic';
import {duoAdjustment,routes} from './v8BasicMoves';
import {candidateSatisfiesConstraints,challengeVariants,withPlan,withPolicy} from './variants';
import type {Catalog} from './candidateGenerator';
import type {Candidate,SearchInput} from './types';

type Kit=BasicSpace['own'][number];
interface Profile {
  route:Kit;
  open:Float64Array;
  close:Float64Array;
  peak:Float64Array;
  link:number[];
}
interface Pick {
  opening:number;
  closing:number;
  unit:Kit;
  end:Kit;
  burst:number;
}
interface Group {who:number;own:Profile[];guest:Profile[]}
interface Line {team:Kit[];value:number;closer:Kit}

// BASIC has one final hit with no damage cap. Selecting all cards as
// independent damage dealers underprices high-bonus opening spells and
// often leaves no room for a decisive partner. Assign two roles jointly:
// the card delivering the last hit and, when applicable, the borrowed card.
function profiles(space:BasicSpace,stop:()=>boolean):Group[]{
  const {own,borrowed,e,hit}=space;
  const index=new Map<number,Group>();
  for(const t of [...own,...borrowed]){
    if(stop())return [];
    const k=t.who;
    let g=index.get(k);
    if(!g){g={who:k,own:[],guest:[]};index.set(k,g);}
    const open=new Float64Array(16),close=new Float64Array(16),peak=new Float64Array(16);
    const n=t.strength.length;
    const link=Array.from(t.bits);
    for(let mask=0;mask<n;mask++){
      const s=t.strength[mask];
      let top=0,assist=0,smallest=Infinity;
      for(let j=0;j<2;j++){
        const m=t.spells[j],opposite=t.spells[j^1];
        const duo=!!s.duo&&m.m===2;
        const ordinary=hit(e,s,t.spells,j,duo,false);
        const late=hit(e,s,t.spells,j,duo,true,undefined,opposite);
        const combined=hit(e,s,t.spells,j,false,true,opposite,undefined,undefined,true);
        const last=Math.max(late,combined-3*Number(duo));
        top=Math.max(top,last);
        smallest=Math.min(smallest,ordinary);
        for(const b of m.boosts){
          if(b.shared&&(!e.freeze||s.immune||b.exposure))assist+=b.atk+b.damage*.87+.25*b.crit;
        }
      }
      const life=s.hp+s.sustain;
      const base=s.bonus+.13*s.total+assist*8+(e.incoming?.075:.01)*life;
      open[mask]=base+.02*smallest;
      close[mask]=base+.88*top-.035*s.total;
      peak[mask]=top;
    }
    (t.card.support?g.guest:g.own).push({route:t,open,close,peak,link});
  }
  return [...index.values()].sort((a,b)=>b.own.length-a.own.length);
}
function select(pool:Profile[],a:number,b:number,c:number,d:number,out:Pick){
  out.opening=out.closing=-Infinity;
  for(let i=0;i<pool.length;i++){
    const p=pool[i],m=p.link;
    const k=m[a]|m[b]|m[c]|m[d];
    if(p.open[k]>out.opening){
      out.opening=p.open[k];out.unit=p.route;
    }
    if(p.close[k]>out.closing){
      out.closing=p.close[k];out.end=p.route;out.burst=p.peak[k];
    }
  }
}

// Enumerate distinct character sets. The other generators keep decks
// with duplicate characters. For a fixed set all active links are known
// so the inner assignment takes at most 25 role combinations.
function candidates(space:BasicSpace,stop:()=>boolean,keep:number){
  const groups=profiles(space,stop);
  const support=!!space.borrowed.length;
  const e=space.e;
  const ids:number[]=[],chosen:Group[]=[];
  const owned=Array.from({length:5},()=>({} as Pick));
  const guests=Array.from({length:5},()=>({} as Pick));
  const team:Kit[]=[],short:Line[]=[];
  let threshold=-Infinity,abort=false,visits=0;
  const limit=()=>{
    short.sort((a,b)=>b.value-a.value);
    if(short.length>keep)short.length=keep;
    if(short.length===keep)threshold=short[keep-1].value;
  };
  function inspect(){
    if((visits++&511)===0&&stop()){abort=true;return;}
    const [a,b,c,d,f]=ids;
    select(chosen[0].own,b,c,d,f,owned[0]);
    select(chosen[1].own,a,c,d,f,owned[1]);
    select(chosen[2].own,a,b,d,f,owned[2]);
    select(chosen[3].own,a,b,c,f,owned[3]);
    select(chosen[4].own,a,b,c,d,owned[4]);
    if(support){
      select(chosen[0].guest,b,c,d,f,guests[0]);
      select(chosen[1].guest,a,c,d,f,guests[1]);
      select(chosen[2].guest,a,b,d,f,guests[2]);
      select(chosen[3].guest,a,b,c,f,guests[3]);
      select(chosen[4].guest,a,b,c,d,guests[4]);
    }
    let total=0,missing=-1,best=-Infinity,borrow=-1,end=-1;
    for(let i=0;i<5;i++){
      if(!Number.isFinite(owned[i].opening)){missing=i;continue;}
      total+=owned[i].opening;
    }
    for(let g=support?0:-1;g<(support?5:0);g++){
      if((missing>=0&&missing!==g)||(g>=0&&!chosen[g].guest.length))continue;
      const base=total-(g<0||g===missing?0:owned[g].opening);
      for(let j=0;j<5;j++){
        const value=base+(g===j?guests[g].closing:
          (g<0?0:guests[g].opening)+owned[j].closing-owned[j].opening);
        if(value>best){best=value;borrow=g;end=j;}
      }
    }
    if(end<0||best+5<=threshold)return;
    let life=0,power=0,edge=0;
    for(let i=0;i<5;i++){
      const p=i===borrow?guests[i]:owned[i];
      const unit=team[i]=i===end?p.end:p.unit;
      let links=0;
      for(let j=0;j<5;j++)if(j!==i)links|=unit.bits[ids[j]];
      const t=unit.strength[links];
      life+=t.hp+t.sustain;power+=t.total;
      edge+=unit.spells[0].edge+unit.spells[1].edge;
    }
    const last=(end===borrow?guests[end]:owned[end]).burst;
    const risk=Math.max(0,e.incoming*(7.45-.39*edge)-life);
    const missingPower=Math.max(0,1.03*e.hp+.32*last-power*(.53+.47*e.early));
    const extra=duoAdjustment(team)-.45*risk-.48*missingPower;
    const value=best+extra;
    if(value<=threshold)return;
    short.push({value,team:team.slice(),closer:team[end]});
    if(short.length>=keep*3)limit();
  }
  function visit(n:number,pos:number){
    if(n===5){inspect();return;}
    for(let j=pos;!abort&&j<=groups.length+n-5;j++){
      const t=groups[j];
      if(!t.own.length&&(!support||n!==4))break;
      ids[n]=t.who;chosen[n]=t;
      visit(n+1,j+1);
    }
  }
  visit(0,0);limit();
  return short;
}

export function* closingTeams9(input:SearchInput,catalog:Catalog,stop:()=>boolean,limit=16):Generator<Candidate>{
  if(input.preset.kind!=='BASIC'||stop())return;
  const challengeIds=challengeVariants(input)[0];
  const space=basicSpace(input,catalog,stop,challengeIds);
  if(!space||space.e.mixed)return;
  const pool=candidates(space,stop,Math.max(120,limit*8));
  if(stop())return;
  const basket:Candidate[]=[],used=new Map<string,number>(),scheduled=new Set<Line>();
  for(const layer of [2,6]){
    for(const line of pool){
      if(stop())return;
      const {team,closer}=line;
      const name=closer.card.name,seen=used.get(name)??0;
      if(seen>=layer||scheduled.has(line))continue;
      const cards=team.sort((a,b)=>Number(a.card.support)-Number(b.card.support)
        ||a.card.name.localeCompare(b.card.name)).map(a=>a.card);
      if(!candidateSatisfiesConstraints(input,{cards},catalog))continue;
      const r=routes(space,team,stop);
      if(!r.length)continue;
      const preferred=r.reduce((a,b)=>a.value+.32*a.duos>=b.value+.32*b.duos?a:b);
      const policy=preferred.plan.length===4?'effects-finish-4':preferred.plan.length===3?'effects-finish-3':'effects-finish-5';
      const estimate=preferred.value+.11*line.value+.24*preferred.duos;
      const option=withPolicy({cards,cost:0,id:'',challengeIds,estimate,policy},policy);
      basket.push(withPlan(option,preferred.plan,'flexible'));
      used.set(name,seen+1);scheduled.add(line);
      if(basket.length>=limit)break;
    }
    if(basket.length>=limit)break;
  }
  basket.sort((a,b)=>b.estimate-a.estimate);
  for(const x of basket){
    if(stop())return;
    yield x;
  }
}
