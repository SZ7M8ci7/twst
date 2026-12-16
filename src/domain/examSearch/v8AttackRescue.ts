import {canonicalFormation} from './v9Identity';
import type {SearchInput,Candidate} from './types';
import type {Catalog} from './candidateGenerator';
import {challengeVariants,examUsesSupport,candidateSatisfiesConstraints,withPolicy,withPlan} from './variants';
import {attackTable,type AttackTable,type AttackUnit} from './v8Attack';
import {healContinueDict,healDict,recalculateHP} from '@/utils/calculations';
import {getBuddyStatusForCharacter,getBuddyStatusSummary} from '@/utils/buddyEffects';

type Row={team:AttackUnit[];score:number};

// The standard table estimates one cycle. The second cycle is important
// here: instant healing is often available twice, whereas a long freeze
// can block the first use of regeneration unless a buddy grants immunity.
// Regeneration scales with base card HP, excluding the buddy HP increase.
function durability(table:AttackTable,stop:()=>boolean){
  const hp=new Map<AttackUnit,number[]>();
  const present=new Set(Object.values(table.catalog).map(c=>c.chara));
  for(const variants of table.byId){
    if(stop())break;
    const card=variants[0].card,c=table.catalog[card.name];
    const base=recalculateHP(c,card.level,card.totsu===4)/1000;
    const buddies:number[]=[];
    for(let k=1;k<=3;k++){
      if(!present.has(c['buddy'+k+'c']))continue;
      const status=getBuddyStatusForCharacter(c,k,{totsu:card.totsu,isActive:true});
      buddies.push(getBuddyStatusSummary(status,card.buddyLevels[k-1]).hpRate);
    }
    for(const unit of variants){
      let heal=0,regen=0;
      for(const m of unit.card.selectedMagic){
        const key=c['magic'+m+'heal']+unit.card.magicLevels[m-1];
        heal+=unit.attack*(healDict[key]??0);
        regen+=base*(healContinueDict[key]??0);
      }
      const buffs=unit.spells.filter(s=>s.effects.some(b=>b.type!=='cleanse')).length;
      hp.set(unit,unit.profiles.map((p,mask)=>{
        const blood=base*(1+buddies.reduce((rate,v,j)=>mask&(1<<j)?rate+v:rate,0));
        const sustained=blood+1.8*heal+(p.frozen?1:5)*regen;
        return p.hp*.4+sustained*.6+.8*buffs;
      }));
    }
  }
  return hp;
}

// In a long fight a team that survives turn ten can receive points without
// a KO. Explore a separate durability frontier using the existing ATK table.
// Keep a single loadout per physical lineup, revisiting spells for each
// member as newly activated buddies can change the best loadout.
function frontier(table:AttackTable,power:number,hp:Map<AttackUnit,number[]>,stop:()=>boolean){
  let beam:Row[]=[{team:[],score:0}];
  const value=(unit:AttackUnit,mask:number)=>{
    const p=unit.profiles[mask];
    return hp.get(unit)![mask]+power*p.power;
  };
  for(let i=0;i<5;i++){
    const pool=i===0?table.support:table.own;
    const rows:Row[]=[];
    for(const {team} of beam){
      if(stop())return [];
      const fixed:Row[]=[];
      const next:Row[]=[];
      let low=-Infinity;
      for(const a of pool){
        let mask=0,duplicate=false;
        for(const b of team){
          if(a.id===b.id){duplicate=true;break;}
          mask|=a.link[b.who];
        }
        if(duplicate)continue;
        if(!fixed[a.who]){
          let score=0;
          const changed=team.map((b,j)=>{
            let high=-Infinity,pick=b;
            for(const t of table.byId[b.id]){
              let role=t.link[a.who];
              for(let k=0;k<team.length;k++)if(k!==j)role|=t.link[team[k].who];
              const s=value(t,role);
              if(s>high){high=s;pick=t;}
            }
            score+=high;
            return pick;
          });
          fixed[a.who]={team:changed,score};
        }
        // Avoid discarding the support before it can meet an immunity buddy.
        const score=i===0?Math.max(...hp.get(a)!)+power*a.profiles[0].power:fixed[a.who].score+value(a,mask);
        if(score<=low)continue;
        const expanded=[...fixed[a.who].team,a];
        if(table.canFinish&&!table.canFinish(expanded.map(t=>t.card)))continue;
        next.push({team:expanded,score});
        if(i&&next.length>=30){
          next.sort((a,b)=>b.score-a.score);next.length=10;low=next[9].score;
        }
      }
      rows.push(...next);
    }
    beam=[];
    const seen=new Set<string>();
    for(const row of rows.sort((a,b)=>b.score-a.score)){
      const key=row.team.map(t=>t.id).sort((a,b)=>a-b).join(',');
      if(seen.has(key))continue;
      seen.add(key);beam.push(row);
      if(beam.length>=36)break;
    }
  }
  return beam;
}

