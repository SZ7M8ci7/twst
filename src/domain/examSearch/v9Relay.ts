import {basicSpace,type BasicSpace} from './v8Basic';
import {candidateSatisfiesConstraints,challengeVariants,withPlan,withPolicy} from './variants';
import {canonicalFormation} from './v9Identity';
import type {SearchInput,Candidate} from './types';
import type {Catalog} from './candidateGenerator';

type Kit=BasicSpace['own'][number];
type Ranked={team:Kit[];score:number;last:number;pair:number;helper:number};
const available=(team:Kit[],kit:Kit)=>!team.some(a=>kit.card.support?a.card.support:
  !a.card.support&&kit.card.name===a.card.name);
function maskOf(t:Kit,team:Kit[]){
  let m=0;
  for(const u of team)if(u!==t)m|=t.bits[u.who];
  return m;
}
function fit(team:Kit[],r:Ranked,e:BasicSpace){
  const a=team[0],b=team[1],d=team[2];
  const ending=a.spells[r.last];
  const boost=b.spells[r.pair];
  const helper=d?.spells[r.helper];
  const cast=(mask:number)=>e.hit(e.e,a.strength[mask],a.spells,r.last,ending.m===2&&a.partner===b.who,
    true,boost,a.spells[1-r.last],helper);
  return a.strength.map((_,mask)=>cast(mask));
}

// Start from a finisher, a partner to trigger the DUO and a helper who
// can remove freeze before setup, share an effect or fire another DUO.
// A persistent cleanse is different from immunity for just one turn.
function anchors(space:BasicSpace,stop:()=>boolean,limit:number){
  const {own,borrowed,e,hit}=space;
  const all=own.concat(borrowed);
  const ranked:Ranked[]=[];
  const options=new Map<number,Kit[]>();
  const helpers:{kit:Kit;j:number}[]=[];
  const types=new Set<string>();
  for(const kit of all){
    if(!options.has(kit.who))options.set(kit.who,[]);
    options.get(kit.who)!.push(kit);
    for(let j=0;j<2;j++){
      const m=kit.spells[j];
      if(!m.boosts.some(x=>x.shared&&(e.freeze&&(x.clears||x.protects)||
          x.lasting&&(x.atk||x.damage||x.crit))))continue;
      const key=kit.card.name+Number(kit.card.support)+'/'+m.m;
      if(!types.has(key)){types.add(key);helpers.push({kit,j});}
    }
  }
  // Keep different borrowed and owned closers, even if the borrowed
  // copy has higher power in isolation. It may take up a key support.
  for(const a of all){
    if(stop())return [];
    if(a.partner<0)continue;
    const last=a.spells.findIndex(t=>t.m===2);
    if(last<0||a.spells[last].edge<.4)continue;
    const s=a.strength[a.possible];
    const upper=hit(e,{...s,immune:true},a.spells,last,true,true,undefined,a.spells[last^1]);
    if(upper<e.hp*.143)continue;
    const byPartner=new Map<string,Ranked>();
    for(const b of options.get(a.partner)??[]){
      if(!available([a],b))continue;
      const x=b.strength[b.bits[a.who]],borrowed=Number(a.card.support||b.card.support);
      for(let pair=0;pair<2;pair++){
        const y=b.spells[pair];
        const peak=hit(e,s,a.spells,last,true,true,y,a.spells[last^1]);
        const full=hit(e,{...s,immune:true},a.spells,last,true,true,y,a.spells[last^1]);
        const single=peak+.51*(full-peak)+.063*s.total+.079*x.total+
          .73*(s.bonus+x.bonus)+1.25*y.edge+
          1.25*Number(b.partner===a.who&&y.m===2)+Number(!borrowed)*1.2;
        const key=b.card.name+Number(b.card.support);
        if(single>(byPartner.get(key)?.score??-Infinity))byPartner.set(key,{team:[a,b],last,pair,score:single,helper:-1});
      }
    }
    ranked.push(...[...byPartner.values()].sort((a,b)=>b.score-a.score).slice(0,3));
  }
  ranked.sort((a,b)=>b.score-a.score);
  const few=new Map<string,number>();
  const triples:Ranked[]=[];
  let families=0;
  for(const r of ranked){
    if(stop())return [];
    const [a,b]=r.team;
    const key=a.card.name+Number(a.card.support);
    const count=few.get(key)??0;
    if(count>=3)continue;
    few.set(key,count+1);
    const possible:Ranked[]=[];
    const propose=(kit:Kit,j:number)=>{
      if(!available(r.team,kit))return;
      const x={...r,team:[a,b,kit],helper:j};
      const upside=fit(x.team,x,space);
      const actual=upside[maskOf(a,x.team)],max=upside[a.possible];
      const aid=kit.strength[maskOf(kit,x.team)],pair=b.strength[maskOf(b,x.team)];
      const same=Number(kit.spells[j].m===2&&kit.partner===a.who);
      const quality=.45*actual+.55*max+.36*r.score+.78*aid.bonus+.52*pair.bonus+
        .085*aid.total+.041*pair.total+.28*kit.strength[kit.possible].bonus+
        1.1*same+.99*kit.spells[j].edge;
      x.score=quality;possible.push(x);
    };
    for(const z of helpers)propose(z.kit,z.j);
    for(const z of all)if(z.partner===a.who){
      const j=z.spells[0].m===2?0:1;
      propose(z,j);
    }
    possible.sort((a,b)=>b.score-a.score);
    const seen=new Set<string>();
    for(const p of possible){
      const t=p.team[2].card;
      if(seen.has(t.name))continue;
      seen.add(t.name);
      triples.push(p);
      if(seen.size===3)break;
    }
    if(++families>=limit*4)break;
  }
  return triples.sort((a,b)=>b.score-a.score);
}

