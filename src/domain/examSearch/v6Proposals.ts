import bundled from '@/assets/examModels/formation-v3.json';
import {buildTasksAsync,generateCandidatesAsync,type Catalog,type GenerationTask} from './candidateGenerator';
import {formationV3Features,formationV3Policy,formationV3Key,type FormationV3Step} from './formationV3';
import {formationRandom,formationSpace} from './learnedFormation';
import {v5Proposals} from './v5Proposals';
import {challengeVariants,cardVariants,withPolicy} from './variants';
import {expectedBestScore} from './statistics';
import type {Candidate,SearchInput,SearchResult,PolicyKind,SearchCard} from './types';
import type {SessionCheckpoint} from './scheduler';

type Offer=(c:Candidate)=>boolean;
const clamp=(x:number,limit:number)=>Math.max(-limit,Math.min(limit,x));
const learned:PolicyKind='learned-hand-v3';
const spells=(c:Candidate)=>c.cards.map(x=>x.selectedMagic.join()).join('/');

// Keep a representative of each character while the second slot is open.
// Otherwise both sides of a mutually beneficial pair can be pruned too soon.
export function pairedChanges(input:SearchInput,catalog:Catalog,stop:()=>boolean){
  const pools=[input.roster,input.supports].map((roster,i)=>
    roster.flatMap(c=>cardVariants(c,catalog[c.name].rare,!!i)));
  const pairs=[[0,4],[1,2],[1,4],[0,3],[2,4],[0,1],[3,4],[2,3],[0,2],[1,3]];
  let previous='',space:ReturnType<typeof formationSpace>;
  return (parent:Candidate,round:number,offer:Offer,hand:PolicyKind)=>{
    const key=JSON.stringify(parent.challengeIds);
    if(key!==previous){space=formationSpace(input,catalog,parent.challengeIds);previous=key;}
    const [i,j]=pairs[(round-2)%pairs.length];
    const fixed=parent.cards.filter((_,k)=>i!==k&&j!==k);
    const style=Math.floor((round-2)/pairs.length)%3;
    const value=(cards:SearchCard[])=>{
      const [damage,peak,duo,hp,heal,guard,atk,,buff,kill,,curse,,,,edge,crit]=space.describe(cards);
      switch(input.preset.kind){
        case 'BASIC':return damage*2+peak*(style===1?8:4)+duo*(style===2?10:6)+edge*4+atk+crit;
        case 'DEFENCE':return hp*12+heal*(style===1?7:4)+guard*2+edge*4+curse+damage*(style===2?6:2)+Math.min(0,kill)*5;
        default:return damage*5+peak*2+duo*(style===1?7:3)+buff*(style===2?6:3)+edge*3+crit+atk;
      }
    };
    const options=(support:boolean)=>{
      const byCharacter=new Map<string,{card:SearchCard;score:number}>();
      for(const card of pools[Number(support)]){
        if(stop())break;
        if(!support&&fixed.some(c=>!c.support&&c.name===card.name))continue;
        const name=catalog[card.name].chara,score=value([...fixed,card]);
        if(score>(byCharacter.get(name)?.score??-Infinity))byCharacter.set(name,{card,score});
      }
      return [...byCharacter.values()].map(r=>r.card);
    };
    const left=options(parent.cards[i].support);
    const right=parent.cards[i].support===parent.cards[j].support?left:options(parent.cards[j].support);
    const ranked:{cards:SearchCard[];score:number}[]=[];
    for(const a of left)for(const b of right){
      if(stop())return;
      if(!a.support&&!b.support&&a.name>=b.name)continue;
      const cards=parent.cards.slice();
      cards[i]=a;cards[j]=b;
      ranked.push({cards,score:value(cards)});
    }
    let n=0;
    for(const {cards} of ranked.sort((a,b)=>b.score-a.score).slice(0,24)){
      if(offer(withPolicy({...parent,cards},n%2?learned:hand))&&++n===5)break;
    }
  };
}

