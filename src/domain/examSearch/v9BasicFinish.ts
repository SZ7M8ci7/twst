import type { Board9 } from './v9Board';
import type { Pair9 } from './v9Pair';

// At most six spells remain when we start scoring complete finishes.
// A future slot is a legal continuation of the remaining set, never a
// particular unseen draw. The controller always replans on the visible hand.
const endings:number[][]=Array.from({length:1024},()=>[]);
for(let i=0;i<10;i++)for(let j=0;j<10;j++){
  if(i===j)continue;
  endings[(1<<i)|(1<<j)].push(400+i*10+j);
  for(let k=0;k<10;k++)for(let l=0;l<10;l++){
    if(k===i||k===j||l===i||l===j||k===l)continue;
    endings[(1<<i)|(1<<j)|(1<<k)|(1<<l)].push(300+10*i+j,400+10*k+l);
  }
}

// Complete subproblems for the opening turns share the same remaining
// set. Cache against a rounded HP bar. No undrawn card is selectable.
const remaining:number[][]=Array.from({length:1024},()=>[]);
for(let mask=3;mask<1024;mask++){
  let n=0;
  for(let x=mask;x;x&=x-1)n++;
  if(n%2||n===10)continue;
  for(let x=mask;x;x&=x-1)for(let y=mask^(x&-x);y;y&=y-1){
    const k=100*(5-n/2)+10*(31-Math.clz32(x&-x))+31-Math.clz32(y&-y);
    remaining[mask].push(k,mask^(x&-x)^(y&-y));
  }
}