// Quick fallback if the first deck rarely survives. A regenerating support
// profits from having enough turns left to receive all ticks. Keep instant
// heals for after the opening damage and front-load them in the second cycle.
function secondPolicy(c:Candidate,catalog:Catalog){
  const spells=c.cards.flatMap((t,j)=>t.selectedMagic.map(m=>{
    const u=catalog[t.name],key=u['magic'+m+'heal']+t.magicLevels[m-1];
    return {id:j+'-M'+m,regen:(healContinueDict[key]??0)*12,instant:Number((healDict[key]??0)>0),support:t.support};
  }));
  if(!spells.some(s=>s.support&&s.regen))return withPolicy(c,'effects-duo');
  const plan:NonNullable<Candidate['preferredPlan']>=[];
  for(let cycle=0;cycle<2;cycle++){
    const value=(s:typeof spells[number])=>(cycle||s.support?s.regen:0)+(cycle?1:-1)*s.instant;
    const sorted=spells.slice().sort((a,b)=>value(b)-value(a));
    for(let i=0;i<10;i+=2)plan.push([sorted[i].id,sorted[i+1].id]);
  }
  return withPlan(c,plan,'priority');
}

export function* attackRescue(input:SearchInput,catalog:Catalog,stop:()=>boolean,lane:number):Generator<Candidate>{
  if(stop()||input.preset.kind!=='ATTACK'||!examUsesSupport(input.preset))return;
  if(input.roster.filter(c=>c.level>=100).length>=4)return;
  const ids=challengeVariants(input)[0];
  const table=attackTable(input,catalog,ids,stop);
  if(!table)return;
  const weight=lane%2?.20:.30;
  const hp=durability(table,stop);
  if(stop())return;
  let n=0;
  for(const {team,score} of frontier(table,weight,hp,stop)){
    if(stop())return;
    // High raw damage helps recruit attackers, but once the final team
    // is known a multi-hit or mitigating spell can be worth more over 10T.
    const sorted=team.map((a,i)=>{
      let best=a,high=-Infinity;
      for(const option of table.byId[a.id]){
        let mask=0;
        for(let j=0;j<team.length;j++)if(i!==j)mask|=option.link[team[j].who];
        const p=option.profiles[mask];
        const combos=option.spells.filter(s=>s.hits>1).length;
        const value=hp.get(option)![mask]+.15*p.power+.8*combos;
        if(value>high){high=value;best=option;}
      }
      return best;
    }).sort((a,b)=>a.id-b.id);
    const cards=sorted.map(t=>t.card);
    if(!candidateSatisfiesConstraints(input,{cards},catalog))continue;
    if(stop())return;
    const c=withPolicy({id:'',cards,policy:'reserve',cost:0,estimate:score,challengeIds:ids},'reserve');
    yield canonicalFormation(n===1?secondPolicy(c,catalog):c);
    if(++n===4)return;
  }
}