// A defensive core can survive easily yet run out of actions before the KO.
// Keep four cards, try every legal fifth card and spell pair in each role.
// Rank extra damage only up to a one-spell cushion (9/10 of the output),
// then favor effective health and a strong individual finishing spell.
export function finishDefence(input:SearchInput,catalog:Catalog,stop:()=>boolean){
  const pools=[input.roster,input.supports].map((roster,i)=>
    roster.flatMap(c=>cardVariants(c,catalog[c.name].rare,!!i)));
  let key='',space:ReturnType<typeof formationSpace>;
  return (parent:Candidate,offer:Offer)=>{
    const ids=JSON.stringify(parent.challengeIds);
    if(ids!==key){space=formationSpace(input,catalog,parent.challengeIds);key=ids;}
    const features=space.describe(parent.cards);
    if(features[9]>=0||features[10]<=0)return;
    for(let slot=0;slot<parent.cards.length;slot++){
      const cards=parent.cards.slice();
      const alternatives:{card:SearchCard;score:number}[]=[];
      for(const card of pools[Number(cards[slot].support)]){
        if(stop())return;
        if(!card.support&&cards.some((x,j)=>j!==slot&&!x.support&&x.name===card.name))continue;
        cards[slot]=card;
        const [,peak,,hp,heal,,,,,margin,survival]=space.describe(cards);
        if(survival<0||margin<=features[9])continue;
        const score=4*hp+heal+.8*peak+12*Math.min(0,margin-1/9);
        alternatives.push({card,score});
      }
      for(const {card} of alternatives.sort((a,b)=>b.score-a.score).slice(0,10)){
        cards[slot]=card;
        const team={...parent,cards:cards.slice()};
        const accepted=offer(withPolicy(team,'effects-score'));
        if(offer(withPolicy(team,'effects-reserve'))||accepted)break;
      }
    }
  };
}

/** Attribute one reward to the five decisions that created a team. Use only
 * the first screen, so a team shortlisted for more draws gets no extra credit.
 * Each action's score-function gradient already subtracts the expected feature
 * vector under the legal softmax for its particular prefix. */
export function updateFormation(offset:number[],examples:{trace:FormationV3Step[];reward:number}[]){
  if(examples.length<3)return false;
  const mean=examples.reduce((s,e)=>s+e.reward,0)/examples.length;
  const sd=Math.sqrt(examples.reduce((s,e)=>s+(e.reward-mean)**2,0)/examples.length);
  if(!(sd>0))return false;
  const gradient=offset.map(()=>0);
  for(const {trace,reward} of examples){
    const advantage=clamp((reward-mean)/sd,2);
    for(const step of trace)for(let i=0;i<gradient.length;i++)
      gradient[i]+=step.gradient[i]*advantage/(trace.length*examples.length);
  }
  // A small trust region around the offline actor protects unseen rosters.
  const norm=Math.max(.2,Math.hypot(...gradient));
  for(let i=0;i<offset.length;i++)offset[i]=clamp(.97*offset[i]+.85*gradient[i]/norm,1.8);
  return true;
}

