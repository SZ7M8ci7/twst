import { createEstimator, type Catalog } from './candidateGenerator';
import { cardVariants, withPolicy } from './variants';
import { changeEquipment, focusedProposals, swapCard } from './v4Proposals';
import { developmentSignals } from './adaptiveSearch';
import type { Candidate, SearchInput, SearchResult, SearchCard, PolicyKind } from './types';

type Offer = (candidate:Candidate)=>boolean;
const identity=(c:SearchCard)=>Number(c.support)+c.name;
const signature=(r:SearchResult)=>JSON.stringify(r.candidate.cards.map(identity).sort());

/** A parent can be a near win. Its fitness only governs future proposals,
 * never its displayed score. Avoid spending the whole pool on spell variants. */
export function breedingPool(rows:SearchResult[],attempts:number) {
  const used=new Set<string>();
  return rows.map(r=>developmentSignals(r,attempts))
    .sort((a,b)=>b.value-a.value || b.fitness-a.fitness)
    .map(r=>r.row).filter(r=>{
      const key=signature(r);
      if(used.has(key))return false;
      used.add(key);
      return true;
    }).slice(0,8);
}

export function v5Proposals(input:SearchInput,catalog:Catalog,nonce:string,stop:()=>boolean){
  const styles=focusedProposals(input,catalog,nonce+':styles',stop);
  const excluded=new Set(input.excludedSupportNames);
  const variants=(support:boolean)=>(support?input.supports:input.roster)
    .filter(c=>!support||!excluded.has(c.name)).flatMap(c=>cardVariants(c,catalog[c.name].rare,support));
  const owned=variants(false), borrowed=variants(true);
  const {kind}=input.preset;
  // When no team can finish, a support and its partners may need to
  // change spells together. Only use equipment present in the legal pool.
  function* pairedSpells(team:Candidate) {
    for(const third of [true,false]){
      const cards=team.cards.map(card=>{
        const raw=catalog[card.name];
        if(raw.rare!=='SSR'||card.magicLevels[1]<5||
          !team.cards.some(c=>c!==card&&catalog[c.name].chara===raw.duo))return card;
        const variants=cardVariants(card,raw.rare,card.support);
        return third?variants.find(v=>v.selectedMagic.join()==='2,3')??variants[0]:variants[0];
      });
      yield withPolicy({...team,cards},'learned-hand-v3');
    }
  }
  const alternate:PolicyKind=kind==='DEFENCE'?'effects-score':kind==='ATTACK'?'effects-duo':'effects-tail';
  const estimates=new Map<string,ReturnType<typeof createEstimator>>();
  // Score a replacement in the context of the other four cards. An independent
  // ranking per slot keeps different DUO partners and support roles in play.
  function* replacements(team:Candidate,index:number,style:number){
    const key=JSON.stringify([team.challengeIds,style]);
    let estimate=estimates.get(key);
    if(!estimate){
      estimate=createEstimator(input,{anchor:'',totsu:0,cost:0,style,challenges:team.challengeIds},catalog);
      if(estimates.size>=4)estimates.delete(estimates.keys().next().value!);
      estimates.set(key,estimate);
    }
    const cards=team.cards.slice(),slot=cards[index];
    const used=new Set(cards.map(identity));
    const ranked:{card:SearchCard;value:number}[]=[];
    for(const card of slot.support?borrowed:owned){
      if(stop())return;
      if(used.has(identity(card)))continue;
      cards[index]=card;
      ranked.push({card,value:estimate(cards)});
    }
    ranked.sort((a,b)=>b.value-a.value);
    for(const {card} of ranked){
      if(used.has(identity(card)))continue;
      used.add(identity(card));
      cards[index]=card;
      yield withPolicy({...team,cards:cards.slice()},'learned-hand-v3');
    }
  }
  function add(teams:Iterable<Candidate>,limit:number,offer:Offer){
    for(const c of teams){
      if(stop())return;
      if(offer(withPolicy(c,'learned-hand-v3')) && --limit<=0)return;
    }
  }
  return function propose(round:number,leaders:SearchResult[],parents:SearchResult[],offer:Offer){
    const first=leaders[0];
    if(!first || stop())return;
    const scored=leaders.filter(r=>r.validationBest?.score);
    const hits=new Set(scored.map(signature)).size;
    const pool=hits?scored:parents;
    const lead=pool[0]??first;
    const parent=pool.length>1 && round%3===0?pool[1+Math.floor(round/3)%Math.min(3,pool.length-1)]:lead;
    const team=parent.candidate;
    add(styles(team.challengeIds,round),2,offer);
    if(round<2)return;
    // Keep a large independent actor stream when few different teams score.
    // Absolute round caps avoid concentrating a whole budget on one loadout.
    const scarce=hits<2;
    const stalled=!hits && round>=4 && kind==='ATTACK';
    if(stalled){
      for(const r of parents.slice(0,3))add(pairedSpells(r.candidate),2,offer);
    }
    add(changeEquipment(team,catalog),scarce?2:4,offer);
    add(swapCard(team,[...leaders,...parents]),scarce?2:4,offer);
    if(stop())return;
    const index=round%5;
    add(replacements(team,index,0),scarce?5:6,offer);
    if(!scarce || round%2===0){
      add(replacements(team,(index+2)%5,kind==='DEFENCE'?1:2),5,offer);
    }
    // A conventional policy is a challenger on the very same legal five.
    // It must earn its own validation evidence before it can be displayed.
    if(!stalled && round%3===2 && !stop()){
      offer(withPolicy(lead.candidate,lead.candidate.policy==='learned-hand-v3'?alternate:'learned-hand-v3'));
    }
  };
}
