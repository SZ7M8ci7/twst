import type { Board9 } from './v9Board';
import type { Pair9 } from './v9Pair';

// Look past the current two spells using the *set* of unplayed magic only.
// From turn four onward all four remaining spells are visible. On turn three
// the remaining set after either legal pair is also known, irrespective of
// which of the five visible slots is replenished next.
const rows:number[][]=Array.from({length:1024},()=>[]);
for(let i=0;i<10;i++)for(let j=0;j<10;j++){
  if(i===j)continue;
  for(let k=0;k<10;k++)for(let l=0;l<10;l++){
    if(k===i||k===j||l===i||l===j||k===l)continue;
    rows[(1<<i)|(1<<j)|(1<<k)|(1<<l)].push(300+10*i+j,400+10*k+l);
  }
}
const clamp=(x:number,lo:number,hi:number)=>x<lo?lo:x>hi?hi:x;
// Relative point contributions in units of 190 points before difficulty.
// Matching the enemy attribute changes both incoming and advantageous damage.
export class DefenceFinish9 {
  private readonly cost=new Float64Array(500);
  private readonly lead=new Float64Array(500);
  private readonly reward=new Float64Array(500);
  private readonly immediate=new Float64Array(500);
  private readonly hit=new Float64Array(500);
  private readonly tail=new Float64Array(500);
  private readonly damage=new Float64Array(500);
  private readonly tick=new Float64Array(500);
  private readonly order=new Float64Array(500);
  private readonly firstCost=new Float64Array(500);
  private readonly lastCost=new Float64Array(500);
  private readonly burn:number;
  private readonly lateHeal:number;
  private readonly firstHeal:number;
  private readonly cache=new Map<number,number>();
  constructor(b:Board9,pairs:Pair9[],style:number){
    this.burn=b.active.reduce((s,x)=>s+x.baseHp*x.burn,0)*.167;
    this.lateHeal=b.active.reduce((s,x)=>s+x.passive,0);
    this.firstHeal=style===2?.94:style===1?.36:.68;
    for(let idx=style===1?0:200;idx<500;idx++){
      const row=pairs[idx];if(!row)continue;
      const {a,c}=row;
      const i=Math.floor(idx%100/10),j=idx%10;
      const left=b.spells[i],right=b.spells[j];
      const off1=(left.x.vs.good>.99?.96:.79),off2=(right.x.vs.good>.99?.96:.79);
      const exposureA=a.cost*Math.max(.04,1-(a.protect+c.shared*1.5)/Math.max(.2,a.risk));
      const exposureB=c.cost*Math.max(.04,1-(c.protect+a.shared*1.5)/Math.max(.2,c.risk));
      this.firstCost[idx]=exposureA;this.lastCost[idx]=exposureB;
      this.cost[idx]=exposureA*off1+exposureB*off2;
      this.lead[idx]=exposureA*off1;
      this.hit[idx]=a.normal;this.tail[idx]=c.normal;
      this.damage[idx]=a.normal+c.normal;
      this.reward[idx]=a.guard+c.guard+a.instant+c.instant+a.regen+c.regen+a.clear+c.clear;
      if(style===1){
        const turns=Math.max(0,4-Math.floor(idx/100)),same=(i>>1)===(j>>1);
        const up=(k:number)=>b.active[k>>1].burn*b.active[k>>1].baseHp*turns*.167;
        const rescue=(left.x.clear||!same&&right.x.clear>1?up(i):0)+
          (!same&&(right.x.clear||left.x.clear>1)?up(j):0);
        this.reward[idx]+=rescue-.74*(a.clear+c.clear);
        if(idx<200&&b.field.blind>0)this.damage[idx]*=1.055;
      }
      this.immediate[idx]=a.instant+c.instant;
      this.tick[idx]=.34*(left.regen+right.regen);
      this.order[idx]=(a.uplift+c.uplift)*.025;
    }
  }
  private last(idx:number,need:number,uncertainty:number,adjust:number,hit:number,tail:number){
    const risk=this.lead[idx]+adjust;
    const total=hit+tail;
    // A narrow miss on either side of the kill boundary is important for a
    // best-of-many objective. Retain the better outcome within a small window.
    let high=-Infinity;
    if(hit>=need-uncertainty)high=.26316*hit-1.3*Math.max(0,need-hit);
    if(hit<need+uncertainty&&total>=need-uncertainty){
      high=Math.max(high,.26316*total-risk-1.5*Math.max(0,hit-need,need-total));
    }
    if(total<need+uncertainty){
      high=Math.max(high,.26316*total-this.cost[idx]-adjust+this.tick[idx]+this.lateHeal-this.burn-
        Math.max(0,total-need));
    }
    return high+this.reward[idx]+this.order[idx];
  }
  private finish(idx:number,final:number,need:number,damage:number,adjust:number,window:number){
    const after=need-damage;
    // An early finish loses the fifth turn's multiplier, both remaining
    // spell effects and normally the last regeneration tick.
    const early=.26316*Math.min(damage,need+Math.max(0,this.tail[idx]))-6.8;
    let value=early;
    if(after> -window){
      const excess=Math.max(0,.32-after);
      const end=this.last(final,Math.max(.32,after),window+.1,0,this.hit[final],this.tail[final]);
      value=Math.max(value,.26316*(damage-excess)+end-excess*1.1-this.burn+this.lateHeal);
    }
    return value+this.reward[idx]-this.cost[idx]-adjust;
  }

