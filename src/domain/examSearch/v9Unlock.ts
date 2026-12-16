import {attackTable,attackLayout,activity,type AttackUnit} from './v8Attack';
import {exchange9} from './v9Exchange';
import {canonicalFormation} from './v9Identity';
import {candidateSatisfiesConstraints,withPolicy} from './variants';
import type {Catalog} from './candidateGenerator';
import type {Candidate,SearchInput} from './types';

type Unit=AttackUnit;
type Trial={team:Unit[];beam:number;key:string;hit:number;life:number};
const unlock=(u:Unit)=>u.spells.some(m=>m.effects.some(t=>t.both&&t.type==='cleanse'));
const mark=(u:Unit)=>u.id+'#'+u.card.selectedMagic.join('');
const same=(a:Unit,b:Unit)=>a.id===b.id&&a.card.selectedMagic[0]===b.card.selectedMagic[0]&&a.card.selectedMagic[1]===b.card.selectedMagic[1];

// Estimate the damage and survival impact of one replacement after
// activating an available, unequipped shared debuff clear or immunity.
// Recompute every buddy and DUO, including those of the other four cards.
function evaluate(team:Unit[],pressure:number):Trial{
  const profiles=activity(team);
  let life=0,hit=0,normal=0,loss=0;
  for(let i=0;i<5;i++){
    const p=profiles[i],unit=team[i];
    life+=p.hp;
    hit+=p.power;
    for(const s of unit.spells){
      normal+=Number(s.attr==='無');
      if(p.frozen)for(const b of s.effects)if(b.type!=='cleanse')loss+=Math.min(.35,b.amount);
    }
  }
  const beam=hit-.013*normal*hit+.46*life+1.95*loss-.7*Math.max(0,7*pressure-life);
  return {key:team.map(mark).sort().join('/'),team,beam,hit,life};
}

// A protective buddy can make a self buff work throughout a long freeze.
// Re-equip the multi-hit self buff with M2 on a retained DUO team, including
// runners-up. The ordinary beam favors team effects and can miss this option.
export function immuneStrike9(input:SearchInput,catalog:Catalog,parents:Candidate[],stop:()=>boolean,limit=2){
  const ranked=new Map<string,Candidate>();
  if(input.preset.kind!=='ATTACK'||!input.supports.length||limit<=0||stop())return [];
  for(const [order,parent] of parents.entries()){
    if(stop())break;
    if(parent.cost||!input.preset.specialChallenges?.some(c=>parent.challengeIds.includes(c.id)&&
      c.effects.some(e=>e.kind==='playerFreeze'&&(e.duration??1)>=3)))continue;
    const table=attackTable(input,catalog,parent.challengeIds,stop);
    if(!table)break;
    const team:AttackUnit[]=[];
    for(const c of parent.cards){
      const u=table.byName[+c.support].get(c.name)?.find(a=>a.card.level===c.level&&a.card.totsu===c.totsu&&
        a.card.selectedMagic.join()===c.selectedMagic.join());
      if(u)team.push(u);
    }
    if(team.length!==5)continue;
    const active=activity(team);
    for(const [slot,u] of team.entries()){
      const p=active[slot];
      if(p.frozen||u.duo===undefined||!team.some(v=>v!==u&&v.who===u.duo))continue;
      for(const other of table.byId[u.id]){
        if(other.duo===undefined||same(u,other))continue;
        const m=other.card.selectedMagic.findIndex(id=>!u.card.selectedMagic.includes(id));
        const s=other.spells[m];
        if(!s||s.hits<=1||!s.effects.some(x=>!x.both&&x.amount>0&&(!x.attr||x.attr===s.attr)&&
          (x.type==='damage'||x.type==='attack')))continue;
        const next=team.slice();next[slot]=other;
        const q=activity(next)[slot];
        if(q.frozen)continue;
        // When the equipped outgoing spell boosts an entire party, a
        // personal burst can still be better if other allies are frozen.
        const change=q.power-p.power+.25*(q.hp-p.hp);
        if(change<=0)continue;
        const cards=next.map(v=>v.card);
        if(!candidateSatisfiesConstraints(input,{cards},catalog))continue;
        const key=next.map(mark).sort().join('/');
        const estimate=change-.35*order;
        if((ranked.get(key)?.estimate??-Infinity)>=estimate)continue;
        ranked.set(key,canonicalFormation(withPolicy({...parent,cards,estimate},'learned-hand-v9-tail')));
      }
    }
  }
  return [...ranked.values()].sort((a,b)=>b.estimate-a.estimate).slice(0,limit);
}