export class BasicFinish9 {
  private readonly damage=new Float64Array(500);
  private readonly head=new Float64Array(500);
  private readonly high=new Float64Array(500);
  private readonly peak=new Float64Array(500);
  private readonly bonus=new Float64Array(500);
  private readonly first=new Float64Array(500);
  private readonly loss=new Float64Array(500);
  private readonly exposure=new Float64Array(500);
  private readonly before=new Float64Array(500);
  private readonly reserve=new Float64Array(1024);
  private readonly window:number;
  private readonly mixed:boolean;
  private readonly goal:number;
  private readonly target:number;
  private readonly table?:Float32Array;
  private readonly scale:number;
  private readonly caution:number;
  private readonly relief:number;
  private readonly bins:number;
  private readonly margin:number;
  private readonly follow=new Float32Array(500);
  constructor(b:Board9,pairs:Pair9[],style:number,goal:number,precise=false,private readonly continuation=false){
    this.bins=continuation?160:96;
    this.margin=style===1?.53:1;
    if(precise)this.table=new Float32Array(1024*this.bins);
    this.scale=continuation?Math.max(.6,b.field.goal/132):Math.max(1.15,b.field.goal/82);
    this.relief=b.field.extraHp*1.32;
    const life=b.active.reduce((s,a)=>s+a.hp,0);
    this.caution=(style===1?.028:.062)*Math.min(1,Math.max(0,(8*b.field.loss-life+16)/32));
    this.mixed=b.field.mixed;
    this.goal=b.field.goal;
    this.window=(b.field.mixed?4:1)*(style===1?1.6:style===2?.5:1);
    this.target=goal;
    for(let idx=0;idx<500;idx++){
      const row=pairs[idx];
      if(!row)continue;
      const {a,c}=row;
      const i=Math.floor(idx%100/10),j=idx%10;
      const left=b.spells[i].x.vs,right=b.spells[j].x.vs;
      const critContribution=style===1?.96:style===2?.43:.77;
      const topA=a.tail*left.scale/left.best,topB=c.tail*right.scale/right.best;
      const high=a.normal+Math.max(0,topA-a.normal)*critContribution;
      const peak=c.normal+Math.max(0,topB-c.normal)*critContribution;
      const heal=a.instant+c.instant+.45*(a.regen+c.regen);
      const front=a.risk-Math.min(.72*a.risk,a.protect+c.shared*1.3);
      const back=c.risk-Math.min(.72*c.risk,c.protect+a.shared*1.3);
      if(continuation){
        const next=(k:number,z:number)=>{
          const x=b.spells[k].x;
          if(!x.enduring||!z||i>>1===j>>1)return 0;
          const other=b.spells[k^1];
          const dmg=(!x.restrict||x.restrict===other.x.attr)?x.selfDamage:0;
          return other.paired*(dmg+x.selfAtk/b.active[k>>1].rateAtk+.25*x.selfCrit);
        };
        this.follow[idx]=next(i,a.active)+next(j,c.active);
      }
      this.head[idx]=a.normal;
      this.damage[idx]=a.normal+c.normal;
      this.high[idx]=high;
      this.peak[idx]=peak;
      this.first[idx]=a.bonus;
      this.bonus[idx]=a.bonus+c.bonus;
      this.loss[idx]=front+back-heal;
      this.before[idx]=idx>=300&&idx<400?front-heal:-heal;
      this.exposure[idx]=idx>=300&&idx<400?this.loss[idx]:front-heal;
      if(idx>=200){
        const mask=(1<<i)|(1<<j);
        const chance=1+(this.mixed?.33:0);
        const end=Math.max(high*chance+a.bonus,peak*chance+a.bonus+c.bonus);
        this.reserve[mask]=Math.max(this.reserve[mask],end);
      }
    }
    for(let k=1;k<1024;k++){
      let best=this.reserve[k];
      for(let x=k;x;x&=x-1){
        const v=this.reserve[k^(x&-x)];
        if(v>best)best=v;
      }
      this.reserve[k]=best;
    }
  }
  private rate(index:number){
    return index<100?1.2:index<200?1.15:index<300?1.1:index<400?1.05:1;
  }
  // Score both boundaries. Damage from a spell after the knockout is never
  // credited. A narrow miss can still be made up by ordinary damage rolls.
  private end(idx:number,hp:number,left:number,prior:number,a:number,high:number,peak:number,
    bonusA:number,bonus:number,w:number){
    let best=-1e5;
    const factor=this.rate(idx);
    const life=hp+1.4;
    if(this.continuation){
      // The two hit boundaries have different payoffs. A small chance of
      // taking the entire opponent HP bar with the first spell should not
      // be valued like a reliable full second spell.
      const spread=Math.max(.26,.026*a+.52*w);
      const highEnd=Math.max(.24,.027*peak+.62*w);
      const early=left-a;
      const excess=Math.max(0,.38*spread-early);
      const roll=Math.min(left-.08,a+spread*(1.03-this.margin*.41));
      const second=roll+peak;
      if(high+spread*1.65>=left){
        best=(prior+high+bonusA)*factor-1.9*Math.max(0,left-high)
          -1.8*Math.max(0,this.before[idx]-life);
      }
      if(early> -1.28*spread&&(second+1.48*highEnd>=left||idx>=400)){
        const risk=excess*excess/Math.max(.25,spread);
        const miss=idx>=400?0:Math.max(0,left-second);
        const total=(prior+second+bonus)*factor-1.15*excess-this.margin*2.8*risk-
          2.1*miss-1.7*Math.max(0,this.exposure[idx]-life);
        if(total>best)best=total;
      }
      return best;
    }
    if(high+w>=left){
      const score=prior+high+bonusA;
      best=score*factor-2.3*Math.max(0,left-high)-1.6*Math.max(0,this.before[idx]-life);
    }
    if(a<left+w&&(a+peak+w>=left||idx>=400)){
      const before=Math.min(left-.15,a);
      const score=prior+before+peak+bonus;
      let net=score*factor-1.45*Math.max(0,a-before)-1.6*Math.max(0,this.exposure[idx]-life);
      if(idx<400)net-=1.5*Math.max(0,left-before-peak);
      if(net>best)best=net;
    }
    return best;
  }
  private outlook(mask:number,hp:number):number{
    const bin=Math.max(1,Math.min(this.bins-1,Math.round(hp/this.scale)));
    const cell=mask*this.bins+bin;
    const known=this.table![cell];
    if(known)return known;
    const options=remaining[mask],left=bin*this.scale,prior=this.goal-left;
    const flex=this.window+(options.length>24?.86:.36);
    let best=-1e5;
    for(let i=0;i<options.length;i+=2){
      const m=options[i],child=options[i+1];
      const raw=this.end(m,10000,left,prior,this.head[m],this.high[m],this.peak[m],
        this.first[m],this.bonus[m],flex);
      const risk=this.caution*this.loss[m];
      best=Math.max(best,raw-risk);
      if(!child)continue;
      const after=left-this.damage[m];
      if(after< -flex*1.7)continue;
      const valid=Math.max(.35,after);
      const delta=(valid+this.relief)/this.scale;
      const rounded=Math.max(1,Math.round(delta));
      // Correct the damage difference introduced by binning. An early
      // KO uses the corresponding turn multiplier, with no spells after it.
      const v=this.outlook(child,valid+this.relief)+this.bonus[m]*1.03+this.relief+
        (rounded-delta)*this.scale*.6-1.57*(valid-after)-risk;
      if(v>best)best=v;
    }
    this.table![cell]=best;
    return best;
  }
  score(idx:number,next:number,left:number,hp:number,a:number,c:number,gainA:number,gainB:number,
    adjustA:number,adjustB:number,merit:number){
    const bonusA=this.first[idx]+adjustA,bonus=this.bonus[idx]+adjustA+adjustB;
    const prior=this.goal-left+merit,w=this.window,damage=a+c;
    if(idx<200){
      if(this.table&&next){
        const after=Math.max(.35,left-damage);
        const v=this.outlook(next,after+this.relief)+1.055*bonus+this.relief-
          Math.max(0,damage+.35-left)*1.56-this.caution*this.loss[idx]+
          this.follow[idx]*(idx>=100?.48:.17);
        return v;
      }
      const need=left/Math.max(.6,this.target-Math.floor(idx/100)+.05);
      return this.reserve[next]*.78+bonus+Math.min(0,damage-need*.54)*.24-
        .3*Math.max(0,damage-need*1.42)-.04*this.loss[idx];
    }
    let best=this.end(idx,hp,left,prior,a,this.high[idx]*gainA,this.peak[idx]*gainB,
      bonusA,bonus,Math.min(.65,w));
    if(idx>=400||left<=damage-w)return best;
    const after=Math.max(.18,left-damage);
    const total=prior+left-after+bonus;
    const life=hp-this.loss[idx];
    const loss=Math.max(0,damage+.18-left)*1.4+Math.max(0,-life-1)*2.1;
    const list=endings[next];
    if(idx>=300){
      for(const k of list){
        const v=this.end(k,life,after,total,this.head[k],this.high[k],this.peak[k],
          this.first[k],this.bonus[k],w)-loss;
        if(v>best)best=v;
      }
    }else{
      for(let k=0;k<list.length;k+=2){
        const m=list[k];
        const v=this.end(m,life,after,total,this.head[m],this.high[m],this.peak[m],
          this.first[m],this.bonus[m],w)-loss;
        if(v>best)best=v;
        if(this.damage[m]>=after+w*1.6)continue;
        const tail=list[k+1];
        const remain=Math.max(.26,after-this.damage[m]);
        const risk=life-this.loss[m];
        const rest=this.end(tail,risk,remain,total+after-remain+this.bonus[m],
          this.head[tail],this.high[tail],this.peak[tail],this.first[tail],this.bonus[tail],w*1.6)-
          loss-Math.max(0,.26+this.damage[m]-after)*1.4-Math.max(0,-risk-1.7)*1.5;
        if(rest>best)best=rest;
      }
    }
    return best;
  }
}
