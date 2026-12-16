import type {Candidate} from './types';
import {withPlan,withPolicy} from './variants';

// Make identical loadouts from different generators share a single identity.
// Plans refer to slot numbers, so reorder both sides of every pair too.
export function canonicalFormation(c:Candidate):Candidate {
  const order=c.cards.map((_,i)=>i).sort((a,b)=>Number(c.cards[a].support)-Number(c.cards[b].support)
    || c.cards[a].name.localeCompare(c.cards[b].name));
  const challengeIds=c.challengeIds.slice().sort();
  if(order.every((v,i)=>v===i)&&challengeIds.every((id,i)=>id===c.challengeIds[i]))return c;
  const sorted=withPolicy({...c,challengeIds,cards:order.map(i=>c.cards[i])},c.policy);
  if(!c.preferredPlan)return sorted;
  const move=(id:string)=>id.replace(/^(\d+)-/,(_,index)=>order.indexOf(Number(index))+'-');
  return withPlan(sorted,c.preferredPlan.map(([a,b])=>[move(a),move(b)]),c.preferredPlanMode??'turn');
}
