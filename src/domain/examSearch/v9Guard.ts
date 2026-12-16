import type { Board9 } from './v9Board';
import { publicHit9,type Pair9 } from './v9Pair';
import { forecast9 } from './v9Forecast';
import { Exposure9 } from './v9Exposure';

// Final five-turn defence planner. The remaining magic is a set, never a
// draw sequence. A node stores the cards already cleansed as well as the
// spells left, since removing Freeze changes a later regeneration cast.
const moves:number[][]=Array.from({length:1024},()=>[]);
const turnOf=new Int8Array(1024);
for(let mask=1;mask<1024;mask++){
  let count=0;
  for(let x=mask;x;x&=x-1)count++;
  if(count%2)continue;
  const t=5-count/2;
  turnOf[mask]=t;
  for(let x=mask;x;x&=x-1)for(let y=mask^(x&-x);y;y&=y-1){
    const i=31-Math.clz32(x&-x),j=31-Math.clz32(y&-y);
    moves[mask].push(t*100+10*i+j,mask^(1<<i)^(1<<j));
  }
}
const firstOwner=new Int32Array(500),secondOwner=new Int32Array(500);
for(let i=0;i<500;i++){
  firstOwner[i]=1<<(Math.floor(i%100/10)>>1);
  secondOwner[i]=1<<((i%10)>>1);
}
const retained=.1275/.19;
const damage=.05/.19;
const clamp=(x:number,lo:number,hi:number)=>x<lo?lo:x>hi?hi:x;
type Effect=Pair9['a'];
interface Choice {
  readonly a:Effect;readonly c:Effect;
  readonly gain:number;readonly immediate:number;
  readonly costA:number;readonly costB:number;readonly tick:number;readonly clear:number;
}
export class Guard9 {
  private readonly options:Choice[]=[];
  private readonly burn=new Float64Array(32);
  private readonly cache=new Map<number,number>();
  private readonly passive:number;
  private readonly risk:number;
  private readonly early:number;
  private readonly hi:number;
  // Only populated from active, displayed effects at the start of a turn.
  cleared=0;
  remainingHeal=0;
  readonly incomingRate=new Float64Array(5);
  private readonly moments:boolean;
  readonly cover?:Exposure9;
  constructor(readonly b:Board9,pairs:Pair9[],sharp=false,private readonly precise=false,estimate=false){
    if(estimate)this.cover=new Exposure9(b,sharp);
    this.moments=precise&&sharp;
    const {active,spells}=b;
    const late=active.reduce((sum,a)=>sum+a.passive,0);
    this.passive=late;
    this.early=4.8+.026*active.reduce((s,a)=>s+a.hp,0);
    this.risk=precise?(sharp?.71:.905):sharp?.66:.84;
    this.hi=precise?(sharp?1.31:.90):sharp?1.62:1.08;
    this.incomingRate.fill(1);
    for(let mask=0;mask<32;mask++){
      let burn=0;
      for(let i=0;i<5;i++)if(!(mask&(1<<i)))burn+=active[i].baseHp*active[i].burn;
      this.burn[mask]=retained*burn*.25;
    }
    const clean=active.map(v=>({...v,freeze:0,burn:0,curse:0,blind:0}));
    const view={...b,active:active.slice()};
    for(let idx=0;idx<500;idx++){
      const pair=pairs[idx];if(!pair)continue;
      const i=Math.floor(idx%100/10),j=idx%10,ix=i>>1,jx=j>>1,t=1+Math.floor(idx/100);
      const x=spells[i].x,y=spells[j].x;
      const left=1<<ix,right=1<<jx;
      const clear=(x.clear?left:0)|(y.clear?right:0)|(x.clear>1?right:0)|(y.clear>1?left:0);
      const locked=(k:number)=>Number(active[k].freeze>=t||active[k].curse>=t);
      for(let state=0;state<4;state++){
        const mask=(state&1?left:0)|(state&2?right:0);
        const cleanI=!!(mask&left),cleanJ=!!(mask&right);
        const prev=idx+state*500;
        const differs=(cleanI&&locked(ix))||(cleanJ&&locked(jx));
        if(state&&!differs){
          this.options[prev]=this.options[idx];
          continue;
        }
        view.active[ix]=cleanI?clean[ix]:active[ix];
        view.active[jx]=cleanJ?clean[jx]:active[jx];
        const a=differs?publicHit9(view,i,j,t,false):pair.a;
        const c=differs?publicHit9(view,j,i,t,true):pair.c;
        const immediate=a.instant+c.instant;
        // A cleanse applied on the first spell can enable a regeneration
        // spell in the second slot. It cannot restore a cast already lost.
        // The engine caps instant recovery by lost HP. For a fixed
        // five-turn finish only end-of-turn ticks before lethal are reliable.
        const gain=a.guard+c.guard+immediate+a.regen+c.regen;
        const cost=(p:Effect,partner:Effect)=>{
          const protect=precise?
            p.protect*(sharp?1.22:.83)+partner.shared*(sharp?1.4:1.02):
            p.protect+partner.shared*1.15;
          const fraction=clamp(1-protect/Math.max(.1,p.risk),.06,1);
          return p.cost*fraction;
        };
        this.options[prev]={a,c,clear,gain,immediate,costA:cost(a,c),costB:cost(c,a),
          tick:(spells[i].regen+spells[j].regen)/2.65};
      }
      view.active[ix]=active[ix];view.active[jx]=active[jx];
    }
  }
  private option(idx:number,cured:number){
    return this.options[idx+((cured&firstOwner[idx])?500:0)+((cured&secondOwner[idx])?1000:0)];
  }
  private last(left:number,a:number,b:number,costA:number,costB:number,w:number,tick:number){
    const both=a+b;
    // Two spells activate before either side attacks. Only attacks before
    // the enemy reaches zero count for score. A knockout also skips the
    // end-of-turn regeneration and burn tick.
    let best=-1e6;
    if(a>=left-w)best=damage*a-1.6*Math.max(0,left-a);
    if(a<left+w&&both>=left-w){
      const v=damage*both-costA-1.68*Math.max(0,a-left,left-both);
      if(v>best)best=v;
    }
    if(both<left+w){
      const v=damage*both-costA-costB+tick-1.2*Math.max(0,both-left);
      if(v>best)best=v;
    }
    return best;
  }
  // Expose the two different finish boundaries. A late first-hit knockout
  // can waste the second attack. A small safety margin before the last
  // spell reduces sensitivity to a single favorable damage roll.
  private finish(left:number,a:number,b:number,x:number,y:number,w:number,tick:number){
    if(!this.precise)return this.last(left,a,b,x,y,w,tick);
    const late=left-a,tail=late-b;
    const first=.031*a+.45*w,second=.024*(a+b)+.6*w;
    const loss=this.moments?.57:1.04;
    const hinge=(delta:number,radius:number)=>{
      const z=delta/radius;
      return z< -1?0:z<1?.25*(1+z)*(1+z)*radius:delta;
    };
    const early=a*damage-loss*hinge(late,first)*1.44;
    const final=(a+b)*damage-x-loss*(hinge(-late,first)*1.87+hinge(tail,second)*1.75);
    const survive=(a+b)*damage-x-y+tick-1.45*hinge(-tail,second);
    return Math.max(early,final,survive);
  }
  private end(next:number,cured:number,left:number,a:number,b:number,costA:number,costB:number,w:number){
    // The fourth turn is enemy-first. A kill by the first or second spell
    // has different exposure, and the fifth-turn multiplier is lost.
    const total=a+b,margin=left-total;
    let value=-1e6;
    if(margin<w){
      value=damage*(a>=left+w?a:total)-costA-(a>=left?0:costB)-this.early-1.5*Math.max(0,margin);
    }
    if(margin<=-w)return value;
    const cushion=this.precise?Math.max(.28,Math.min(1.18,total*(this.moments?.017:.029))):.2;
    const excess=Math.max(0,cushion-margin);
    const follow=this.finalPair(next,cured,Math.max(cushion,margin),w+.32);
    return Math.max(value,damage*(total-excess)-costA-costB+follow-1.22*excess-this.burn[cured]+this.passive);
  }
  private finalPair(mask:number,cured:number,left:number,w:number){
    let high=-Infinity;
    const actions=moves[mask];
    for(let i=0;i<actions.length;i+=2){
      const row=this.option(actions[i],cured);
      const net=row.gain+this.finish(left,row.a.normal,row.c.normal,row.costA*this.risk,row.costB*this.risk,w,
        row.tick+this.passive-this.burn[cured|row.clear]);
      if(net>high)high=net;
    }
    return high;
  }
  private future(mask:number,cured:number,left:number):number{
    if(left<=0)return -16;
    const chunks=this.precise?2:1;
    const unit=clamp(Math.round(left*chunks),1,4095);
    const bin=unit/chunks;
    const key=((cured<<10)|mask)*4096+unit;
    const old=this.cache.get(key);
    if(old!==undefined)return old;
    const actions=moves[mask];
    const fourth=turnOf[mask]===3;
    let best=-1e6;
    for(let k=0;k<actions.length;k+=2){
      const idx=actions[k],next=actions[k+1];
      const row=this.option(idx,cured),after=cured|row.clear;
      const a=row.a.normal,b=row.c.normal;
      const x=row.costA*this.risk,y=row.costB*this.risk;
      const score=row.gain+(fourth?this.end(next,after,bin,a,b,x,y,1.35*this.hi):
        damage*(a+b)-x-y-this.burn[after]+this.future(next,after,bin-a-b));
      if(score>best)best=score;
    }
    this.cache.set(key,best);
    return best;
  }
  score(idx:number,next:number,left:number,a:number,b:number,pressure:number,missing:number,rates?:Float64Array){
    const t=Math.floor(idx/100),i=Math.floor(idx%100/10),j=idx%10;
    const row=this.option(idx,this.cleared);
    const after=this.cleared|row.clear;
    const front=t%2===0;
    const weight=clamp(pressure,.22,2.7);
    // The hidden attack has no observed damage. Model it by the encounter
    // prior. Adjust the announced attack independently on either slot.
    const pressureNow=this.precise?clamp(weight*(this.moments?1.2:1.04),.22,2.9):weight;
    const estimate=this.cover&&this.cover.power>0?this.cover:undefined;
    const x=estimate?estimate.cost(i,j,row.a,row.c,front,after):row.costA*(front?pressureNow:this.risk)*this.incomingRate[i>>1];
    const y=estimate?estimate.cost(j,i,row.c,row.a,!front,after):row.costB*(front?this.risk:pressureNow)*this.incomingRate[j>>1];
    if(this.cleared&&!this.b.field.mixed&&t<3){
      a=rates?forecast9(rates,i,row.a):row.a.normal;
      b=rates?forecast9(rates,j,row.c):row.c.normal;
    }
    let gain=row.gain-Math.max(0,row.immediate-missing);
    if(estimate){
      gain+=estimate.continuation(i,j,t);
      // A debuff removal in either slot precedes the attacks. It may
      // restore damage for both, but never restores a blocked healing cast.
      if(rates&&!this.b.field.mixed&&row.clear){
        if(!row.a.cured&&(after&firstOwner[idx]))a=forecast9(rates,i,row.a,true);
        if(!row.c.cured&&(after&secondOwner[idx]))b=forecast9(rates,j,row.c,true);
      }
    }
    if(this.precise&&t<3){
      // A cleanse before a delayed heal can remove both freeze and blind.
      // Resolve its effect on a later high-damage spell using public
      // challenge durations and only the cards in the present pair.
      const alive=(k:number)=>!(this.cleared&(1<<k))&&this.b.active[k].blind>=t+1;
      if(row.clear&&alive(i>>1)&&(row.clear&firstOwner[idx]))gain+=.011*a;
      if(row.clear&&alive(j>>1)&&(row.clear&secondOwner[idx]))gain+=.011*b;
    }
    if(t===4){
      const tick=this.remainingHeal+row.tick-this.burn[after];
      return gain+this.finish(left,a,b,x,y,Math.min(.73,.021*a+.08),tick);
    }
    if(t===3){
      if(estimate){
        // The last remaining two spells are known as a set after this
        // selection. Pay for the risk of ending one turn too soon.
        const margin=left-a-b;
        const spread=Math.sqrt((a*a+b*b)*.00084);
        const tolerance=(estimate.tail?1.32:.72)*spread+.08;
        const miss=clamp((tolerance-margin)/(2*tolerance),0,1);
        return gain+this.end(next,after,left,a,b,x,y,tolerance)
          -miss*miss*(estimate.tail?1.35:4.6);
      }
      return gain+this.end(next,after,left,a,b,x,y,.74*this.hi);
    }
    const d=a+b;
    return gain+damage*d-x-y-this.burn[after]+this.future(next,after,left-d);
  }
}
