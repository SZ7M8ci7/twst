import {basicSpace,type BasicSpace} from './v8Basic';
import {candidateSatisfiesConstraints,challengeVariants,withPlan,withPolicy} from './variants';
import {canonicalFormation} from './v9Identity';
import type {SearchInput,Candidate} from './types';
import type {Catalog} from './candidateGenerator';

type Kit=BasicSpace['own'][number];
type Cast=Kit['spells'][number];
type End={a:Kit;b:Kit;i:number;j:number;rank:number;hit:Float64Array;rescue:Float64Array};
type Slot={kit:Kit;score:Float64Array;upper:number};
type Group={who:number;own:Slot[];guest:Slot[]};
type Line={end:End;team:Kit[];value:number};
const links=(a:Kit,b:Kit[])=>b.reduce((s,t)=>a===t?s:s|a.bits[t.who],0);
const protects=(m:Cast)=>m.boosts.some(b=>b.shared&&(b.clears||b.protects&&b.lasting));
const valid=(a:Kit,b:Kit)=>!(a.card.support&&b.card.support)&&
  (a.card.support!==b.card.support||a.card.name!==b.card.name);

// Price the actual ordered last pair, including the helper's buff or DUO.
// The two spells are committed, so their opportunity cost differs from
// that of an unassigned opening pair.
function endings(space:BasicSpace,stop:()=>boolean,owned:boolean){
  const {hit,e,borrowed,own}=space;
  const all=own.concat(borrowed),who:Kit[][]=[];
  for(const u of all)(who[u.who]??=[]).push(u);
  const pool:End[]=[];
  for(const a of all){
    if(stop())return [];
    if(a.partner<0||owned&&a.card.support)continue;
    const i=a.spells.findIndex(m=>m.m===2);
    if(i<0||a.spells[i].edge<.5)continue;
    const top=a.strength[a.possible];
    const prior=hit(e,{...top,immune:true},a.spells,i,true,true,undefined,a.spells[i^1]);
    if(prior<e.hp*.18)continue;
    for(const b of who[a.partner]??[]){
      if(!valid(a,b)||owned&&b.card.support)continue;
      const s=b.strength[b.bits[a.who]];
      for(let j=0;j<2;j++){
        const mate=b.spells[j];
        const mutual=mate.m===2&&b.partner===a.who;
        const impact=hit(e,top,a.spells,i,true,true,mate,a.spells[i^1]);
        const saved=hit(e,{...top,immune:true},a.spells,i,true,true,mate,a.spells[i^1]);
        const fixed=hit(e,a.strength[a.bits[b.who]],a.spells,i,true,true,mate,a.spells[i^1]);
        const price=.58*impact+.17*fixed+.25*saved+3*Number(mutual)+1.5*mate.edge;
        const rank=price+.071*s.total+.036*top.total+1.14*b.spells[j^1].edge+.68*a.spells[i^1].edge+
          .04*(s.hp+top.hp)+.9*Number(!b.card.support&&!!borrowed.length);
        pool.push({a,b,i,j,rank,hit:new Float64Array(0),rescue:new Float64Array(0)});
      }
    }
  }
  pool.sort((a,b)=>b.rank-a.rank);
  const used=new Set<string>(),families=new Map<string,number>(),chosen:End[]=[];
  for(const d of pool){
    if(stop())return [];
    const {a,b,i,j}=d;
    const key=a.card.name+'/'+b.card.name+'/'+Number(a.card.support)+Number(b.card.support);
    const n=families.get(a.card.name)??0;
    if(used.has(key)||n>=(owned?2:4))continue;
    used.add(key);
    families.set(a.card.name,n+1);
    d.hit=Float64Array.from(a.strength,s=>hit(e,s,a.spells,i,true,true,b.spells[j],a.spells[i^1]));
    d.rescue=Float64Array.from(a.strength,s=>hit(e,{...s,immune:true},a.spells,i,true,true,b.spells[j],a.spells[i^1]));
    chosen.push(d);
    if(chosen.length===(owned?12:24))break;
  }
  return chosen;
}

