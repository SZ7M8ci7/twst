import type { Active9,Field9,Spell9 } from './v9Board';

// Features of one equipped card conditional on the other four characters.
// The same card can have a different value for each combination of active
// buddies and DUO. No name, examination ID or search history is an input.
export const groupNames9=[
  'hp','attack','links','critical','passive','shield','evade','cure','burn','curse','freeze','blind',
  'restore','regenerate','healLate','guard','guardLate','protect','protectLate','wall','effectiveHP',
  'risk','cost','heavy','advantaged','weak','normal','combo','bonus','boost','scoreBuff','longBuff',
  'share','both','boosted','delayed','unblocked','comboDuo','hit','criticalHit','splitPower','pairPower',
  'power','gap','chain','full','powerHP','line','low','high','powerPace','hpRate','singlePower',
  'defenceUnit','basicUnit','attackUnit','survivalUnit','boostValue','readyHp','discounted','help',
  'burstGain','position','balance','maxCombo','trigger','chainValue','lateHit',
] as const;
const priorOffset=53;
export const baseUnit9=(e:Field9)=>priorOffset+(e.kind==='DEFENCE'?0:e.kind==='BASIC'?1:e.unified?3:2);
const cap=(x:number)=>Math.min(1,Math.max(0,x));

function combined(a:Active9,s:Spell9,p:Spell9,free:number){
  const x=s.x,y=p.x;
  const partner=y.restrict&&y.restrict!==x.attr?0:y.selfDamage;
  const crit=cap(a.crit+(x.selfCrit+y.selfCrit)*free);
  return a.atk*(a.rateAtk+(x.selfAtk+y.selfAtk)*free)*x.hits*x.vs.scale*
    (x.base+s.dmg+(x.selfDamage+partner)*free)*(1+.25*Math.sqrt(crit));
}
function unpaired(a:Active9,s:Spell9){
  const x=s.x;
  return a.atk*a.rateAtk*x.vs.scale*(s.enabled?2.4:x.hits)*
    ((s.enabled?x.duo:x.base)+s.dmg)*(1+.25*Math.sqrt(cap(a.crit)));
}
export function unitFeatures9(e:Field9,a:Active9){
  const [l,r]=a.spells,x=l.x,y=r.x;
  const clean=x.clear+y.clear;
  const clear=cap(clean);
  const burn=a.burn*a.baseHp*(1-.67*clear);
  const ward=Math.max(x.ward,y.ward);
  const locked=Math.max(0,a.curse*(1-clear)-ward);
  const freeze=Math.max(0,a.freeze*(1-.95*clear));
  const free=cap(1-freeze*.2);
  const late=cap((5-freeze)*.7);
  const early=cap((3-freeze)*.5);
  const max=cap(1-.7*freeze/5);
  const heal=l.instant+r.instant,regen=l.regen+r.regen;
  const restore=heal*cap((5-locked)*.77)+regen*cap((4-Math.max(freeze,locked))/2.7);
  const guard=x.guard+y.guard,lateGuard=guard-(x.frozenGuard+y.frozenGuard)*(1-free);
  const protect=x.mitigation+y.mitigation,mitigate=protect-(x.frozenMitigation+y.frozenMitigation)*(1-free);
  const passive=a.passive*Math.max(0,4-locked);
  const readyHp=a.hp+restore+passive-.67*burn;
  const hp=readyHp+mitigate*.74+(a.shield*.45+a.evasion*1.5);
  const risk=x.match.received+y.match.received;
  const cost=x.match.cost+y.match.cost,heavy=Math.max(x.match.cost,y.match.cost);
  const good=x.vs.good+y.vs.good,bad=x.vs.bad+y.vs.bad;
  const duo=Number(l.enabled||r.enabled);
  const combo=Number(l.enabled||x.hitCount>1)+Number(r.enabled||y.hitCount>1);
  const boost=x.buffs+y.buffs,trade=x.enduring+y.enduring;
  const shared=(x.shareAtk+y.shareAtk)+(x.shareDamage+y.shareDamage)*.84+.22*(x.shareCrit+y.shareCrit);
  const critical=a.crit+x.selfCrit+y.selfCrit;
  const raw=unpaired(a,l)+unpaired(a,r);
  const full=l.paired+r.paired;
  const same0=combined(a,l,r,max),same1=combined(a,r,l,max);
  const together=same0+same1;
  const duoPower=l.extra+r.extra;
  const sustain=(x.enduring*r.paired+y.enduring*l.paired)*.85;
  const split=raw+(full-raw)*free+sustain*free*duo;
  const best=Math.max(together,split);
  const peak=Math.max(same0,same1,l.paired*late,r.paired*late,raw*.5);
  const peakAdv=Math.max(l.paired*x.vs.best/x.vs.scale,r.paired*y.vs.best/y.vs.scale);
  const min=Math.min(l.plain,r.plain);
  const steps=combo+duo+boost*2;
  const expected=best+shared*15*free;
  const def=readyHp+lateGuard- .87*cost+.41*heavy+.41*mitigate+.17*best+1.3*clean;
  const basic=best*.33+peak*.51+3.9*duo+1.55*(good-bad)+shared*12*free+.07*hp;
  const atk=expected+Math.min(.82,duo*.82)*sustain*.14+2.4*boost+combo+.60*(good-bad);
  const survive=expected+.96*(hp-risk)+1.3*clean+.7*combo;
  return [
    a.hp,a.atk,a.buddies,a.crit,passive,a.shield,a.evasion,clean,burn,locked,freeze,a.blind,
    heal,regen,restore,guard,lateGuard,protect,mitigate,x.sharedGuard+y.sharedGuard,hp,
    risk,cost,heavy,good,bad,2-good-bad,combo,duo*3+1+(good-bad)*1.5,boost,boost*free,trade,
    shared,clean*boost,duoPower,sustain,raw,duo,peak,critical,split,together,
    best,best-raw,together-split,full,best*hp/25,duoPower*free,min,peakAdv,best*100/Math.max(20,e.goal),
    hp/Math.max(2,e.loss),Math.max(l.paired,r.paired),def,basic,atk,survive,steps,readyHp,
    best-raw+shared*15,shared*free,peak-min,powerDensity(a,hp),hp-risk,Math.max(l.extra,r.extra),
    clean*(regen+guard+e.loss*.3),sustain*duo*early,peak*late,
  ];
}
const powerDensity=(a:Active9,hp:number)=>a.atk*hp/20;