  // Value of a remaining set after a legal visible action. Memoisation
  // uses a fixed HP grid, not whichever rollout first happens to reach a bin.
  // A new battle (including a logged replay) therefore gives the same answer.
  private continuation(mask:number,need:number,turn:number):number{
    if(need<=0)return -14;
    const bin=clamp(Math.round(need*1.25),1,1023),key=1024*mask+bin;
    const seen=this.cache.get(key);
    if(seen!==undefined)return seen;
    let best=-Infinity;
    const left=bin*.8;
    if(turn===3){
      const list=rows[mask];
      for(let j=0;j<list.length;j+=2){
        const mid=list[j];
        const v=this.finish(mid,list[j+1],left,this.damage[mid],0,1.65);
        if(v>best)best=v;
      }
    }else{
      const start=turn*100;
      for(let x=mask;x;x&=x-1)for(let y=x&(x-1);y;y&=y-1){
        const next=mask^(x&-x)^(y&-y);
        const i=31-Math.clz32(x&-x),j=31-Math.clz32(y&-y);
        const first=start+i*10+j,second=start+j*10+i;
        for(let slot=0;slot<2;slot++){
          if(slot&&this.damage[first]===this.damage[second]&&this.reward[first]===this.reward[second]&&
              this.cost[first]===this.cost[second])continue;
          const idx=slot?second:first;
          const d=this.damage[idx];
          const v=this.reward[idx]-this.cost[idx]+.26316*d+this.continuation(next,left-d,turn+1);
          if(v>best)best=v;
        }
      }
    }
    this.cache.set(key,best);
    return best;
  }
  score(idx:number,next:number,left:number,a:number,b:number,pressure:number,missing:number){
    const lead=idx<100||idx>=200&&idx<300||idx>=400;
    const adjust=(pressure-.88)*(lead?this.firstCost[idx]:this.lastCost[idx]);
    const lostHeal=Math.max(0,this.immediate[idx]-missing)*this.firstHeal;
    if(idx>=400)return this.last(idx,left,.29,adjust,a,b)-lostHeal;
    const damage=a+b;
    if(idx<200){
      const best=this.continuation(next,left-damage,idx<100?1:2);
      return .26316*damage+best+this.reward[idx]-this.cost[idx]-adjust-lostHeal;
    }
    if(idx>=300){
      const x=31-Math.clz32(next),y=31-Math.clz32(next^(1<<x));
      if(y<0)return 0;
      return Math.max(
        this.finish(idx,400+10*x+y,left,damage,adjust,.72),
        this.finish(idx,400+10*y+x,left,damage,adjust,.72)
      )-lostHeal;
    }
    if(left<=damage-.6)return .26316*damage-15+this.reward[idx]-this.cost[idx]-adjust;
    const rest=rows[next];
    let best=-Infinity;
    for(let k=0;k<rest.length;k+=2){
      const mid=rest[k];
      const future=this.finish(mid,rest[k+1],left-damage,this.damage[mid],0,1.13);
      if(future>best)best=future;
    }
    return .26316*damage+best+this.reward[idx]-this.cost[idx]-adjust-lostHeal;
  }
}