function openers(space:BasicSpace,stop:()=>boolean){
  const byWho=new Map<number,Group>();
  for(const kit of space.own.concat(space.borrowed)){
    if(stop())return [];
    const who=kit.who;
    let g=byWho.get(who);
    if(!g){g={who,own:[],guest:[]};byWho.set(who,g);}
    const aid=space.e.freeze&&kit.spells.some(protects)?1.9:0;
    const score=Float64Array.from(kit.strength,s=>s.bonus+.073*s.total+.019*(s.hp+s.sustain)+aid);
    const upper=Math.max(...score);
    (kit.card.support?g.guest:g.own).push({kit,score,upper});
  }
  const list=[...byWho.values()];
  for(const g of list)for(const a of [g.own,g.guest])a.sort((x,y)=>y.upper-x.upper);
  return list;
}

type Piece={x?:Kit;v:number};
function piece(pool:Slot[],p:number,q:number,x:number,y:number,out:Piece){
  out.v=-Infinity;out.x=undefined;
  for(let i=0;i<pool.length;i++){
    const t=pool[i];
    if(t.upper<=out.v)break;
    const m=t.kit.bits;
    const cost=t.score[m[p]|m[q]|m[x]|m[y]];
    if(cost>out.v){out.x=t.kit;out.v=cost;}
  }
}

function assemble(space:BasicSpace,end:End,all:Group[],stop:()=>boolean){
  const {a,b,i,j}=end;
  const {e}=space;
  const need=space.borrowed.length>0&&!a.card.support&&!b.card.support;
  const p=a.who,q=b.who;
  const groups=all.filter(g=>g.who!==p&&g.who!==q&&(g.own.length||need));
  const len=groups.length;
  const left:Piece[]=Array.from({length:3},()=>({v:0}));
  const right:Piece[]=Array.from({length:3},()=>({v:0}));
  const picks:Line[]=[];
  let cutoff=-Infinity;
  const team=[a,b],base=a.bits[q],bs=b.bits[p];
  const canUseB=j===0?b.spells[1].m===2:b.spells[0].m===2;
  const reverse=b.partner===p&&b.spells[j].m===2;
  const extra=1.5*(a.spells[i].edge+b.spells[j].edge)+3+3*Number(reverse);
  const free=a.spells[i^1].edge+b.spells[j^1].edge;
  const clean=(t:Kit)=>t.spells.some(protects);
  let work=0;
  const prune=()=>{
    picks.sort((x,y)=>y.value-x.value);
    if(picks.length>7)picks.length=7;
    if(picks.length===7)cutoff=picks[6].value;
  };
  for(let x=0;x<len-2;x++){
    const l=groups[x];
    for(let y=x+1;y<len-1;y++){
      const m=groups[y];
      for(let z=y+1;z<len;z++){
        if((work++&255)===0&&stop())return [];
        const r=groups[z];
        const am=base|a.bits[l.who]|a.bits[m.who]|a.bits[r.who];
        const bm=bs|b.bits[l.who]|b.bits[m.who]|b.bits[r.who];
        const ap=a.strength[am],bp=b.strength[bm];
        const anchor=end.hit[am]+extra+1.14*free+3*Number(canUseB&&bp.duo);
        piece(l.own,p,q,m.who,r.who,left[0]);
        piece(m.own,p,q,l.who,r.who,left[1]);
        piece(r.own,p,q,l.who,m.who,left[2]);
        if(need){
          piece(l.guest,p,q,m.who,r.who,right[0]);
          piece(m.guest,p,q,l.who,r.who,right[1]);
          piece(r.guest,p,q,l.who,m.who,right[2]);
        }
        for(let guest=need?0:-1;guest<(need?3:0);guest++){
          const u=guest===0?right[0]:left[0],v=guest===1?right[1]:left[1],w=guest===2?right[2]:left[2];
          if(!u.x||!v.x||!w.x)continue;
          const preliminary=anchor+u.v+v.v+w.v;
          const gain=end.rescue[am]-end.hit[am];
          if(preliminary+gain+5<=cutoff)continue;
          team[2]=u.x;team[3]=v.x;team[4]=w.x;
          let life=ap.hp+bp.hp+ap.sustain+bp.sustain,damage=ap.total+bp.total,edge=free;
          let bonus=0,unpaired=0,guard=false;
          let shareable=0;
          for(let k=2;k<5;k++){
            const t=team[k],target=t.partner;
            const c=t.strength[t.bits[p]|t.bits[q]|t.bits[team[k===2?3:2].who]|t.bits[team[k===4?3:4].who]];
            life+=c.hp+c.sustain;
            damage+=c.total;
            edge+=t.spells[0].edge+t.spells[1].edge;
            if(gain>0&&clean(t))guard=true;
            if(c.duo){
              if(target===p||target===q)shareable+=1;
              for(let h=2;h<5;h++)if(k!==h&&team[h].partner===t.who&&target===team[h].who)bonus+=.81;
            }
          }
          // Each card in the committed pair has only one other spell.
          for(let k=0;k<5;k++){
            const who=team[k].who;
            let demand=0,uses=k<2?1:0;
            for(let h=1;h<5;h++){
              if(h===1&&!canUseB)continue;
              if(team[h].partner===who){
                if(k>=2&&team[k].partner===team[h].who&&h>=2)continue;
                demand++;
              }
              if(k>=2&&team[k].partner===team[h].who)uses=1;
            }
            if(k>=2&&team[k].partner===p)uses=1;
            unpaired+=Math.max(0,demand+uses-2);
          }
          const lack=Math.max(0,1.03*e.hp+.67*end.hit[am]-damage*(.55+.45*e.early));
          const exposed=8-.46*(edge*.77+a.spells[i].edge+b.spells[j].edge);
          const risk=Math.max(0,e.incoming*exposed-life);
          const value=preliminary+bonus+Number(guard)*gain*.75+.17*shareable-
            3.35*unpaired-.39*lack-.36*risk;
          if(value<=cutoff)continue;
          picks.push({end,team:team.slice(),value});
          if(picks.length>=28)prune();
        }
      }
    }
  }
  prune();return picks;
}

