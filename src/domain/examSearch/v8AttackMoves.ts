import type {Catalog} from './candidateGenerator';
import type {Candidate,SearchCard,SearchInput} from './types';
import {candidateSatisfiesConstraints,challengeVariants,withPlan,withPolicy} from './variants';
import {activity,attackLayout,attackLoadout,attackTable,type AttackTable,type AttackUnit} from './v8Attack';

type Team=AttackUnit[];
type View={health:number;chain:number;points:number};
type Proposal={team:Team;power:number;fit:number};
type Ranked={team:Team;layout:ReturnType<typeof attackLayout>};
const key=(team:Team)=>team.map(a=>a.id+'/'+a.card.selectedMagic.join('')).join(',');
const same=(a:SearchCard,b:SearchCard)=>a.support===b.support&&a.name===b.name&&a.level===b.level&&
  a.totsu===b.totsu&&a.selectedMagic.join()===b.selectedMagic.join()&&
  a.buddyLevels.join()===b.buddyLevels.join()&&a.magicLevels.join()===b.magicLevels.join();

function parentTeam(table:AttackTable,parent:Candidate):Team|undefined{
  if(parent.cards.length!==5||parent.cards.filter(c=>c.support).length!==Number(table.unified))return;
  const team:Team=[];
  for(const card of parent.cards){
    const unit=table.byName[+card.support].get(card.name)?.find(a=>same(a.card,card));
    if(!unit||team.some(b=>b.id===unit.id))return;
    team.push(unit);
  }
  return team;
}

type Profile=AttackUnit['profiles'][number];
const quality=(p:Profile,v:View)=>p.power+v.health*p.hp+v.points*p.bonus+v.chain*p.chain;

function assess(team:Team,v:View,floor:number):Proposal{
  let power=0,hp=0,fit=0;
  for(const p of activity(team)){
    power+=p.power;
    hp+=p.hp;
    fit+=quality(p,v);
  }
  return {team,power,fit:fit-1.6*Math.max(0,floor-hp)};
}

// Fix four positions and try every legal replacement including support.
// A new character may restore or remove several DUOs simultaneously. The
// remaining four cards can re-equip in response to that identity, regardless
// of which outfit or spells the replacement uses.
function replacements(table:AttackTable,base:Team,slot:number,view:View,floor:number,
  stop:()=>boolean,adjust:boolean){
  const pool=base[slot].card.support?table.support:table.own;
  const fixed=base.filter((_,i)=>i!==slot);
  const responses=new Map<number,{cards:Team;power:number;hp:number;fit:number}>();
  const choices:Proposal[]=[];
  for(let j=0;j<pool.length;j++){
    if(!(j%64)&&stop())break;
    const a=pool[j];
    if(base.some(b=>b.id===a.id))continue;
    let response=responses.get(a.who);
    if(!response){
      const cards=base.slice();
      let power=0,hp=0,fit=0;
      for(let i=0;i<5;i++){
        if(i===slot)continue;
        let chosen=base[i],high=-Infinity,stat:Profile|undefined;
        for(const option of adjust?table.byId[chosen.id]:[chosen]){
          let mask=option.link[a.who];
          for(let k=0;k<5;k++)if(k!==slot&&k!==i)mask|=option.link[base[k].who];
          const p=option.profiles[mask];
          const s=quality(p,view);
          if(s>high){high=s;chosen=option;stat=p;}
        }
        if(!stat)continue;
        cards[i]=chosen;
        power+=stat.power;
        hp+=stat.hp;
        fit+=high;
      }
      response={cards,power,hp,fit};
      responses.set(a.who,response);
    }
    let mask=0;
    for(const b of fixed)mask|=a.link[b.who];
    const p=a.profiles[mask],team=response.cards.slice();
    team[slot]=a;
    if(table.canFinish&&!table.canFinish(team.map(t=>t.card)))continue;
    const fit=response.fit+quality(p,view)-1.6*Math.max(0,floor-response.hp-p.hp);
    choices.push({team,power:response.power+p.power,fit});
  }
  return choices;
}

function equipment(table:AttackTable,base:Team,view:View,floor:number){
  let teams:Team[]=[[]];
  for(const unit of base){
    const options=table.byId[unit.id];
    teams=teams.flatMap(team=>options.map(o=>[...team,o]));
  }
  return teams.map(team=>assess(team,view,floor));
}

