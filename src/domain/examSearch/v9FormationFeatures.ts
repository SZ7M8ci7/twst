import {resolve9, type Active9, type Card9, type Field9} from './v9Board';

// The online actor scores a whole 5-slot action. Slot order, name, account ID,
// exam ID and release date are deliberately absent from this representation.
export const formationNames9=[
  'hp','buddyHp','toughest','passive','instant','regen','regenBlocked','instantCursed',
  'clear','groupClear','ward','guts','shield','evasion','guardScore','guardFrozen',
  'mitigation','frozenMitigation','burn','incoming','exposure','costliest','secondCost',
  'good','bad','equal','combos','duos','reciprocal','buffs','frozenBuffs','lasting',
  'shared','critical','cleanseNeed','buddyLinks','healBlock','burst','secondBurst',
  'damage','plain','duoGain','duoLost','linkedBoost','repeat','bonus','dominantPair',
  'finishHigh','finishReserve','minimum','recovery','netHp','netCost','netGuard',
  'lifeLeft','needLife','defencePrior','KO','survival','overhit','excess','basicPrior',
  'attackPrior','spareLife','comboBurst','survivalMix','attackPace','bigDamage','restoreShare',
  'goal','pressure','freeze','curse','isMixed','isUnified','lateDamage','foeHealing','bulk',
] as const;
type Slice=ReturnType<typeof reduceCard>;
const cache=new WeakMap<Active9,Slice>();
function reduceCard(a:Active9){
  let heal=0,regen=0,blocked=0,cursed=0,clear=0,whole=0,ward=0,guts=0,received=0,cost=0,maxCost=0;
  let guard=0,frozenGuard=0,mitigation=0,frozenMitigation=0,good=0,bad=0,combos=0,duos=0,buffs=0,locked=0;
  let long=0,shared=0,crit=0,anti=0,peak=0,low=1e6,damage=0,plain=0,gain=0,lost=0,bonus=0,chain=0;
  let duoWho='';
  for(let j=0;j<2;j++){
    const s=a.spells[j],x=s.x,other=a.spells[1-j];
    heal+=s.instant;regen+=s.regen;blocked+=s.regen*Math.min(1,Math.max(a.freeze*.23,a.curse*.21));
    cursed+=s.instant*Number(!x.ward&&!x.clear)*Math.min(1,.12*a.curse+.37*Number(a.curse>=5));
    clear+=Math.min(1,x.clear);whole+=Math.max(0,x.clear-1);ward+=x.ward;guts+=x.guts;
    received+=x.match.received;cost+=x.match.cost;maxCost=Math.max(maxCost,x.match.cost);
    const penalty=Math.min(1,a.freeze*.2);
    guard+=x.guard;frozenGuard+=penalty*x.frozenGuard;
    mitigation+=x.mitigation;frozenMitigation+=penalty*x.frozenMitigation;
    good+=x.vs.good;bad+=x.vs.bad;combos+=Number(x.hitCount>1);duos+=Number(s.enabled);
    if(s.enabled)duoWho=x.duoWho;
    buffs+=x.buffs;locked+=x.buffs*penalty;
    const help=x.shareAtk+x.shareDamage*.82+Math.sqrt(x.shareCrit)*.24;
    shared+=help;long+=x.enduring;anti+=x.antiHeal;
    crit+=Math.min(1,s.x.selfCrit+a.crit)*s.paired;
    const power=s.paired* (1-.31*penalty*(1-s.plain/Math.max(1,s.value)));
    peak=Math.max(peak,power);low=Math.min(low,s.value);damage+=power;plain+=s.plain;
    gain+=s.extra;lost+=s.extra*Number(other.x.enduring<.01);
    chain+=other.paired*(x.enduring*.75+Math.max(0,x.selfAtk+.75*x.selfDamage+
      .25*Math.sqrt(x.selfCrit)-x.enduring)*(other.enabled?.1:.7));
    bonus+=3*Number(s.enabled)+2*x.vs.good-x.vs.bad+.5*(1-x.vs.good-x.vs.bad);
  }
  return {heal,regen,blocked,cursed,clear,whole,ward,guts,received,cost,maxCost,guard,frozenGuard,
    mitigation,frozenMitigation,good,bad,combos,duos,buffs,locked,long,shared,crit,anti,peak,low,damage,
    plain,gain,lost,bonus,chain,duoWho};
}
function slice(a:Active9){
  let s=cache.get(a);
  if(!s){s=reduceCard(a);cache.set(a,s);}
  return s;
}
export function formationFeatures9(e:Field9,team:Card9[],out:number[]=[],active:Active9[]=[]){
  let hp=0,added=0,largest=0,passive=0,heal=0,regen=0,blocked=0,cursed=0,clear=0,whole=0,ward=0,guts=0;
  let shield=0,evasion=0,guard=0,frozenGuard=0,mitigation=0,frozenMitigation=0,burn=0,incoming=0,cost=0;
  let cost1=0,cost2=0,good=0,bad=0,combos=0,duos=0,reciprocal=0,buffs=0,locked=0,long=0,shared=0;
  let crit=0,buddies=0,anti=0,peak=0,peak2=0,damage=0,plain=0,gain=0,lost=0,chain=0,bonus=0,low=1e6;
  let dominance=0,boosted=0;
  for(let i=0;i<team.length;i++){
    const a=active[i]=resolve9(team,i);
    const s=slice(a);
    hp+=a.hp;added+=a.hp-a.baseHp;largest=Math.max(largest,a.hp);
    passive+=a.passive;burn+=a.burn*a.baseHp;buddies+=a.buddies;
    heal+=s.heal;regen+=s.regen;blocked+=s.blocked+Math.min(4,a.curse)*a.passive;cursed+=s.cursed;
    clear+=s.clear;whole+=s.whole;ward+=s.ward;guts+=s.guts;shield+=a.shield;evasion+=a.evasion;
    guard+=s.guard;frozenGuard+=s.frozenGuard;mitigation+=s.mitigation;frozenMitigation+=s.frozenMitigation;
    incoming+=s.received;cost+=s.cost;
    cost2=Math.max(cost2,Math.min(cost1,s.maxCost),s.cost-s.maxCost);cost1=Math.max(cost1,s.maxCost);
    good+=s.good;bad+=s.bad;combos+=s.combos;duos+=s.duos;buffs+=s.buffs;locked+=s.locked;
    long+=s.long;shared+=s.shared;crit+=s.crit;anti+=s.anti;
    peak2=Math.max(peak2,Math.min(peak,s.peak));peak=Math.max(peak,s.peak);low=Math.min(low,s.low);
    damage+=s.damage;plain+=s.plain;gain+=s.gain;lost+=s.lost;
    chain+=s.chain;bonus+=s.bonus;
    let best=0,assisted=0;
    if(s.duoWho){
      for(let k=0;k<team.length;k++){
        if(k===i||team[k].who!==s.duoWho)continue;
        const mate=k<i?active[k]:resolve9(team,k);
        const u=slice(mate);
        if(u.duoWho===a.who){if(k<i)reciprocal++;best=Math.max(best,u.peak);}
        assisted=Math.max(assisted,u.shared);
      }
    }
    const fin=s.peak*(1+assisted*.84)+s.chain*.64;
    boosted=Math.max(boosted,fin);
    dominance=Math.max(dominance,fin+best);
  }
  const fraction=team.length/5,target=e.goal*fraction;
  const reduction=Math.min(.95,Math.max(0,1-(e.attenuation[0]+e.attenuation[1]+e.attenuation[2])/3));
  const clean=Math.min(1,whole*.77+clear*.18+ward*.05);
  const restore=4*passive+heal+regen-(blocked+cursed)*(1-clean);
  const durable=hp+restore-.67*burn*(1-clean);
  const protectedDamage=mitigation-frozenMitigation*(1-clean)+e.loss*(evasion*.55+shield*.27);
  const netCost=cost-Math.max(0,Math.min(protectedDamage*.43,cost*.78));
  const scoreGuard=guard-frozenGuard*(1-clean);
  const capacity=durable-incoming+protectedDamage;
  const output=(damage+chain*.68+peak*shared*.54)*(1-reduction*.42);
  const diff=output-target;
  const ready=Math.max(0,Math.min(1,.53+diff/Math.max(5,target*.19)));
  const expectedCost=netCost-(cost1+.52*cost2)*ready;
  const supportLife=durable+protectedDamage-incoming*(1-.17*ready);
  const df=durable+scoreGuard-expectedCost+.263*(Math.min(output,target)+ready*boosted*.42)
    +Math.min(0,supportLife)*.6-Math.max(0,-diff)*.17;
  const basic=bonus+.91*boosted+Math.min(0,diff)*.78-Math.max(0,diff-peak)*.16+Math.min(0,supportLife)*.72;
  const pace=output/Math.max(1,target);
  const atk=output+2.5*buffs+combos+2*good+Math.min(0,durable+protectedDamage-incoming*Math.min(1.55,.9/Math.max(.2,pace)))*.9;
  let i=0;
  out[i++]=hp;out[i++]=added;out[i++]=largest;out[i++]=passive;out[i++]=heal;out[i++]=regen;
  out[i++]=blocked;out[i++]=cursed;out[i++]=clear;out[i++]=whole;out[i++]=ward;out[i++]=guts;
  out[i++]=shield;out[i++]=evasion;out[i++]=guard;out[i++]=frozenGuard;
  out[i++]=mitigation;out[i++]=frozenMitigation;out[i++]=burn;out[i++]=incoming;
  out[i++]=cost;out[i++]=cost1;out[i++]=cost2;out[i++]=good;out[i++]=bad;out[i++]=2*team.length-good-bad;
  out[i++]=combos;out[i++]=duos;out[i++]=reciprocal;out[i++]=buffs;out[i++]=locked;
  out[i++]=long;out[i++]=shared;out[i++]=crit;out[i++]=clean*(e.curse+e.freeze+e.blind+e.burn*20);
  out[i++]=buddies;out[i++]=anti;out[i++]=peak;out[i++]=peak2;out[i++]=damage;out[i++]=plain;
  out[i++]=gain;out[i++]=lost;out[i++]=chain;out[i++]=long*peak;out[i++]=bonus;out[i++]=dominance;
  out[i++]=boosted;out[i++]=peak*shared;out[i++]=low;out[i++]=restore;out[i++]=durable;
  out[i++]=expectedCost;out[i++]=scoreGuard;out[i++]=supportLife;out[i++]=Math.min(0,supportLife);
  out[i++]=df;out[i++]=ready;out[i++]=capacity;out[i++]=boosted*ready;out[i++]=Math.min(0,diff);
  out[i++]=basic;out[i++]=atk;out[i++]=Math.min(0,capacity);out[i++]=boosted+bonus;out[i++]=durable+protectedDamage;
  out[i++]=pace;out[i++]=Math.max(0,diff-boosted);out[i++]=restore/Math.max(1,hp);
  out[i++]=target;out[i++]=e.loss;out[i++]=e.freeze;out[i++]=e.curse;out[i++]=Number(e.mixed);out[i++]=Number(e.unified);
  out[i++]=output;out[i++]=e.extraHp;out[i++]=output+supportLife;
  return out;
}