// Once the two finishers are committed, enumerate matchings of the other
// eight spells, including the option of leaving two or four spells unused.
function schedule(space:BasicSpace,line:Line,stretch=false){
  const {e,hit}=space,{team,end}=line;
  const {a,i,j}=end;
  const last=i,mate=j+2,setup=i^1;
  const available=[setup,mate^1,4,5,6,7,8,9];
  const opening=stretch?.6*e.early+.4:e.early;
  const stats=team.map(t=>t.strength[links(t,team)]);
  const unit=(m:number)=>team[m>>1],spell=(m:number)=>unit(m).spells[m&1];
  const duo=(m:number,n:number)=>spell(m).m===2&&unit(m).partner===unit(n).who;
  const attack=(m:number,n:number,second=false)=>hit(e,stats[m>>1],unit(m).spells,m&1,duo(m,n),false,
    second?spell(n):undefined,undefined,undefined,unit(m)===unit(n));
  const price=(m:number,n:number)=>1.5*spell(m).edge+.4955+3*Number(duo(m,n));
  const finish=hit(e,stats[0],a.spells,last,true,true,spell(mate));
  const points=price(mate,last)+price(last,mate);
  const hurt=attack(mate,last);
  const hp=stats.reduce((s,t)=>s+t.hp,0);
  const edge=spell(last).edge+spell(mate).edge;
  const make=(x:number,y:number)=>{
    const calc=(k:number,h:number)=>attack(k,h)+attack(h,k,true);
    const max=x===setup||y===setup?
      hit(e,stats[0],a.spells,last,true,true,spell(mate),spell(setup),spell(x===setup?y:x)):finish;
    const previous=max>finish;
    const left=calc(x,y),right=calc(y,x);
    const swap=previous?x===setup:left<right;
    if(swap)[x,y]=[y,x];
    return {x,y,power:swap?right:left,
      edge:spell(x).edge+spell(y).edge,life:spell(x).sustain+spell(y).sustain,max,
      bonus:price(x,y)+price(y,x)};
  };
  const pair=available.map(x=>available.map(y=>make(x,y)));
  type Pair=ReturnType<typeof make>;
  const open:Pair[]=[];
  let high=-Infinity,plan:number[][]=[];
  function consider(peak:number,power:number,bonus:number,defence:number,life:number){
    const n=open.length,turn=n+1;
    const recovery=e.recover*Math.min(2*turn,2*n+1);
    const hpGoal=e.hp+recovery;
    const tolerance=.026*e.hp+.41*recovery;
    let fit=-Infinity,early=-1;
    const priceOne=(earlyPower:number,mask:number)=>{
      const d=power-(1-opening)*earlyPower+hurt;
      // Overshooting the target before the decisive DUO is worse than
      // leaving a small positive gap. Critical hits are not guaranteed.
      const low=Math.max(0,hpGoal-d-tolerance);
      const high=Math.max(0,d-hpGoal-tolerance);
      const uncertainty=Math.abs(d-hpGoal+.36*tolerance);
      const value=hpGoal+peak+bonus+points-low-.76*high-.14*uncertainty-2*Math.max(0,low-peak);
      if(value>fit){fit=value;early=mask;}
    };
    if(n===2)priceOne(power,3);
    else for(let k=0;k<n-1;k++)for(let h=k+1;h<n;h++){
      if(open[k].max>finish||open[h].max>finish)continue;
      priceOne(open[k].power+open[h].power,(1<<k)|(1<<h));
    }
    const exposed=2*n+1+Number(turn%2===0)-.49*(defence+edge);
    const cost=Math.max(0,e.incoming*exposed-hp-.7*life);
    const score=fit*(1-.04*turn)-(stretch?.68:.42)*cost;
    if(score<=high)return;
    const slots:Pair[]=[];
    for(let z=0;z<n;z++)if(early&(1<<z))slots.push(open[z]);
    for(let z=0;z<n;z++)if(!(early&(1<<z))&&open[z].max<=finish)slots.push(open[z]);
    for(let z=0;z<n;z++)if(!(early&(1<<z))&&open[z].max>finish)slots.push(open[z]);
    if(slots[0].max>finish)slots.reverse();
    high=score;plan=slots.map(t=>[t.x,t.y]);
    plan.push([mate,last]);
  }
  function find(mask:number,max:number,sum:number,points:number,edge:number,life:number){
    for(let x=7;x>0;x--)if(mask&(1<<x)){
      mask^=1<<x;
      for(let y=0;y<x;y++)if(mask&(1<<y)){
        const p=pair[x][y];
        open.push(p);
        const a=Math.max(max,p.max),b=sum+p.power,c=points+p.bonus,d=edge+p.edge,f=life+p.life;
        if(open.length>=2)consider(a,b,c,d,f);
        if(open.length<4)find(mask^(1<<y),a,b,c,d,f);
        open.pop();
      }
    }
  }
  find(255,finish,0,0,0,0);
  const id=(x:number)=>(x>>1)+'-M'+spell(x).m;
  return {score:high,plan:plan.map(([x,y]):[string,string]=>[id(x),id(y)])};
}
export function* chainTeams9(input:SearchInput,catalog:Catalog,stop:()=>boolean,limit=18):Generator<Candidate>{
  if(input.preset.kind!=='BASIC'||stop())return;
  const challengeIds=challengeVariants(input)[0];
  const space=basicSpace(input,catalog,stop,challengeIds);
  if(!space||space.e.mixed)return;
  // On a heavily penalized opening, also construct finishes which leave
  // the guest available for a powerful early DUO or an extra defensive link.
  const expand=space.borrowed.length>0&&space.e.early<.8;
  const anchors=endings(space,stop,false),slots=openers(space,stop);
  const internal=expand?endings(space,stop,true):[];
  const inside=new Set(internal);
  const borrowedOpening=new Set<string>();
  anchors.push(...internal);
  const output:Candidate[]=[];
  for(const end of anchors){
    if(stop())return;
    for(const line of assemble(space,end,slots,stop)){
      if(stop())return;
      const cards=line.team.map(z=>z.card);
      if(!candidateSatisfiesConstraints(input,{cards},catalog))continue;
      const keep=inside.has(end);
      const {score,plan}=schedule(space,line,keep);
      if(!plan.length)continue;
      const estimate=score+.036*line.value;
      const policy=plan.length===3?'effects-finish-3':plan.length===4?'effects-finish-4':'effects-finish-5';
      const c=canonicalFormation(withPlan(withPolicy({id:'',policy,cards,cost:0,challengeIds,estimate},policy),plan,'flexible'));
      if(keep)borrowedOpening.add(c.id);
      output.push(c);
    }
  }
  const names=new Set<string>(),used=new Map<string,number>();
  const sorted=output.sort((a,b)=>b.estimate-a.estimate);
  const shortlist=[...sorted.filter(c=>borrowedOpening.has(c.id)).slice(0,5),...sorted];
  for(const c of shortlist){
    if(stop())return;
    const key=c.cards.map(a=>a.name).join('/');
    const fin=c.cards[Number(c.preferredPlan![c.preferredPlan!.length-1][1][0])].name;
    const n=used.get(fin)??0;
    if(names.has(key)||n>=5)continue;
    used.set(fin,n+1);names.add(key);
    yield c;
    if(names.size===limit)return;
  }
}

