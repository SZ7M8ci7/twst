import weights from '@/assets/examModels/formation-v3.json';
import { formationV3Features, formationV3Key, formationV3Policy } from './formationV3';
import { formationRandom } from './learnedFormation';
import { cardVariants, withPolicy } from './variants';
import type { Candidate, SearchInput, SearchResult } from './types';
import type { Catalog } from './candidateGenerator';

// Inference-time variants of the same actor. The default generator still gets
// most slots, including the first proposal. No event or card IDs in the weights.
const groups = {
  links: ['hpBuddy','incomingHp','duo','incomingDUO','incomingRegen','regenBuddy','atkBuddy','incomingAtk','futureHp','futureDUO','futureRegen'],
  hit: ['damage','advantage','damageDeficit','incomingAtk','atkBuddy','boost'],
  heal: ['healing','regenBuddy','incomingRegen','futureRegen','cleanse','curse','guard'],
};

export function focusedProposals(input:SearchInput,catalog:Catalog,seed:string,stop:()=>boolean) {
  const base=(weights.models as Record<string,number[]>)[formationV3Key(input)];
  const scale=(style:keyof typeof groups)=>base.map((n,i)=>groups[style].includes(formationV3Features[i])?n*1.8:n);
  const styles={links:scale('links'),hit:scale('hit'),heal:scale('heal')};
  const rng=formationRandom(seed);
  let previous='',actor: ReturnType<typeof formationV3Policy>|undefined;
  return function* (ids:string[],round:number) {
    const key=JSON.stringify(ids);
    if(!actor||previous!==key){
      actor=formationV3Policy(input,catalog,ids,stop);
      previous=key;
    }
    const other=input.preset.kind==='DEFENCE'&&round%2===0?'heal':'hit';
    for(const style of ['links',other] as const){
      if(stop())return;
      const c=actor.sample(styles[style],rng,round<=1?0:.64,round%2===1);
      if(c)yield c;
    }
  };
}

export function* changeEquipment(team:Candidate,catalog:Catalog):Generator<Candidate> {
  for(const [index,card] of team.cards.entries()){
    for(const variant of cardVariants(card,catalog[card.name].rare,card.support)){
      if(variant.selectedMagic.join()===card.selectedMagic.join())continue;
      const cards=team.cards.slice();
      cards[index]={...card,selectedMagic:variant.selectedMagic};
      yield withPolicy({...team,cards},team.policy);
    }
  }
}

// Donors already passed the same ownership checks. Preserve the distinction
// between a borrowed copy and an owned copy, even for a duplicate character.
export function* swapCard(team:Candidate,leaders:SearchResult[]):Generator<Candidate> {
  const used=new Set(team.cards.map(c=>JSON.stringify([c.name,c.support])));
  for(const parent of leaders){
    if(parent.candidate.challengeIds.join()!==team.challengeIds.join())continue;
    for(const donor of parent.candidate.cards){
      const key=JSON.stringify([donor.name,donor.support]);
      if(used.has(key))continue;
      used.add(key);
      for(const [index,old] of team.cards.entries()){
        if(old.support!==donor.support)continue;
        const cards=team.cards.slice();
        cards[index]=donor;
        yield withPolicy({...team,cards},team.policy);
      }
    }
  }
}

export const isSparse=(scores:number[])=>scores.length>0 &&
  scores.reduce((s,v)=>s+Number(v>0),0)<=scores.length*.05;