// Use several high-scoring identities per slot so nearly identical equipment
// permutations do not monopolize the more expensive pair assignment.
function shortlist(rows:Proposal[],slot:number){
  const proposals:Team[]=[],ids=new Set<number>();
  rows.sort((a,b)=>b.fit-a.fit);
  for(const row of rows){
    if(slot>=0){
      const id=row.team[slot].id;
      if(ids.has(id))continue;
      ids.add(id);
    }
    proposals.push(row.team);
    if(proposals.length>=(slot<0?7:5))break;
  }
  for(const row of rows.sort((a,b)=>b.power-a.power).slice(0,2))proposals.push(row.team);
  return proposals;
}

const planned=(candidate:Candidate,layout:Ranked['layout'],mode:'turn'|'priority',burst=false)=>{
  // One cycle is exactly five legal pairs. At the end of the template the
  // ordinary effects-duo policy takes over. A hidden pair is never forced.
  const first=burst?layout.follow:layout.plan;
  const extra=mode==='priority'?5:Math.max(0,Math.min(5,Math.ceil(layout.actions/2)-5));
  return withPlan(candidate,[...first,...layout.follow.slice(0,extra)],mode);
};

export function attackMoves(input:SearchInput,catalog:Catalog,stop:()=>boolean){
  const sent=new Set<string>();
  const legalIds=challengeVariants(input);
  return (parent:Candidate,round:number):Candidate[]=>{
    if(stop()||parent.cost!==0||input.preset.kind!=='ATTACK')return [];
    if(!legalIds.some(ids=>ids.length===parent.challengeIds.length&&ids.every(id=>parent.challengeIds.includes(id))))return [];
    const ready=attackTable(input,catalog,parent.challengeIds,stop);
    if(!ready)return [];
    const team=parentTeam(ready,parent);
    if(!team||!candidateSatisfiesConstraints(input,parent,catalog))return [];
    const {unified}=ready,route=round%3;
    const view:View=unified
      ?[{health:.40,chain:1,points:.3},{health:1.1,chain:4,points:.7},{health:.72,chain:2,points:1.8}][route]
      :[{health:0,chain:.2,points:2.6},{health:.04,chain:1,points:4.8},{health:.02,chain:2.4,points:1.5}][route];
    const emphasize=!unified&&route===1;
    const baseline=attackLayout(ready,team,emphasize);
    const floor=unified?Math.min(baseline.hp*(route===1?.97:.89),ready.pressure*9):0;
    const results:Candidate[]=[];
    const offer=(candidate:Candidate)=>{
      if(results.length>=12||parent.id===candidate.id||sent.has(candidate.id)||stop())return;
      if(!candidateSatisfiesConstraints(input,candidate,catalog))return;
      results.push(candidate);
      sent.add(candidate.id);
    };
    const direct=withPolicy(parent,'effects-duo');
    offer(direct);
    offer(withPolicy({...direct,cards:attackLoadout(ready,team).map(t=>t.card)},direct.policy));
    if(!unified){
      offer(planned(direct,baseline,'turn'));
      offer(planned(direct,baseline,'turn',true));
      if(route!==2)offer(planned(direct,baseline,'priority'));
      if(route===2)offer(withPlan(direct,baseline.plan.slice().reverse(),'turn'));
    }
    const scored:Ranked[]=[],leaders:Ranked[]=[];
    const seen=new Set([key(team)]);
    for(let i=-1;i<team.length&&!stop();i++){
      const raw=i<0?equipment(ready,team,view,floor):
        replacements(ready,team,i,view,floor,stop,route!==1);
      const local:Ranked[]=[];
      for(const candidate of shortlist(raw,i)){
        if(stop())return results;
        const id=key(candidate);
        if(seen.has(id))continue;
        seen.add(id);
        const layout=attackLayout(ready,candidate,emphasize);
        local.push({team:candidate,layout});
      }
      local.sort((a,b)=>b.layout.utility-a.layout.utility);
      if(local[0])leaders.push(local[0]);
      scored.push(...local);
    }
    const make=(r:Ranked)=>withPolicy({...direct,cards:r.team.map(t=>t.card),estimate:r.layout.utility},'effects-duo');
    // Include one candidate for each slot as well as the strongest overall.
    scored.sort((a,b)=>b.layout.utility-a.layout.utility);
    leaders.sort((a,b)=>b.layout.utility-a.layout.utility);
    for(const row of leaders)offer(make(row));
    if(scored.length){
      const cards=attackLoadout(ready,scored[0].team).map(t=>t.card);
      offer(withPolicy({...direct,cards},direct.policy));
    }
    if(!unified){
      for(const row of scored.slice(0,2))offer(planned(make(row),row.layout,'turn'));
    }
    for(const row of scored){
      if(results.length===12||stop())break;
      offer(make(row));
    }
    return results;
  };
}
