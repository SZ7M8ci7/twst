import type { Board9 } from './v9Board';
import type { Pair9 } from './v9Pair';

// A frontier for ordinary attack exams. Any unplayed pair may be part
// of a future hand. For each number of attacks, retain both the highest
// damage and the highest scoring sequence. Only the current pair is
// chosen and must be in the displayed hand.
const count=new Uint8Array(1024);
const moves:number[][]=Array.from({length:1024},()=>[]);
for(let k=1;k<1024;k++){
  count[k]=count[k>>1]+(k&1);
  if(count[k]%2)continue;
  for(let x=k;x;x&=x-1)for(let y=k^(x&-x);y;y&=y-1)
    moves[k].push(10*(31-Math.clz32(x&-x))+(31-Math.clz32(y&-y)),k^(x&-x)^(y&-y));
}
const base=11*1024;
export class Volley9 {
  private readonly damage=new Float32Array(base*2);
  private readonly tie=new Float32Array(base*2);
  private readonly score=new Float32Array(base*2);
  private readonly slack=new Float32Array(base*2);
  private readonly setup=new Float32Array(1000);
  private readonly first=new Float32Array(1000);
  private readonly second=new Float32Array(1000);
  private readonly peak=new Float32Array(1000);
  private readonly head=new Float32Array(1000);
  private readonly penalty:number;
  private readonly starts:{power:number;score:number}[][]=[[],[],[]];
  private readonly carry=new Float32Array(1000);
  private readonly carry2=new Float32Array(1000);
  private readonly boost=new Float32Array(10);
  private readonly refresh=new Float32Array(1000);
  private readonly bridge=new Float32Array(1000);
  constructor(private readonly b:Board9,pairs:Pair9[],private readonly sharp:boolean,private readonly precise=false,
      private readonly continuation=false){
    this.penalty=642+2.0424*b.field.goal;
    const {damage,tie,score,slack}=this;
    for(let t=0;t<10;t++)for(let p=0;p<100;p++){
      const idx=t*100+p;
      const row=pairs[idx];if(!row)continue;
      const {a,c}=row;
      const potential=this.precise?(sharp?.54:.19):sharp?.63:.24;
      this.head[idx]=1+potential*Math.max(0,a.tail/Math.max(.2,a.normal)-1);
      this.peak[idx]=1+potential*Math.max(0,c.tail/Math.max(.2,c.normal)-1);
      this.first[idx]=120*(a.chain+c.chain+1)+60*a.combo+30*a.advantage;
      this.second[idx]=this.first[idx]+120+60*c.combo+30*c.advantage;
      this.setup[idx]=(a.active+c.active)*(t===3?44:t===4?82:22);
      if(this.precise){
        const i=Math.floor(p/10),j=p%10;
        // A lasting boost can affect the other equipped spell and possibly
        // the first hand following a reshuffle. Avoid counting this turn's
        // pair twice. A bonus on the final unused spell has no such value.
        const left=b.spells[i].x,right=b.spells[j].x;
        const link=(k:number,own:number,other:number,ally:boolean)=>{
          const x=b.spells[k].x;
          if(x.durable<2)return 0;
          const spell=b.spells[own^1];
          const damage=(!x.restrict||x.restrict===spell.x.attr)?
            ally?x.shareDamage:x.selfDamage:0;
          const strength=ally?x.shareAtk:x.selfAtk;
          const crit=ally?x.shareCrit:x.selfCrit;
          const allyPower=(damage+strength/b.active[own>>1].rateAtk+.24*crit)*spell.paired;
          return (own>>1)===(other>>1)?0:allyPower*Math.min(1,(x.durable-1)/2);
        };
        this.carry[idx]=link(i,i,j,false)+link(j,i,j,true);
        this.carry2[idx]=link(j,j,i,false)+link(i,j,i,true);
        if(t===5){
          const x=a.normal*this.head[idx],y=x+c.normal*this.peak[idx];
          this.starts[1].push({power:x,score:this.first[idx]+4.8*x});
          this.starts[2].push({power:y,score:this.second[idx]+4.8*y});
        }
        if(t<5){
          for(const s of [left,right])if(s.durable+t>5)
            this.refresh[idx]=Math.max(this.refresh[idx],s.durable+t-5);
          if(this.continuation&&this.refresh[idx]){
            for(const [spell,source] of [[i,left],[j,right]] as const){
              const n=source.durable+t-5;
              if(n<=0)continue;
              const mate=b.spells[spell^1],own=b.spells[spell];
              const best=Math.max(mate.paired,own.paired);
              const strength=source.selfAtk/b.active[spell>>1].rateAtk;
              const damage=source.restrict&&mate.x.attr!==source.restrict?0:source.selfDamage;
              this.bridge[idx]+=best*(strength+damage+.25*source.selfCrit)*(n===1?.72:1.04);
            }
          }
        }
      }
    }
    for(const rows of this.starts){
      rows.sort((a,b)=>b.power-a.power);
      let count=0,last=-1;
      for(const row of rows)if(row.score>last){
        rows[count++]=row;
        last=row.score;
      }
      rows.length=count;
    }
    for(let block=0;block<=1;block++){
      const start=block*base;
      for(let mask=1;mask<1024;mask++){
        const actions=moves[mask];
        if(!actions.length)continue;
        const at=start+mask*11;
        const turn=(5+block*5-count[mask]/2)*100;
        for(let j=0;j<actions.length;j+=2){
          const idx=turn+actions[j],next=start+actions[j+1]*11;
          const {a,c}=pairs[idx];
          const left=a.normal*this.head[idx],both=left+c.normal*this.peak[idx];
          const one=this.first[idx],two=this.second[idx];
          const first=Math.floor((idx%100)/10),second=idx%10;
          const remains=actions[j+1];
          const kept=this.continuation?((remains&(1<<(first^1))?this.carry[idx]:0)+
            (remains&(1<<(second^1))?this.carry2[idx]:0))*(sharp?.94:.80):0;
          for(let k=1;k<=count[mask];k++){
            const here=at+k;
            const child=next+k-2;
            const bonus=k===1?one:two;
            const hit=k===1?left:k===2?both:both+kept*Math.min(1,(k-2)/(count[mask]-2));
            const reach=hit+(k>2?damage[child]:0);
            const points=bonus+4.8*hit;
            const tentative=points+(k>2?tie[child]:0);
            if(reach>damage[here]+.0001||reach>=damage[here]-.0001&&tentative>tie[here]){
              damage[here]=reach;tie[here]=tentative;
            }
            const max=points+(k>2?score[child]:0);
            if(max>score[here]){
              score[here]=max;slack[here]=hit+(k>2?slack[child]:0);
            }
          }
        }
      }
    }
  }
  private reached(left:number,energy:number,points:number,n:number){
    const margin=energy-left;
    const radius=(this.sharp?1.86:1.05)*Math.max(.54,.02*energy/Math.sqrt(n));
    if(margin < -radius)return -1e8;
    return points-n*this.penalty-92*Math.max(0,.21-margin/radius);
  }
  observe(mask:number,rates?:Float64Array){
    if(!this.precise||!rates)return;
    for(let x=mask;x;x&=x-1){
      const k=31-Math.clz32(x&-x),p=k*7,a=this.b.active[k>>1],s=this.b.spells[k];
      const c=Math.max(0,(rates[p]-a.atk*a.rateAtk)/Math.max(.01,rates[p]));
      this.boost[k]=(c+Math.max(0,rates[p+1]-s.dmg)+.25*Math.max(0,rates[p+2]-a.crit))*s.paired;
    }
  }
  private margin(need:number,total:number,points:number,casts:number,uncertain:number){
    const sd=Math.max(.24,.0227*total/Math.sqrt(casts)+uncertain);
    const deficit=(need-total)/sd;
    if(deficit>4.7)return -1e7;
    const loss=deficit< -1.5?0:deficit<0?3.7*(1.5+deficit)**2:
      8.325+deficit*(this.sharp?15:36)+deficit*deficit*(this.sharp?22:51);
    return points-casts*this.penalty-loss;
  }
  private plan(idx:number,t:number,next:number,left:number,da:number,db:number,q:number,rates?:Float64Array){
    const front=da*this.head[idx],both=front+db*this.peak[idx];
    const points=this.second[idx]+4.8*both;
    const bonus=this.first[idx]+4.8*front;
    const spreadA=2.3*(this.head[idx]-1),spreadB=spreadA+2*(this.peak[idx]-1);
    let best=this.margin(left,front,bonus,1,spreadA);
    if(front>left*1.055)return best+.25*q;
    best=Math.max(best,this.margin(left,both,points,2,spreadB));
    if(both>left*1.075)return best+.38*q;
    const {damage,tie,score,slack}=this;
    const at=(t>=5?base:0)+11*next;
    const n=count[next];
    const i=Math.floor(idx%100/10),j=idx%10;
    let carried=0;
    if(rates)for(let x=next;x;x&=x-1)carried+=this.boost[31-Math.clz32(x&-x)];
    const active=(next&(1<<(i^1))?this.carry[idx]:0)+(next&(1<<(j^1))?this.carry2[idx]:0);
    const forward=this.continuation?(this.sharp?.94:.8)*active+carried*(n<=2?.89:.37):
      (this.sharp?.86:.56)*active+carried*(n<4?.54:.25);
    const premium=this.continuation?this.bridge[idx]*(this.sharp?1:.7):
      this.refresh[idx]*this.setup[idx]/(t<4?30:49);
    const total=both+forward,earned=points+4.8*forward;
    const sigma=spreadB+Math.min(2,forward*.13);
    for(let k=1;k<=n;k++){
      const a=this.margin(left,total+damage[at+k],earned+tie[at+k],k+2,sigma);
      const b=this.margin(left,total+slack[at+k],earned+score[at+k],k+2,sigma);
      best=Math.max(best,a,b);
      if(best> -(k+2)*this.penalty&&total+damage[at+k]>left*1.055)break;
    }
    const energy=total+damage[at+n],done=earned+tie[at+n];
    if(t<5&&energy<=left*1.055){
      const reset=base+11*1023;
      for(let k=1;k<=10;k++){
        const casts=k+n+2;
        const earned=done+4.8*premium;
        const need=left-energy-premium;
        const spread=sigma+.65+.35*k;
        if(k<3){
          for(const row of this.starts[k]){
            if(row.power<need-9)break;
            best=Math.max(best,this.margin(need,row.power,earned+row.score,casts,spread));
          }
        }else{
          best=Math.max(best,this.margin(need,damage[reset+k],earned+tie[reset+k],casts,spread),
            this.margin(need,slack[reset+k],earned+score[reset+k],casts,spread));
        }
        if(damage[reset+k]>need+6)break;
      }
    }
    if(best< -1e6)best=done-(2+n+(t<5?10:0))*this.penalty-120*Math.max(0,left-energy);
    if(this.continuation){
      // If the first cycle cannot finish, compare full rotations. Do not
      // spend a high-power pair in isolation for a marginal opening score.
      // A durable boost across the reshuffle has value only if still active.
      if(t<5&&energy+Math.max(3,.019*energy)<left){
        return best+(this.sharp?2.4:1.15)*(energy-left)+2.4*premium+.3*q;
      }
      return best+q*(t<3?.62:.17);
    }
    return best+(t%5<3?(this.sharp?3.2:1.25):.82)*q;
  }
  choose(idx:number,t:number,next:number,left:number,da:number,db:number,q:number,rates?:Float64Array){
    if(this.precise)return this.plan(idx,t,next,left,da,db,q,rates);
    const front=da*this.head[idx],both=front+db*this.peak[idx];
    const quality=this.reached(left,front,this.first[idx]+4.8*front,1);
    if(quality>-1e8)return quality+q*.9;
    const points=this.second[idx]+4.8*both;
    const end=this.reached(left,both,points,2);
    if(end>-1e8)return end+q*.9;
    const {damage,tie,score,slack}=this;
    const at=(t>=5?base:0)+11*next;
    const n=count[next];
    const setup=this.setup[idx];
    const prior=t%5<3?(this.sharp?8:15):3;
    for(let k=1;k<=n;k++){
      const high=this.reached(left,both+damage[at+k],points+tie[at+k],k+2);
      if(high<=-1e8)continue;
      const bonus=this.reached(left,both+slack[at+k],points+score[at+k],k+2);
      return Math.max(high,bonus)+q*prior+setup;
    }
    const total=both+damage[at+n],earned=points+tie[at+n];
    if(t>=5)return earned-(2+n)*this.penalty+q*prior+setup-125*Math.max(0,left-total);
    const reset=base+11*1023;
    for(let k=1;k<=10;k++){
      const high=this.reached(left,total+damage[reset+k],earned+tie[reset+k],k+n+2);
      if(high<=-1e8)continue;
      const bonus=this.reached(left,total+slack[reset+k],earned+score[reset+k],k+n+2);
      return Math.max(high,bonus)+q*prior+setup;
    }
    return earned-(12+n)*this.penalty+q*prior+setup-120*Math.max(0,left-total-damage[reset+10]);
  }
}
