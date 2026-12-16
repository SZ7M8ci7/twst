import type {Board9} from './v9Board';

export const pairNames9=[
  'damage','damageEarly','damageFirst','damageFinal1','damageFinal2','lastPair','firstReuse',
  'duo','duoFirst','duoEarly','doubleDuo','utility','cost','lastCost1','lastCost2',
  'earlyHigh','earlyLow','killTime','killSlot','gain','crit','criticalLate','together',
  'share','activation','delayed','duration','defence','guardLate','guardEarly','protect',
  'protectEarly','readyHeal','regen','blockedHeal','healTime','clear','clearEarly',
  'guardedPair','fullHeal','firstTurnHeal','turnTwoHeal','slow','saveFinish','order','accuracy',
  'boostScore','setup','setupSignal','damageShort','attackStart','oneRisk','lastRisk',
  'reserveLate','heavyLast','protectLate','strongerEarlier','heavyDouble','firstBonus','edgeEarly',
] as const;
export type Pair9=ReturnType<typeof pair9>;
const cap=(x:number)=>Math.max(0,Math.min(1,x));
export interface Profile9 {ratio:number;ready:number;need:number;hp:number;full:number;burst:number;deficit:number}
export function profile9(b:Board9):Profile9{
  let hp=0,restore=0,incoming=0,full=0,burst=0;
  for(const a of b.active){
    hp+=a.hp;
    restore+=a.passive*Math.max(0,4-a.curse);
    for(const s of a.spells){
      full+=s.paired*(1-.08*a.freeze*Number(s.x.buffs>0));
      burst=Math.max(burst,s.paired);
      restore+=s.instant*Number(a.curse<5)+s.regen*Math.max(0,1-a.freeze*.21);
      incoming+=s.x.match.received-.6*s.x.mitigation;
    }
  }
  const ratio=full/Math.max(1,b.field.goal);
  const need=cap((incoming*(b.field.attacking?Math.min(1.8,.92/Math.max(.1,ratio)):.87)-hp-restore+22)/28);
  return {ratio,ready:cap((ratio-.91)/.26),need,hp,full,burst,deficit:cap((1.2-ratio)/.55)};
}
function hit(b:Board9,i:number,j:number,t:number,second:boolean){
  const a=b.active[i>>1],other=b.active[j>>1],s=b.spells[i],p=b.spells[j];
  const x=s.x,y=p.x,field=b.field,same=(i>>1)===(j>>1),duo=s.enabled&&x.duoWho===other.who;
  const cured=x.clear>0||second&&(y.clear>1||same&&y.clear>0);
  const free=cured||a.freeze<t;
  const partnerFree=other.freeze<t||y.clear>0||!second&&(x.clear>1||same&&x.clear>0);
  const share=partnerFree&&free;
  const atk=share?(same?y.selfAtk:y.shareAtk):0;
  const dmg=share?(same?y.selfDamage:!y.restrict||x.attr===y.restrict?y.shareDamage:0):0;
  const crit=share?(same?y.selfCrit:y.shareCrit):0;
  const chance=cap(a.crit+(free?x.selfCrit:0)+crit);
  const n=duo?2.4:x.hits;
  const powerUp=a.atk*((free?x.selfAtk:0)+atk);
  const coefficient=(duo?x.duo:x.base)+(free?x.selfDamage:0)+dmg;
  const critUp=(free?x.selfCrit:0)+crit;
  const multiplier=n*x.vs.scale;
  const base=(a.atk*a.rateAtk+powerUp)*n*(coefficient+s.dmg);
  const scale=x.vs.blocked>=t?0:cured?1:field.attenuation[t-1]??1;
  const normal=base*scale*x.vs.scale*(1+.25*chance);
  const damage=base*scale*x.vs.scale*(1+.25*Math.sqrt(chance));
  const tail=base*scale*x.vs.best*(1+.25*Number(chance>0));
  const ward=free&&x.ward||second&&partnerFree&&(y.ward>1||same&&y.ward);
  const instant=t===1||!cured&&!ward&&t<=a.curse?0:s.instant;
  const regen=free?s.regen*Math.max(0,Math.min(3,5-t)-(!cured&&!ward?Math.max(0,a.curse-t+1):0))/2.65:0;
  const guard=x.guard-(free?0:x.frozenGuard);
  const protect=x.mitigation-(free?0:x.frozenMitigation);
  const bonus=3*Number(duo)+.5+1.5*(x.vs.good-x.vs.bad);
  const chain=free?x.buffs:0;
  const clear=x.clear*Math.max(0,1-(t-1)/4)*(a.burn*a.baseHp+.22*a.curse+.32*a.freeze+.45*field.incidental);
  return {duo:Number(duo),damage,normal,tail,instant,regen,guard,protect,bonus,chain,clear,attr:x.attr,
    powerUp,coefficient,critUp,multiplier,cured,
    active:free?x.enduring:0,cost:x.match.cost,advantage:x.vs.good-x.vs.bad,
    risk:x.match.received,crit:chance*damage,self:s.value,possible:s.paired,
    uplift:(atk+dmg+.25*crit)*s.value,slow:x.lasting,combo:Number(duo||x.hitCount>1),
    blockedHeal:s.instant-instant,shared:x.sharedGuard,rawHeal:s.instant};
}
export { hit as publicHit9 };
// Ordered actions are represented by effects, never by identities or observed outcomes.
export function pair9(b:Board9,p:Profile9,t:number,i:number,j:number){
  const a=hit(b,i,j,t,false),c=hit(b,j,i,t,true);
  const d=a.damage+c.damage,duo=a.duo+c.duo,bonus=a.bonus+c.bonus;
  const phase=(t-1)%5,early=(4-phase)/4,late=Number(phase===4),opening=Number(phase===0),reuse=Number(t===6);
  const cost=a.cost+c.cost,heal=a.instant+c.instant,regen=a.regen+c.regen;
  const guard=a.guard+c.guard,mitigate=a.protect+c.protect,clear=a.clear+c.clear;
  const setup=a.active+c.active,boost=a.chain+c.chain,crit=(a.crit+c.crit)/20;
  const slow=a.slow+c.slow,frac=1-p.deficit,final=late*p.ready;
  const advantage=a.advantage+c.advantage,chain=(a.uplift+c.uplift)/6;
  const peak=Math.max(a.possible,c.possible)/Math.max(1,p.burst);
  const x=[
    d/20,d*early/20,a.damage/20,a.damage*late/20,c.damage*late/20,d*late/30,d*reuse/25,
    duo,a.duo,duo*early,a.duo*c.duo,bonus/5,cost/10,final*a.cost/8,final*c.cost/8,
    peak**3*early,early*Number(d<p.full/6),frac*d*early/25,final*a.damage/20,
    (d-a.self-c.self)/12,crit,crit*(1-early),Number((i>>1)===(j>>1)),
    chain,boost/2,boost*early/2,setup*early,guard/3,guard*late/3,guard*early/3,mitigate/6,
    mitigate*early/6,heal/8,regen/6,(a.blockedHeal+c.blockedHeal)/8,(a.rawHeal+c.rawHeal)*early/8,
    clear/5,(a.clear+1.3*c.clear)*early/5,(a.shared*c.risk+c.shared*a.risk)/12,
    p.need*(heal+regen+mitigate)/10,opening*(a.rawHeal+c.rawHeal)/8,Number(t===2)*heal/8,slow*early/6,
    late*peak**3,(a.damage-c.damage)*late/18,advantage/2,late*boost/2,setup,chain*early,p.deficit*d/18,
    Number(t<=2)*d/24,c.cost*early/8,c.cost*late/8,Number(t===4)*duo,late*(c.possible+a.possible)/30,
    late*mitigate/6,early*(a.damage-c.damage)/20,Number(d>p.full*.25)*early,a.bonus/4,advantage*early/2,
  ];
  return {a,c,x};
}