// Two mutual DUOs cost one turn each. A fifth card can still use the
// spare spell of either pair to finish. Keep low-ATK enablers eligible:
// a second high-ATK caster in the opening can end the fight too early.
type Twin9={u:Kit;v:Kit;i:number;j:number;support:boolean;edge:number;value:number};
function reciprocal9(space:BasicSpace,stop:()=>boolean):Twin9[]{
  const list=space.own.concat(space.borrowed).filter(t=>t.partner>=0);
  const out:Twin9[]=[];
  for(let x=0;x<list.length;x++){
    if(stop())return [];
    const a=list[x];
    const i=Number(a.spells[1].m===2);
    for(let y=0;y<x;y++){
      const b=list[y];
      if(a.partner!==b.who||b.partner!==a.who||!valid(a,b))continue;
      const j=Number(b.spells[1].m===2);
      const edge=a.spells[i].edge+b.spells[j].edge;
      if(edge<.5)continue;
      const s=a.strength[a.bits[b.who]],t=b.strength[b.bits[a.who]];
      const value=1.5*edge+.029*(s.total+t.total)+.024*(s.hp+t.hp)+
        .41*(a.spells[i^1].edge+b.spells[j^1].edge);
      out.push({u:a,v:b,i,j,support:a.card.support||b.card.support,edge,value});
    }
  }
  return out.sort((x,y)=>y.value-x.value);
}

