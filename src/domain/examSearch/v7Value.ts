import fitted from '@/assets/examModels/value-v7.json';
import {formationEvaluator} from './formationRanking';
import {parseMagicBuffsFromEtc} from '@/utils/buffParser';
import type {Catalog} from './candidateGenerator';
import type {Candidate, SearchInput} from './types';

type Head={rate:number[]; top:number[]; error:number};
type Heads=Record<string,Head>;
export type V7Prediction={score:number; probability:number; uncertainty:number};

const cache=new WeakMap<Catalog,WeakMap<SearchInput['preset'],Map<string,ReturnType<typeof evaluator>>>>();
function evaluator(input:SearchInput,catalog:Catalog,ids:string[]){
  const p=input.preset;
  // The scoring function only consumes selected cards. Never index the entire
  // collection when comparing two loadouts of the same team.
  const metric=formationEvaluator({...input,roster:[],supports:[]},catalog,ids);
  const enabled=(p.specialChallenges??[]).filter(c=>ids.includes(c.id));
  const bonus=enabled.reduce((z,c)=>z+c.score,0);
  const effects=enabled.flatMap(c=>c.effects);
  const hp=effects.reduce((v,c)=>c.kind==='enemyMaxHp'&&c.value?c.value:v,p.enemyHp);
  const drain=effects.reduce((v,c)=>v+(['enemyDamageReduction','playerDamageDown','playerAttackDown'].includes(c.kind)
    ?(c.value??0)*Math.min(c.duration??1,5)/500:0),0);
  const actions=p.enemies.flatMap(e=>e.actions);
  const pressure=actions.reduce((a,b)=>a+b.estimatedDamage,0)/Math.max(1,actions.length);
  const difficulty=p.difficulty??1.5;
  const effectsByCard=new Map<string,ReturnType<typeof parseMagicBuffsFromEtc>>();
  return (c:Candidate)=>{
    const x=metric.describe(c.cards);
    const [damage,peak,duos,health,recovery,guard,,,boost,,,,,,,edge,crit,,,offence,survival]=x;
    const power=offence*(1+Math.min(.45,.17*boost+.12*crit))/(1+drain);
    const reserve=survival*(1+.34*edge+.22*guard);
    let m3=0,combos=0,evade=0,debuff=0,healBlock=0,level=0,limit=0;
    for(const card of c.cards){
      const a=catalog[card.name];
      let buffs=effectsByCard.get(card.name);
      if(!buffs){buffs=parseMagicBuffsFromEtc(a,{allowM3:true});effectsByCard.set(card.name,buffs);}
      level+=card.level;
      limit+=card.totsu;
      for(const m of card.selectedMagic){
        const stem='magic'+m;
        if(m===3)m3++;
        if(String(a[stem+'pow']).includes('連'))combos++;
        for(const b of buffs)if(b.magicOption==='M'+m){
          if(b.buffOption==='回避')evade++;
          if(/DOWN|暗闇|呪い|凍結/.test(b.buffOption))debuff++;
          if(b.buffOption==='呪い')healBlock++;
        }
      }
    }
    const margin=Math.min(reserve,power);
    const baseline=p.kind==='BASIC'?hp*.126*difficulty: p.kind==='ATTACK'?
      (11040+hp*.080448)*difficulty:hp*.05*difficulty;
    // All features are physical properties. Card names, exam labels, level
    // of the search, candidate source and development scores are excluded.
    const features=[1,...x,p.specialChallenges?.length?1:0,hp/100000,pressure/10000,drain,
      power,reserve,Math.min(power,1),Math.min(reserve,1),Math.min(margin,1),margin,
      Math.max(0,1-power),Math.max(0,1-reserve),Math.max(0,power-1.45),
      health+.25*recovery+.12*guard+.15*edge,peak*crit,peak*boost,damage*boost,
      crit*damage,edge*health,duos*edge,m3/5,combos/10,evade/3,debuff/5,Math.min(1,healBlock),
      level/500,limit/20,
      ...['learned-hand-v3','effects-finish-3','effects-finish-4','effects-finish-5','effects-score',
        'effects-duo','effects-reserve','effects-public','effects-tail'].map(name=>Number(name===c.policy))];
    return {features,base:baseline+bonus,difficulty,fixed:metric.value(x)};
  };
}

export function v7ValueInput(input:SearchInput,catalog:Catalog,candidate:Candidate){
  let presets=cache.get(catalog);
  if(!presets){presets=new WeakMap();cache.set(catalog,presets);}
  let variants=presets.get(input.preset);
  if(!variants){variants=new Map();presets.set(input.preset,variants);}
  const key=JSON.stringify(candidate.challengeIds);
  let evaluate=variants.get(key);
  if(!evaluate){evaluate=evaluator(input,catalog,candidate.challengeIds);variants.set(key,evaluate);}
  return evaluate(candidate);
}

const dot=(x:number[],w:number[])=>{
  let value=0;
  for(let i=0;i<x.length;i++)value+=x[i]*w[i];
  return value;
};

export function v7Estimate(head:Head,x:ReturnType<typeof v7ValueInput>,attempts:number):V7Prediction {
  const probability=1/(1+Math.exp(-Math.max(-18,Math.min(18,dot(x.features,head.rate)))));
  const chance=-Math.expm1(Math.max(1,attempts)*Math.log1p(-probability));
  const upper=Math.max(0,x.base+dot(x.features,head.top)*x.difficulty*10000);
  const score=chance*upper;
  // Heuristic scale for exploration: out-of-fold upper-tail error combined
  // with the uncertainty of never producing a positive score.
  const uncertainty=Math.hypot(head.error,Math.sqrt(chance*(1-chance))*upper);
  return {score,probability,uncertainty};
}

/** Learned proposal prior. Probability is per battle. The upper-tail score
 * includes a reliability adjustment for brief ATK/DF screening and must not
 * replace independent simulator validation or be shown as an actual score. */
export function v7Value(input:SearchInput,catalog:Catalog,candidate:Candidate):V7Prediction {
  const x=v7ValueInput(input,catalog,candidate);
  const head=(fitted.heads as Heads)[input.preset.kind];
  if(!head||head.rate.length!==x.features.length||head.top.length!==x.features.length)
    throw new Error('Incompatible V7 value model');
  return v7Estimate(head,x,input.attempts);
}
