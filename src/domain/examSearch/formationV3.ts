import bundled from '@/assets/examModels/formation-v3.json';
import { createCompletionCheck } from '@/domain/examSearch/completion';
import { formationRandom, formationSpace } from '@/domain/examSearch/learnedFormation';
import { candidateSatisfiesConstraints, cardVariants, challengeVariants, examUsesSupport, withPolicy } from '@/domain/examSearch/variants';
import { getBuddyStatusForCharacter, getBuddyStatusSummary, type BuddyAttribute } from '@/utils/buddyEffects';
import type { Candidate, PolicyKind, SearchCard, SearchInput } from '@/domain/examSearch/types';
import type { Catalog } from '@/domain/examSearch/candidateGenerator';

const policies: Record<SearchInput['preset']['kind'], PolicyKind> = {
  BASIC:'effects-tail', ATTACK:'effects-duo', DEFENCE:'effects-score',
};

export const formationV3Features = [
  'damage','peak','hp','healing','guard','boost','critical','advantage','cleanse','dispel',
  'curse','freeze','blind','burn','level','breaks','magicLevel','m3','m2',
  'duo','atkBuddy','hpBuddy','regenBuddy','protectionBuddy','incomingDUO','incomingAtk','incomingHp',
  'incomingRegen','incomingProtection','futureDUO','futureAtk','futureHp','futureRegen','futureProtection',
  'damageDeficit','hpDeficit','openingPeak','unpairedDUO','remainingStrength',
];
export function formationV3Key(input: SearchInput) {
  return (examUsesSupport(input.preset)?'unified/':'normal/') + input.preset.kind;
}

// A physics-based warm start avoids training entirely on defeats in difficult exams.
// Every coefficient, including the warm start, receives the policy gradient.
export function formationV3Initial(kind: SearchInput['preset']['kind']) {
  const basic = kind==='BASIC', defence=kind==='DEFENCE';
  const d = defence?1.8:basic?5:9, h = defence?9:basic?1:3.5;
  const link = [basic?4:defence?.3:1.6, d*.54,h*.64,h*.64,1.2];
  return [d,basic?6:.6,h,defence?3.7:.9,defence?2:1,1.8,1.2,2,.6,.4,
    1,1.7,1,.7,.3,.15,.2,.15,.1,...link,...link,...link.map(n=>n*.55),
    basic?1.5:2,defence?1.5:1,basic?1:.3,-.1,.4];
}

type Action = {
  card: SearchCard; who: string; x: number[]; strength: number;
  links: Map<string,number[]>;
};

export type FormationV3Step = { card: SearchCard; logProbability: number; gradient: number[] };

/** One action selects a physical card and one legal pair of magic slots.
 * The state consists of the visible exam, selected prefix, remaining owned
 * cards and unused support slot. No completed team list or card ID weights. */