function prior(kind:string):number[]{
  const entries:Partial<Record<typeof pairNames9[number],number>>=kind==='DEFENCE'?
    {damage:1.45,damageEarly:-.07,damageFirst:.01,damageFinal1:.52,damageFinal2:-.16,duo:.08,
      lastCost1:1.45,lastCost2:1.88,killSlot:.26,defence:1.31,protect:.63,guardEarly:.05,protectLate:-.5,
      readyHeal:2.89,regen:2.27,blockedHeal:-.37,clear:1.7,clearEarly:.33,fullHeal:1.35,turnTwoHeal:-.04,
      slow:.14,guardedPair:.3,setup:.15,damageShort:.62,protectEarly:.15}:
    kind==='ATTACK'?{damage:2.67,damageEarly:.68,damageFirst:.2,damageFinal1:.26,firstReuse:.93,duo:.3,
      share:.42,activation:.5,delayed:.17,duration:.33,protect:.11,readyHeal:.15,regen:.16,fullHeal:.86,
      clear:.75,setup:.24,attackStart:.25,oneRisk:-.26,crit:.17,utility:.05}:
    {damage:.39,damageEarly:-.16,damageFinal1:.29,damageFinal2:1.72,duo:.48,utility:.65,earlyHigh:-1.44,
      share:.12,criticalLate:.18,activation:.04,protect:.09,readyHeal:.11,regen:.14,clear:.65,fullHeal:.5,
      saveFinish:.74,damageShort:1.07,firstBonus:.02,edgeEarly:.05,oneRisk:-.08};
  return pairNames9.map(n=>entries[n]??0);
}
export const handBase9={DEFENCE:prior('DEFENCE'),BASIC:prior('BASIC'),ATTACK:prior('ATTACK')};
export function pairValue9(x:readonly number[],w:readonly number[]){
  let s=0;
  for(let k=0;k<x.length;k++)s+=x[k]*w[k];
  return s;
}
