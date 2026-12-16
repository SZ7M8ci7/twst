import {parseMagicBuffsFromEtc} from '@/utils/buffParser';
import type {ParsedBuff} from '@/utils/buffParser';
import type {Candidate,SearchInput} from './types';
import type {Catalog} from './candidateGenerator';
import {attackLayout,attackTable,activity,type AttackUnit} from './v8Attack';
import {candidateSatisfiesConstraints,examUsesSupport,withPlan,withPolicy} from './variants';

type Pair=[string,string];
const pairKey=(p:Pair)=>p.slice().sort().join('+');
const planKey=(plan:Pair[])=>plan.map(pairKey).join('/');
const longBoost=(b:ParsedBuff)=>(b.durationTurns??1)>=3&&
  ['ATKUP','ダメージUP','属性ダメUP','クリティカル'].includes(b.buffOption);

/** Candidate for an extra validation batch. An active sustained boost can
 * improve two DUOs, but the favorable opening hand itself can be rare. */
export function hasAttackBridge(parent:Candidate,catalog:Catalog):boolean{
  if(parent.cost!==0||parent.cards.length!==5||parent.cards.some(c=>c.support))return false;
  return parent.cards.some(c=>{
    const raw=catalog[c.name];
    if(raw?.rare!=='SSR'||!c.selectedMagic.includes(2)||c.magicLevels[1]<5||
       !parent.cards.some(t=>t!==c&&catalog[t.name]?.chara===raw.duo))return false;
    return parseMagicBuffsFromEtc(raw,{allowM3:true}).some(b=>longBoost(b)&&
      (!b.attributeOption||raw.magic2atr===b.attributeOption)&&
      c.selectedMagic.some(m=>m!==2&&b.magicOption==='M'+m));
  });
}

/**
 * Priorities bias the timing of visible spells. The two spells in a pair
 * need not arrive together. The ordinary hand policy still chooses the legal
 * action and compares potential finishing blows on every turn.
 */