// Complete an anchor using the remaining two open slots. A linked pair
// must earn its two slots through damage, survival or concrete DUO hits.
function extend(space:BasicSpace,r:Ranked,peaks:number[],size:number,stop:()=>boolean){
  const {team}=r;
  const fixed=team.map(u=>maskOf(u,team));
  const has=team.some(u=>u.card.support);
  const pool=has?space.own:team.length===4&&space.borrowed.length?space.borrowed:space.own.concat(space.borrowed);
  const candidates:{kit:Kit;score:number}[]=[];
  const {e}=space;
  let floor=-Infinity;
  for(let k=0;k<pool.length;k++){
    if((k&255)===0&&stop())return [];
    const kit=pool[k];
    if(!available(team,kit))continue;
    const m=maskOf(kit,team);
    const add=kit.strength[m];
    let hp=add.hp+add.sustain,power=add.total,bonus=add.bonus;
    let mutual=0;
    let advantage=kit.spells[0].edge+kit.spells[1].edge;
    for(let j=0;j<team.length;j++){
      const t=team[j];
      const a=t.strength[fixed[j]|t.bits[kit.who]];
      hp+=a.hp+a.sustain;power+=a.total;bonus+=a.bonus;
      advantage+=t.spells[0].edge+t.spells[1].edge;
      if(kit.partner===t.who&&t.partner===kit.who)mutual++;
    }
    const mask=fixed[0]|team[0].bits[kit.who],peak=peaks[mask];
    const predicted=team.length===3?.56*peak+.44*peaks[team[0].possible]:peak;
    const margin=hp-e.incoming*((team.length+1)*1.47-.38*advantage);
    const prior=team.length===3?.46*(kit.strength[kit.possible].bonus-add.bonus):0;
    const lack=Math.max(0,(team.length===3?.78:1)*e.hp+.8*peak-(.54+.46*e.early)*power);
    const score=predicted+1.14*bonus+.042*power+prior+1.45*mutual-.43*lack+.51*Math.min(0,margin);
    if(score<=floor)continue;
    candidates.push({kit,score});
    if(candidates.length>=size*5){
      candidates.sort((a,b)=>b.score-a.score);
      candidates.length=size*2;
      floor=candidates[candidates.length-1].score;
    }
  }
  const used=new Set<string>();
  const out:Ranked[]=[];
  candidates.sort((a,b)=>b.score-a.score);
  for(const {kit,score} of candidates){
    const id=kit.card.name+Number(kit.card.support);
    if(used.has(id))continue;
    out.push({...r,team:[...team,kit],score});used.add(id);
    if(out.length===size)break;
  }
  return out;
}