export function v6Proposals(input:SearchInput,catalog:Catalog,state:SessionCheckpoint,stop:()=>boolean){
  const base=(bundled.models as Record<string,number[]>)[formationV3Key(input)];
  const memory=state.adaptiveActor??={offset:base.map(()=>0),updates:0,tasks:0,round:-1};
  const kind=input.preset.kind;
  const bs=kind==='BASIC',df=kind==='DEFENCE';
  const alternate:PolicyKind=bs?'effects-tail':df?'effects-score':'effects-duo';
  const equipment=v5Proposals(input,catalog,state.nonce+':adjust:'+state.round,stop);
  const choices=challengeVariants(input);
  const traceByCandidate=new Map<string,FormationV3Step[]>();
  const rng=formationRandom(state.nonce+':on-policy:'+state.round);
  let policy:ReturnType<typeof formationV3Policy>|undefined,last='';
  const lanes=df?[
    ['hp','healing','hpBuddy','incomingHp','regenBuddy','incomingRegen','futureHp','guard'],
    ['damage','advantage','damageDeficit','atkBuddy','incomingAtk','healing'],
    ['healing','cleanse','curse','guard','regenBuddy','incomingRegen','futureRegen']
  ]:[
    ['duo','incomingDUO','futureDUO','m2'],
    ['damage','peak','critical','openingPeak','atkBuddy','incomingAtk','futureAtk','boost'],
    ['duo','incomingDUO','futureDUO','boost','atkBuddy','incomingAtk','advantage']
  ];
  const styles=lanes.map((lane,k)=>base.map((w,i)=>{
    const name=formationV3Features[i];
    if(name==='m2'&&k===0)return df?-3:3;
    if(!df&&name==='unpairedDUO'&&k===0)return -3;
    return lane.includes(name)?w*(k===0&&!df?4:1.6):w;
  }));
  // The rule-based path gets the same ownership and challenge restrictions.
  // It cannot spend items, use read-back teams or see any future draw.
  const excluded=new Set(input.excludedSupportNames);
  const ruleInput={...input,budget:0,additionalLevelCap:0,seedTeams:[],
    supports:input.supports.filter(c=>!excluded.has(c.name))};
  const pair=pairedChanges(ruleInput,catalog,stop);
  const finish=df?finishDefence(ruleInput,catalog,stop):undefined;
  let tasks:GenerationTask[]|undefined;
  async function anchors(offer:Offer,count:number){
    if(!tasks){
      tasks=await buildTasksAsync(ruleInput,catalog,stop);
      // Cover more than one way of starting a team before repeating an
      // anchor style. Always keep the first ordinary task in first place.
      if(tasks){
        const groups=[tasks[0],tasks.find(t=>t.duoChain),tasks.find(t=>t.requiredCharacters?.length),
          tasks.find(t=>t.supportAnchor)].filter((t):t is GenerationTask=>!!t);
        tasks=[...new Set([...groups,...tasks])];
      }
    }
    if(!tasks || stop())return;
    while(count-->0 && memory.tasks<tasks.length && !stop()){
      const task=tasks[memory.tasks];
      const candidates=await generateCandidatesAsync(ruleInput,task,catalog,stop);
      if(!candidates)return;
      memory.tasks++;
      const physical=new Set<string>();
      for(const c of candidates){
        const id=JSON.stringify(c.cards.map(x=>[x.support,x.name]).sort());
        if(c.cost || physical.has(id))continue;
        physical.add(id);
        offer(withPolicy(c,bs?learned:alternate));
        if(physical.size>=4)break;
      }
    }
  }
  function improvise(team:Candidate,offer:Offer){
    // Simultaneous changes can restore a DUO or recover an M1 utility spell
    // even if neither single change would have survived the first screen.
    for(const preferred of (df?['1,3','1,2']:['2,3','1,2'])){
      const cards=team.cards.map(c=>{
        const raw=catalog[c.name];
        if(!df && !team.cards.some(x=>x!==c&&catalog[x.name].chara===raw.duo))return c;
        return cardVariants(c,raw.rare,c.support).find(v=>v.selectedMagic.join()===preferred)??c;
      });
      if(spells({...team,cards})!==spells(team))offer(withPolicy({...team,cards},bs?learned:alternate));
    }
  }
  return {
    async propose(offer:Offer){
      const {round,finalists,pool}=state;
      traceByCandidate.clear();
      const leader=finalists[0]?.candidate;
      if(!round||!leader)return;
      const max=round===1?3:34;
      let accepted=0;
      const add=(c:Candidate)=>{if(accepted>=max||!offer(c))return false;accepted++;return true;};
      const ids=round%5===4?choices[Math.floor(round/5)%choices.length]:leader.challengeIds;
      const key=JSON.stringify(ids);
      if(!policy||key!==last){
        last=key;
        policy=formationV3Policy(input,catalog,ids,stop);
      }
      const weights=base.map((v,i)=>v+memory.offset[i]);
      for(let i=0;i<(round===1?3:6)&&!stop();i++){
        const c=policy.sample(styles[(i+round-1)%3],rng,round===1?0:.55+.27*(i%3),(round+i)%2===0);
        if(c)add(withPolicy(c,learned));
      }
      if(round===1||stop())return;
      for(let i=0;i<10&&!stop();i++){
        const trace:FormationV3Step[]=[];
        const c=policy.sample(weights,rng,.91,i%2===0,trace);
        if(!c)continue;
        const team=withPolicy(c,learned);
        if(add(team))traceByCandidate.set(team.id,trace);
      }
      if(stop())return;
      const parent=finalists[(round%2===0?0:Math.floor(round/2)%Math.min(4,finalists.length))].candidate;
      const policies:PolicyKind[]=bs?['effects-finish-5','effects-finish-4','effects-score','effects-finish-3','effects-tail']:df?['effects-score','effects-reserve']:['effects-duo'];
      const hand=policies[(round-2)%policies.length];
      if(finish&&round<=5)finish(leader,add);
      add(withPolicy(leader,hand));
      if(leader!==parent)add(withPolicy(parent,alternate));
      pair(parent,round,add,bs?learned:alternate);
      improvise(parent,add);
      if(round>=2&&(round<25||round%3===0))await anchors(add,round<6?2:1);
      if(stop())return;
      let index=0;
      equipment(round,finalists,pool,c=>{
        // Send a share of promising swaps directly to the slower expert:
        // screening them all with the fast policy can hide whole strategies.
        const selected=!bs && index++%3===0?alternate:c.policy;
        return add(withPolicy(c,selected));
      });
    },
    learn(rows:SearchResult[],n:number){
      if(memory.round===state.round)return;
      memory.round=state.round;
      const examples=[];
      for(const row of rows){
        const trace=traceByCandidate.get(row.candidate.id);
        if(!trace?.length)continue;
        const d=row.development;
        if(d.scores.length!==n)continue;
        const value=expectedBestScore(d,Math.min(input.attempts,n));
        examples.push({trace,reward:value>0?value:.2*(d.fitnessSum??0)/n});
      }
      if(updateFormation(memory.offset,examples))memory.updates++;
      traceByCandidate.clear();
    }
  };
}