export function unlockTeams9(input:SearchInput,catalog:Catalog,stop:()=>boolean){
  const exchange=exchange9(input,catalog,stop);
  return (parent:Candidate,limit=12)=>{
    const out:Candidate[]=[];
    const freeze=input.preset.specialChallenges?.some(c=>parent.challengeIds.includes(c.id)&&
      c.effects.some(e=>e.kind==='playerFreeze'&&(e.duration??1)>=3));
    if(!freeze||!input.supports.length||parent.cost||input.preset.kind!=='ATTACK'||stop()||limit<=0)return out;
    const table=attackTable(input,catalog,parent.challengeIds,stop);
    if(!table)return out;
    const bodies=[parent,...exchange(parent,0,3),...exchange(parent,2,2)];
    const visited=new Set<string>(),offered=new Set<string>(),forward=new Map<string,Trial>();
    const keep=(t:Trial)=>{
      if(out.length>=limit||offered.has(t.key))return;
      const cards=t.team.map(x=>x.card);
      if(!candidateSatisfiesConstraints(input,{cards},catalog))return;
      const proposal=canonicalFormation(withPolicy({...parent,cards,estimate:t.beam},'effects-duo'));
      if(proposal.id===parent.id)return;
      out.push(proposal);
      offered.add(t.key);
    };
    let expansions=0;
    for(const [index,seed] of bodies.entries()){
      if(stop())return out;
      const team:Unit[]=[];
      for(const c of seed.cards){
        const v=table.byName[+c.support].get(c.name)?.find(u=>u.card.totsu===c.totsu&&u.card.level===c.level&&
          u.card.selectedMagic.join()===c.selectedMagic.join());
        if(v)team.push(v);
      }
      if(team.length!==5)continue;
      const row=evaluate(team,table.pressure);
      if(visited.has(row.key))continue;
      visited.add(row.key);
      if(index===1||index===4)keep(row);
      const changed:Trial[]=[];
      for(let slot=0;slot<5;slot++){
        const u=team[slot];
        if(unlock(u))continue;
        for(const variant of table.byId[u.id]){
          if(same(u,variant)||!unlock(variant))continue;
          const next=team.slice();next[slot]=variant;
          const trial=evaluate(next,table.pressure);
          changed.push(trial);
          forward.set(trial.key,trial);
        }
      }
      const lead=changed.sort((x,y)=>y.beam-x.beam)[0];
      if(!lead)continue;
      keep(lead);
      if(++expansions>2)continue;
      const threshold=lead.beam-12;
      for(let slot=0;slot<5;slot++){
        if(stop())return out;
        const u=lead.team[slot];
        if(unlock(u)||u.card.support)continue;
        const used=new Set(lead.team.map(t=>t.id));
        for(const [i,v] of table.own.entries()){
          if((i&127)===0&&stop())return out;
          if(used.has(v.id))continue;
          const next=lead.team.slice();next[slot]=v;
          const entry=evaluate(next,table.pressure);
          if(entry.beam>=threshold)forward.set(entry.key,entry);
        }
      }
    }
    const all=[...forward.values()];
    const chosen=new Set<Trial>();
    for(const metric of [(x:Trial)=>x.beam,(x:Trial)=>x.hit,(x:Trial)=>x.hit+1.25*x.life]){
      for(const v of all.sort((a,b)=>metric(b)-metric(a)).slice(0,12))chosen.add(v);
    }
    for(const t of chosen){
      if(stop())return out;
      const p=attackLayout(table,t.team);
      t.beam=p.utility+.18*t.beam+.3*t.life;
    }
    for(const t of [...chosen].sort((a,b)=>b.beam-a.beam)){
      if(stop()||out.length>=limit)break;
      keep(t);
    }
    return out;
  };
}