export function formationV3Policy(input: SearchInput, catalog: Catalog, ids: string[], stop: ()=>boolean) {
  const {preset} = input, unified=examUsesSupport(preset);
  const excluded=new Set(input.excludedSupportNames);
  const guests=unified?input.supports.filter(c=>!excluded.has(c.name)):[];
  const canFinish=createCompletionCheck(input,catalog,input.roster,guests);
  const space=formationSpace(input,catalog,ids);
  const effects=(preset.specialChallenges??[]).filter(c=>ids.includes(c.id)).flatMap(c=>c.effects);
  const enemies=preset.enemies.flatMap(e=>e.actions);
  const threats=['curse','freeze','blind','burn'].map((name,i)=>enemies.some(a=>a.effectKind===name)
    ||effects.some(e=>e.kind===['playerCurse','playerFreeze','playerBlind','playerBurn'][i]));
  const enemyHp=effects.reduce((v,e)=>e.kind==='enemyMaxHp' && e.value?e.value:v,preset.enemyHp)
    +effects.reduce((v,e)=>v+(e.kind==='enemyContinueHeal'?(e.value??0)*(e.duration??1):0),0);
  const incoming=9*enemies.reduce((n,a)=>n+a.estimatedDamage,0)/Math.max(1,enemies.length)
    *effects.reduce((n,e)=>n+(['enemyAttackUp','playerDamageTakenUp'].includes(e.kind)?(e.value??0)*Math.min(5,e.duration??1)/500:0),1);
  const size=formationV3Features.length;
  function actions(roster:SearchInput['roster'], support:boolean) {
    const out: Action[]=[];
    for (const raw of roster) {
      if(stop()) break;
      const c=catalog[raw.name];
      for(const card of cardVariants(raw,c.rare,support)){
        const s=space.describe([card]), slots=card.selectedMagic, m2=slots.includes(2);
        const x=[5*s[0],2*s[1],5*s[3],2*s[4],3*s[5],3*s[8],3*s[16],5*s[15],s[17],s[18],
          ...s.slice(11,15),card.level/100,card.totsu/4,slots.reduce((t,k)=>t+card.magicLevels[k-1],0)/20,
          Number(slots.includes(3)),Number(m2)];
        while (x.length<size) x.push(0);
        const links=new Map<string,number[]>();
        if(m2 && c.rare==='SSR' && card.magicLevels[1]>=5 && c.duo) links.set(c.duo,[1,0,0,0,0]);
        for(let k=1;k<=3;k++) {
          const partner=c['buddy'+k+'c'];
          if(!partner) continue;
          const status=getBuddyStatusForCharacter(c,k,{totsu:card.totsu,isActive:true});
          const b=getBuddyStatusSummary(status,card.buddyLevels[k-1]);
          const link=links.get(partner)??[0,0,0,0,0];
          const edge=slots.reduce((n,m)=>n+(b.attributeDamageRates[c['magic'+m+'atr'] as BuddyAttribute]??0),0)/2;
          link[1]+=x[0]*(b.atkRate+b.damageRate+edge+b.criticalMultiplier-1);
          link[2]+=x[2]*b.hpRate;
          link[3]+=x[2]*b.continueHealRate*3;
          link[4]+=Number(['呪い','凍結','暗闇','やけど'].some((text,i)=>threats[i]&&status.includes(text+'無効')));
          links.set(partner,link);
        }
        const strength=preset.kind==='DEFENCE'?x[2]+.32*x[3]+.15*x[4]:x[0]+.24*x[1]+.12*x[2];
        out.push({card,who:c.chara,x,strength,links});
      }
    }
    return out;
  }
  const owned=actions(input.roster,false), borrowed=actions(guests,true);
  const rows=new Float64Array(size*Math.max(owned.length,borrowed.length));
  const logits=new Float64Array(Math.max(owned.length,borrowed.length));
  const legal:Action[]=[];
  function sample(weights:readonly number[],rng:()=>number,temperature:number,supportFirst:boolean,
    trace?:FormationV3Step[]) {
    const prefix:Action[]=[], used=new Set<string>(), chars=new Set<string>();
    let hp=0, damage=0;
    for(let step=0;step<5;step++) {
      if(stop()) return;
      const support=unified && step===(supportFirst?0:4);
      const pool=support?borrowed:owned;
      const ownLeft=5-step-1-Number(unified&&!supportFirst&&step<4);
      const guestLeft=unified&&!supportFirst&&step<4;
      const needDamage=Math.max(0,Math.min(2,(enemyHp-damage*20000)/((5-step)*26000)));
      const needHp=Math.max(0,Math.min(2,(incoming-hp*16000)/((5-step)*16000)));
      // Resolve reachable links against actual remaining cards. This summary
      // changes as cards leave the hand and when the support slot is spent.
      const available=new Map<string,number>();
      let best=0;
      function remaining(group:Action[]) {
        for(const a of group) if(a.card.support||!used.has(a.card.name)) {
          if(a.strength>(available.get(a.who)??0)) available.set(a.who,a.strength);
          if(a.strength>best) best=a.strength;
        }
      }
      if(ownLeft>0)remaining(owned);
      if(guestLeft)remaining(borrowed);
      const incomingLinks=new Map<string,number[]>();
      for(const a of prefix) for(const [who,link] of a.links){
        if(chars.has(who)) continue;
        const v=incomingLinks.get(who)??[0,0,0,0,0];
        for(let j=0;j<5;j++)v[j]+=link[j];
        incomingLinks.set(who,v);
      }
      legal.length=0;
      let max=-Infinity;
      for(const a of pool) {
        if(!support && used.has(a.card.name)) continue;
        if(canFinish&&!canFinish([...prefix.map(p=>p.card),a.card])) continue;
        const i=legal.length, start=i*size;
        legal.push(a);
        rows.set(a.x,start);
        for(const [who,link] of a.links) {
          const now=chars.has(who), future=now?0:(available.get(who)??0)/Math.max(.1,best);
          const scale=now?1:future*Math.min(1,(4-step)*.5);
          if(!scale)continue;
          const offset=start+(now?19:29);
          for(let j=0;j<5;j++)rows[offset+j]+=scale*link[j];
        }
        const linked=incomingLinks.get(a.who);
        if(linked) rows.set(linked,start+24);
        rows[start+34]=needDamage*a.x[0];
        rows[start+35]=needHp*(a.x[2]+.3*a.x[3]+.2*a.x[4]);
        rows[start+36]=(4-step)*a.x[1]/4;
        rows[start+37]=Number(a.card.selectedMagic.includes(2) && rows[start+19]===0 && rows[start+29]===0);
        rows[start+38]=Math.min(2,a.strength/Math.max(.1,best));
        let logit=0;
        for(let j=0;j<size;j++)logit+=weights[j]*rows[start+j];
        logits[i]=logit;
        if(logit>max) max=logit;
      }
      if(!legal.length) return;
      let sum=0, picked=0;
      if(temperature>0){
        for(let i=0;i<legal.length;i++)sum+=(logits[i]=Math.exp((logits[i]-max)/temperature));
        let r=rng()*sum;
        while(picked+1<legal.length && (r-=logits[picked])>0)picked++;
      } else while(picked+1<legal.length && logits[picked]<max)picked++;
      const chosen=legal[picked];
      if(trace && temperature>0){
        const gradient=new Array(size).fill(0);
        for(let i=0;i<legal.length;i++){
          const coefficient=(Number(i===picked)-logits[i]/sum)/temperature;
          for(let j=0;j<size;j++)gradient[j]+=coefficient*rows[i*size+j];
        }
        trace.push({card:chosen.card,logProbability:Math.log(logits[picked]/sum),gradient});
      }
      if(!support)used.add(chosen.card.name);
      chars.add(chosen.who);
      prefix.push(chosen);
      hp+=chosen.x[2]+.3*chosen.x[3]+rows[picked*size+21]+rows[picked*size+26];
      damage+=chosen.x[0]+rows[picked*size+20]+rows[picked*size+25];
    }
    const cards=prefix.map(a=>a.card).sort((a,b)=>Number(a.support)-Number(b.support));
    if(!candidateSatisfiesConstraints(input,{cards},catalog)) return;
    return withPolicy({cards,cost:0,estimate:0,challengeIds:ids,id:'',policy:policies[preset.kind]},policies[preset.kind]);
  }
  return {sample};
}