// The most constrained 5-DUO formation can require two light spells.
// Try preserving both mutual pairs while changing the spare pair. This
// avoids committing every weak off-element attack before the last turn.
function sparePair9(line:Line,reverse:boolean):NonNullable<Candidate['preferredPlan']>{
  const {team,end}=line;
  const duo=(i:number)=>Number(team[i].spells[1].m===2);
  const spell=(i:number,flip=false)=>i+'-M'+team[i].spells[duo(i)^Number(flip)].m;
  const first:[string,string]=[spell(3),spell(4)];
  const other:[string,string]=[spell(2),spell(1)];
  const setup:[string,string]=[spell(0,true),spell(2,true)];
  const finisher='0-M'+team[0].spells[end.i].m,partner='1-M'+team[1].spells[end.j].m;
  return reverse?[[first[1],first[0]],setup,other,[finisher,partner]]:
    [other,first,setup,[partner,finisher]];
}

export function* reciprocalTeams9(input:SearchInput,catalog:Catalog,stop:()=>boolean,limit=10):Generator<Candidate>{
  if(input.preset.kind!=='BASIC'||stop())return;
  const challengeIds=challengeVariants(input)[0];
  const space=basicSpace(input,catalog,stop,challengeIds);
  if(!space||space.e.mixed)return;
  const {e,hit}=space;
  const unified=space.borrowed.length!==0;
  const pairs=reciprocal9(space,stop);
  if(pairs.length<2)return;
  const closers:Kit[][]=[];
  for(const a of space.own.concat(space.borrowed)){
    if(a.partner<0)continue;
    const i=Number(a.spells[1].m===2);
    if(a.spells[i].edge<1)continue;
    (closers[a.partner]??=[]).push(a);
  }
  const byRole=[pairs.filter(p=>!p.support),pairs.filter(p=>p.support)];
  const keep:Line[]=[];
  let tested=0;
  for(const linked of pairs){
    if(stop())return;
    for(let orientation=0;orientation<2;orientation++){
      const b=orientation?linked.v:linked.u,c=orientation?linked.u:linked.v;
      const bi=orientation?linked.j:linked.i,ci=orientation?linked.i:linked.j;
      const j=bi^1;
      for(const a of closers[b.who]??[]){
        if(!valid(a,b)||!valid(a,c))continue;
        const i=Number(a.spells[1].m===2);
        const need=unified&&!a.card.support&&!linked.support;
        const top=hit(e,a.strength[a.possible],a.spells,i,true,true,b.spells[j],a.spells[i^1]);
        if(top<.198*e.hp)continue;
        const end={a,b,i,j,rank:top,hit:new Float64Array(0),rescue:new Float64Array(0)};
        let high=-Infinity;
        let chosen:Kit[]|undefined;
        const team=[a,b,c];
        for(const p of byRole[Number(need)]){
          if((tested++&511)===0&&stop())return;
          const {u,v}=p;
          if(!valid(a,u)||!valid(b,u)||!valid(c,u)||!valid(a,v)||!valid(b,v)||!valid(c,v))continue;
          team[3]=u;team[4]=v;
          const va=a.strength[links(a,team)],vb=b.strength[links(b,team)],vc=c.strength[links(c,team)];
          const vu=u.strength[links(u,team)],vv=v.strength[links(v,team)];
          const fin=hit(e,va,a.spells,i,true,true,b.spells[j],a.spells[i^1]);
          const cast=(kit:Kit,m:number,t:typeof va,duo=true)=>hit(e,t,kit.spells,m,duo,false);
          const first=cast(b,bi,vb)+cast(c,ci,vc);
          const other=cast(u,p.i,vu)+cast(v,p.j,vv);
          const assistance=cast(b,j,vb,false);
          const before=e.early*(first+other)+assistance;
          const left=[cast(a,i^1,va,false),cast(c,ci^1,vc,false),cast(u,p.i^1,vu,false),cast(v,p.j^1,vv,false)];
          const edges=[a.spells[i^1].edge,c.spells[ci^1].edge,u.spells[p.i^1].edge,v.spells[p.j^1].edge];
          const edge=1+b.spells[j].edge+linked.edge+p.edge;
          const bulk=va.hp+vb.hp+vc.hp+vu.hp+vv.hp;
          let value=-Infinity;
          const rate=(damage:number,advantage:number,turn:number)=>{
            const n=2*turn;
            const goal=e.hp+e.recover*(n-1);
            const excess=damage-goal;
            const risk=Math.max(0,e.incoming*(n-Number(turn%2===1)-.48*advantage)-bulk);
            const v=(goal+15+.4955*n+1.5*advantage+fin-.55*Math.abs(excess)-
              .51*Math.max(0,Math.abs(excess)-4))*(1-.04*turn)-.53*risk;
            if(v>value)value=v;
          };
          rate(before,edge,3);
          for(let x=0;x<3;x++)for(let y=x+1;y<4;y++)rate(before+left[x]+left[y],edge+edges[x]+edges[y],4);
          rate(before+left[0]+left[1]+left[2]+left[3],edge+edges[0]+edges[1]+edges[2]+edges[3],5);
          if(value>high){high=value;chosen=team.slice();}
        }
        if(chosen)keep.push({end,team:chosen,value:high});
      }
    }
  }
  const ranked:Candidate[]=[],seen=new Set<string>(),alternates=new Map<string,Candidate[]>();
  for(const line of keep.sort((a,b)=>b.value-a.value)){
    if(stop())return;
    const cards=line.team.map(t=>t.card);
    const key=cards.map(t=>Number(t.support)+t.name).sort().join('/');
    if(seen.has(key)||!candidateSatisfiesConstraints(input,{cards},catalog))continue;
    seen.add(key);
    const {score,plan}=schedule(space,line,e.early<.8);
    if(!plan.length)continue;
    const estimate=.45*score+.55*line.value;
    const policy='effects-tail';
    const c=withPolicy({id:'',cards,estimate,policy,cost:0,challengeIds},policy);
    const original=canonicalFormation(withPlan(c,plan,'flexible'));
    ranked.push(original);
    const spare=[true,false].map(v=>canonicalFormation(withPlan(c,sparePair9(line,v),'flexible')));
    alternates.set(original.id,spare);
    if(ranked.length>=3*limit)break;
  }
  const sent=new Set<string>();
  for(const [i,c] of ranked.sort((a,b)=>b.estimate-a.estimate).entries()){
    for(const r of [c,...(i<3?alternates.get(c.id)??[]:[])]){
      if(stop()||sent.size>=limit)return;
      if(!sent.has(r.id)){sent.add(r.id);yield r;}
    }
  }
}

