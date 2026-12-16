import type { Board9 } from './v9Board';
import type { Pair9 } from './v9Pair';

// Search a possible finish in the next four attacks. Reuse across cycles
// starts with a fresh, unknown hand, so the full set is only an estimate.
const suffix:number[][]=Array.from({length:1024},()=>[]);
for(let mask=0;mask<1024;mask++){
  for(let x=mask;x;x&=x-1)for(let y=mask^(x&-x);y;y&=y-1){
    suffix[mask].push((31-Math.clz32(x&-x))*10+(31-Math.clz32(y&-y)));
  }
}
export class AttackFinish9 {
  private readonly damage=new Float64Array(1000);
  private readonly head=new Float64Array(1000);
  private readonly single=new Float64Array(1000);
  private readonly both=new Float64Array(1000);
  private readonly peak=new Float64Array(1000);
  private readonly first=new Float64Array(1000);
  private readonly max=new Float64Array(10);
  private readonly useLife:boolean;
  private readonly tolerance:number;
  private readonly style:number;
  constructor(b:Board9,pairs:Pair9[],style:number){
    this.useLife=b.field.loss>1;
    this.tolerance=style===1?1.025:style===2?.988:1.005;
    this.style=style;
    for(let idx=0;idx<1000;idx++){
      const row=pairs[idx];if(!row)continue;
      const {a,c}=row;
      const l=b.spells[Math.floor((idx%100)/10)],r=b.spells[idx%10];
      const criticalBonus=style===1?.76:style===2?.15:.43;
      const da=a.normal+criticalBonus*Math.max(0,a.tail*(l.x.vs.scale/l.x.vs.best)-a.normal);
      const db=c.normal+criticalBonus*Math.max(0,c.tail*(r.x.vs.scale/r.x.vs.best)-c.normal);
      const buffs=(a.chain+c.chain)*120;
      this.first[idx]=da/Math.max(.01,a.normal);
      this.peak[idx]=db/Math.max(.01,c.normal);
      this.head[idx]=da;this.damage[idx]=da+db;
      this.single[idx]=buffs+a.combo*60+a.advantage*30;
      this.both[idx]=this.single[idx]+c.combo*60+c.advantage*30;
      const t=Math.floor(idx/100);
      this.max[t]=Math.max(this.max[t],da+db);
    }
  }
  choose(idx:number,t:number,next:number,left:number,da:number,db:number,altA:number,altB:number,deltaA:number,deltaB:number,
    q:number,hp:number,danger:number){
    const hitting=this.tolerance;
    const a=da*this.first[idx],d=a+db*this.peak[idx],penalty=this.useLife?Math.max(0,danger-hp):0;
    const merit=this.single[idx]+deltaA*30;
    const score=this.both[idx]+(deltaA+deltaB)*30;
    if(a*hitting>=left||a*.42+altA*.58>=left){
      const deficit=Math.max(0,left-a);
      return 200+(merit+a*4.8)/125+.023*q-deficit*.26-(t%2?penalty*.19:0);
    }
    if(d*hitting>=left||d*.5+(altA+altB)*.5>=left){
      const deficit=Math.max(0,left-d);
      return 160+(score+d*4.8)/125+.023*q-deficit*.24-penalty*(t%2?.23:.08);
    }
    if(t===9)return q*.12+(score+d*4.8)/125-penalty*.18;
    if(this.useLife||d+this.max[t+1]<left-3||!next)return q;
    const offset=(t+1)*100;
    let best=-Infinity;
    for(const code of suffix[next]){
      const idx2=offset+code;
      const x=d+this.head[idx2],y=d+this.damage[idx2];
      if(x*hitting>=left){
        best=Math.max(best,120+(score+this.single[idx2]+x*4.8)/130-Math.max(0,left-x)*.33);
      }else if(y*hitting>=left){
        best=Math.max(best,80+(score+this.both[idx2]+y*4.8)/130-Math.max(0,left-y)*.33);
      }
    }
    return best===-Infinity?q:best+q*(this.style===2?.22:.049);
  }
}