// The last two turns are part of the assignment. Find four opening
// spells among the six others, considering both orders. For a three-turn
// finish use only two. The UI evaluates this preference on actual draws.
function order(space:BasicSpace,r:Ranked){
  const {team}=r,{hit,e}=space;
  const stats=team.map(u=>u.strength[maskOf(u,team)]);
  const own=(x:number)=>team[x>>1];
  const spell=(x:number)=>own(x).spells[x&1];
  const duo=(x:number,y:number)=>spell(x).m===2&&own(x).partner===own(y).who;
  const price=(x:number,y:number)=>.4955+1.5*spell(x).edge+3*Number(duo(x,y));
  const damage=(x:number,y:number,before:boolean)=>hit(e,stats[x>>1],own(x).spells,x&1,duo(x,y),false,
    before?spell(y):undefined,undefined,undefined,own(x)===own(y));
  const last=r.last,setup=last^1,previous=r.helper+4,mate=r.pair+2;
  const peak=hit(e,stats[0],team[0].spells,last,true,true,spell(mate),spell(setup),spell(previous));
  const first=damage(mate,last,false),prep=damage(previous,setup,false)+damage(setup,previous,true);
  const money=price(previous,setup)+price(setup,previous)+price(mate,last)+price(last,mate);
  const open=[mate^1,previous^1,6,7,8,9];
  const power=new Float64Array(100),bonus=new Float64Array(100);
  for(const i of open)for(const j of open)if(i!==j){
    power[i*10+j]=damage(i,j,false)+damage(j,i,true);
    bonus[i*10+j]=price(i,j)+price(j,i);
  }
  let high=-Infinity,firstPair=-1,secondPair=-1;
  const evaluate=(a:number,b:number)=>{
    const count=b<0?3:4;
    const target=e.hp+(2*count-3)*e.recover;
    const action=(power[a]+(b<0?prep:power[b]))*e.early+(b<0?0:prep)+first;
    const size=target-action;
    const tolerance=e.incoming?Math.min(7,3.8+e.recover):1.5;
    const adjusted=Math.min(target,action+.65*tolerance);
    const risk=Math.max(0,-size-tolerance)+Math.max(0,size-peak);
    const total=money+bonus[a]+(b<0?0:bonus[b]);
    const value=(adjusted+peak+total)*(1-.04*count)-1.25*risk-.17*Math.abs(size);
    if(value>high){high=value;firstPair=a;secondPair=b;}
  };
  for(let i=0;i<6;i++)for(let j=0;j<6;j++)if(i!==j){
    const a=open[i]*10+open[j];
    evaluate(a,-1);
    // Both opening orders have the same attenuation in this estimate.
    for(let k=i+1;k<6;k++)if(k!==j)for(let m=0;m<6;m++)if(m!==k&&m!==i&&m!==j)
      evaluate(a,open[k]*10+open[m]);
  }
  const code=(k:number)=>(k>>1)+'-M'+spell(k).m;
  const pair=(n:number):[string,string]=>[code(Math.floor(n/10)),code(n%10)];
  const plan=[firstPair,secondPair,previous*10+setup,mate*10+last].filter(k=>k>=0).map(pair);
  return {value:high,plan};
}

// Keep several physically different chains for the short simulation stage.
export function* relay9(input:SearchInput,catalog:Catalog,stop:()=>boolean,limit=14):Generator<Candidate>{
  if(input.preset.kind!=='BASIC'||stop())return;
  const challengeIds=challengeVariants(input)[0];
  const space=basicSpace(input,catalog,stop,challengeIds);
  if(!space||space.e.mixed)return;
  const triples=anchors(space,stop,14),queue:Candidate[]=[];
  let selected=0;
  const occurrences=new Map<string,number>();
  for(const a of triples){
    if(stop())return;
    const key=a.team[0].card.name;
    if((occurrences.get(key)??0)>=4)continue;
    occurrences.set(key,(occurrences.get(key)??0)+1);
    const prices=fit(a.team,a,space);
    const options=extend(space,a,prices,7,stop);
    for(const prefix of options){
      if(stop())return;
      for(const full of extend(space,prefix,prices,3,stop)){
        const cards=full.team.map(t=>t.card);
        if(!candidateSatisfiesConstraints(input,{cards},catalog))continue;
        const {plan,value}=order(space,full);
        const policy=plan.length===3?'effects-finish-3':'effects-finish-4';
        const seed=withPolicy({cards,policy,id:'',challengeIds,cost:0,estimate:value+.053*full.score},policy);
        queue.push(canonicalFormation(withPlan(seed,plan,'flexible')));
      }
    }
    if(++selected===20)break;
  }
  const seen=new Set<string>(),families=new Map<string,number>();
  for(const c of queue.sort((a,b)=>b.estimate-a.estimate)){
    if(stop())return;
    const k=c.cards.map(t=>t.name).join('|');
    const end=c.preferredPlan![c.preferredPlan!.length-1][1];
    const name=c.cards[Number(end[0])].name;
    const n=families.get(name)??0;
    if(seen.has(k)||n>=5)continue;
    families.set(name,n+1);seen.add(k);
    yield c;
    if(seen.size>=limit)return;
  }
}