// Reconsider who uses the one support slot. A guest outside the final
// DUO can provide two favorable hits while a weaker owned copy of the
// original guest may be quite sufficient as a trigger.
export function openingRoles9(input:SearchInput,catalog:Catalog,stop:()=>boolean,parents:Candidate[],limit=8){
  if(stop()||!input.supports.length||input.preset.kind!=='BASIC'||!parents.length)return [];
  const challengeIds=challengeVariants(input)[0];
  const space=basicSpace(input,catalog,stop,challengeIds);
  if(!space||space.e.mixed||space.e.early>=.8)return [];
  const {e,own,borrowed}=space;
  const used=new Set<string>(parents.map(c=>c.id)),families=new Set<string>();
  const proposals:Candidate[]=[];
  for(const parent of parents){
    if(stop())break;
    const last=parent.preferredPlan?.at(-1);
    if(!last)continue;
    const first=Number(last[1][0]),mate=Number(last[0][0]);
    const group=parent.cards.map(v=>(v.support?borrowed:own).find(t=>t.card.name===v.name&&
      t.card.selectedMagic.join()===v.selectedMagic.join()));
    if(group.some(k=>!k))continue;
    const kits=group as Kit[];
    const a=kits[first],b=kits[mate];
    if(a.card.support||b.card.support||a.partner!==b.who||!last[1].endsWith('M2'))continue;
    const key=[a.card.name,b.card.name,...kits.map(k=>k.who).sort((x,y)=>x-y)].join('/');
    if(families.has(key))continue;
    families.add(key);
    const extra=kits.filter(t=>t!==a&&t!==b);
    const team=[a,b,...extra];
    const i=Number(a.spells[1].m===2),j=Number(b.spells[1].m===Number(last[0][3]));
    const end={a,b,i,j,rank:0,hit:new Float64Array(0),rescue:new Float64Array(0)};
    const rank=(pool:Kit[],k:number)=>{
      const old=team[k];
      const list=pool.filter(t=>t.who===old.who);
      const order=list.map(t=>{
        team[k]=t;
        const s=t.strength[links(t,team)];
        const guard=Math.min(t.spells[0].edge,t.spells[1].edge);
        // A second spell of the advantaged element saves a full neutral
        // hit across two exchanges and is usable without its DUO partner.
        const score=.177*s.total+.045*(s.hp+s.sustain)+s.bonus+1.75*guard;
        return {score,t};
      });
      team[k]=old;
      return order.sort((x,y)=>y.score-x.score);
    };
    const owned=[2,3,4].map(i=>rank(own,i));
    const guest=[2,3,4].map(i=>rank(borrowed,i));
    for(let pos=0;pos<3;pos++){
      const fixed=extra.map((t,k)=>t.card.support?owned[k][0]?.t:t);
      for(const choice of guest[pos].slice(0,3)){
        if(stop())break;
        fixed[pos]=choice.t;
        if(fixed.some(t=>!t))continue;
        const next=[a,b,...fixed];
        const cards=next.map(t=>t.card);
        if(new Set(cards.filter(t=>!t.support).map(t=>t.name)).size!==4||
            !candidateSatisfiesConstraints(input,{cards},catalog))continue;
        const line={end,team:next,value:0};
        const {score,plan}=schedule(space,line,true);
        if(!plan.length)continue;
        const estimate=score+.086*choice.score;
        const policy='effects-tail';
        const child=canonicalFormation(withPlan(withPolicy({id:'',cost:0,estimate,policy,cards,challengeIds},policy),plan,'flexible'));
        if(!used.has(child.id)){used.add(child.id);proposals.push(child);}
      }
    }
    if(families.size>=5)break;
  }
  const selected:Candidate[]=[],seen=new Set<string>();
  for(const t of proposals.sort((a,b)=>b.estimate-a.estimate)){
    const id=t.cards.map(c=>c.name).join('/');
    if(seen.has(id))continue;
    selected.push(t);
    seen.add(id);
    if(selected.length>=limit)break;
  }
  return selected;
}