export function* generateFormationsV3(input:SearchInput,catalog:Catalog,seed:string,stop:()=>boolean):Generator<Candidate> {
  if(stop()) return;
  const models:Record<string,number[]>=bundled.models;
  const key=formationV3Key(input);
  const weights=models[key];
  if (bundled.schema!==3 || bundled.features.join()!==formationV3Features.join() ||
      weights?.length!==formationV3Features.length || !weights.every(Number.isFinite))
    throw new Error('Missing or incompatible V3 formation model: '+key);
  const rng=formationRandom(seed),seen=new Set<string>();
  const ids=challengeVariants(input);
  const streams=new Map<number,ReturnType<typeof formationV3Policy>>();
  for(let n=0,duplicates=0;duplicates<80&&!stop();n++){
    const variant=n%4===3&&ids.length>1?1+Math.floor(n/4)%(ids.length-1):0;
    let policy=streams.get(variant);
    if(!policy){policy=formationV3Policy(input,catalog,ids[variant],stop);streams.set(variant,policy);}
    const temperature=(n===0||n===1&&examUsesSupport(input.preset))?0:
      [.44,.70,1.04,.58,.83,1.24][n%6]+Math.min(1.4,.10*duplicates);
    const team=policy.sample(weights,rng,temperature,n%2===0);
    if(!team)return;
    const identity=JSON.stringify(team.cards.map(c=>[c.support,c.name]).sort());
    if(seen.has(identity)){duplicates++;continue;}
    seen.add(identity);duplicates=0;
    yield team;
  }
}