export function attackOrders(input:SearchInput,catalog:Catalog,parent:Candidate,rng:()=>number):Candidate[]{
  if(input.preset.kind!=='ATTACK'||examUsesSupport(input.preset)||parent.cost!==0||
     parent.cards.length!==5||parent.cards.some(c=>c.support)||!candidateSatisfiesConstraints(input,parent,catalog))return [];
  // The parent has already been selected. Analyze only these five cards.
  const table=attackTable({...input,roster:parent.cards,supports:[]},catalog,parent.challengeIds,()=>false);
  if(!table)return [];
  const team:AttackUnit[]=[];
  for(const c of parent.cards){
    const a=table.byName[0].get(c.name)?.find(v=>v.card.selectedMagic.join()===c.selectedMagic.join());
    if(!a||team.some(other=>a.id===other.id))return [];
    team.push(a);
  }
  const current=activity(team);
  const layout=attackLayout(table,team);
  const spells=team.flatMap((unit,owner)=>{
    const buffs=parseMagicBuffsFromEtc(catalog[unit.card.name],{allowM3:true});
    return unit.spells.map((m,j)=>{
      const slot=unit.card.selectedMagic[j],id=owner+'-M'+slot;
      const long=buffs.filter(b=>b.magicOption==='M'+slot&&longBoost(b));
      return {unit,owner,m,id,long,profile:current[owner],bonus:j?current[owner].damage1:current[owner].damage0};
    });
  });
  type Spell=typeof spells[number];
  const byId=new Map(spells.map(s=>[s.id,s]));
  const duo=(s:Spell,t:Spell)=>s.m.duoPower>0&&s.unit.duo===t.unit.who;
  const hit=(s:Spell,t:Spell)=>{
    let attack=1+s.profile.attackRate,damage=s.bonus,critical=s.profile.critical;
    for(const src of [s,t])for(const effect of src.m.effects){
      if((!effect.both&&src.owner!==s.owner)||(effect.attr&&effect.attr!==s.m.attr))continue;
      if(effect.type==='attack')attack+=effect.amount;
      if(effect.type==='damage')damage+=effect.amount;
      if(effect.type==='critical')critical=Math.min(1.25,critical+.25*effect.amount);
    }
    const active=duo(s,t),ratio=(active?s.m.duoPower:s.m.power)+damage/(s.m.attr==='無'?1.1:1);
    return s.unit.attack*attack*ratio*(active?2.4:s.m.hits)*s.m.vs*critical;
  };
  const rows=spells.flatMap((a,i)=>spells.slice(i+1).map(b=>{
    const x=hit(a,b),y=hit(b,a);
    const ids:Pair=x>=y?[a.id,b.id]:[b.id,a.id];
    return {ids,power:x+y,peak:Math.max(x,y),duos:Number(duo(a,b))+Number(duo(b,a)),
      boosts:[a,b].reduce((n,t)=>n+t.m.effects.filter(e=>e.type!=='cleanse').length,0)};
  }));
  const rowMap=new Map(rows.map(r=>[pairKey(r.ids),r]));
  const row=(pair:Pair)=>rowMap.get(pairKey(pair))!;
  const policy=withPolicy(parent,'effects-duo');
  const out:Candidate[]=[],seen=new Set<string>();
  if(parent.preferredPlanMode==='priority'&&parent.preferredPlan)seen.add(planKey(parent.preferredPlan));
  const add=(first:Pair[],next:Pair[])=>{
    if(out.length>=8||first.length!==5||next.length>5)return;
    for(const cycle of [first,next]){
      const ids=cycle.flat();
      if(new Set(ids).size!==ids.length||ids.some(id=>!byId.has(id)))return;
    }
    const plan=[...first,...next],key=planKey(plan);
    if(seen.has(key))return;
    seen.add(key);
    out.push(withPlan(policy,plan,'priority'));
  };

  // Reusing a DUO at turns five and six can fit two attacks into a single
  // three-turn buff. The first four pairs must not consume either spell.
  const bridges=rows.flatMap(r=>r.ids.flatMap((id,i)=>{
    const end=byId.get(id)!,partner=byId.get(r.ids[1-i])!;
    return spells.filter(s=>s.owner===end.owner&&!r.ids.includes(s.id)&&
      s.long.some(b=>!b.attributeOption||b.attributeOption===end.m.attr)).map(setup=>({
        r,setup,score:hit(end,partner)+.25*r.power+3*Number(duo(end,partner)),
      }));
  })).sort((a,b)=>b.score-a.score);
  const anchor=bridges[0]?.r??rows.slice().sort((a,b)=>b.peak+.15*b.power-a.peak-.15*a.power)[0];
  const setup=bridges[0]?.setup.id;
  const linked=rows.slice().sort((a,b)=>b.duos-a.duos||b.power-a.power);
  // A full matching can preserve more damage than greedy DUOs. Keep the
  // strongest repeatable pair across the boundary, including on buffless teams.
  const selected=layout.follow;
  const carry=selected.find(p=>p.some(id=>byId.get(id)!.owner===bridges[0]?.setup.owner)&&!p.includes(setup??''))??selected[0];
  const rest=selected.filter(p=>p!==carry).sort((a,b)=>
    Number(a.includes(setup??''))-Number(b.includes(setup??''))||row(b).duos-row(a).duos||row(b).power-row(a).power);
  add([...rest,carry],[carry]);
  const prefix:Pair[]=[];
  const spent=new Set(anchor.ids);
  for(const r of linked){
    if(r.ids.some(id=>spent.has(id)||id===setup))continue;
    prefix.push(r.ids);
    for(const id of r.ids)spent.add(id);
    if(prefix.length===3)break;
  }
  const remaining=spells.filter(s=>!spent.has(s.id));
  if(remaining.length===2){
    const prior:Pair=[remaining[0].id,remaining[1].id];
    const chain=[...prefix,prior,anchor.ids];
    add(chain,[anchor.ids]);
    add(chain,[anchor.ids,...prefix,prior]);
    add([...prefix.slice().reverse(),prior,anchor.ids],[anchor.ids]);
  }
  add([...rest,carry],[carry,...rest]);
  const byPoints=selected.slice().sort((a,b)=>row(b).boosts-row(a).boosts||row(b).peak-row(a).peak);
  add(byPoints,selected);
  add(selected.slice().reverse(),byPoints);
  // Seeded perturbations avoid spending every worker on identical priorities.
  for(let n=0;n<6&&out.length<8;n++){
    const shuffled=rest.map(p=>({p,key:rng()})).sort((a,b)=>a.key-b.key).map(x=>x.p);
    add([...shuffled,carry],n%2?[carry]:[carry,...shuffled]);
  }
  return out;
}
