import { edge9,type Board9 } from './v9Board';
import { Reserve9 } from './v9Reserve';
import type { Pair9 } from './v9Pair';
import type { History9 } from './v9Forecast';

const attributes=['火','木','水','無'];
const phase=11*1024;
const count=new Uint8Array(1024);
const pairsLeft:number[][]=Array.from({length:1024},()=>[]);
for(let k=1;k<1024;k++){
  count[k]=count[k>>1]+(k&1);
  if(count[k]%2)continue;
  for(let x=k;x;x&=x-1)for(let y=k^(x&-x);y;y&=y-1){
    pairsLeft[k].push(10*(31-Math.clz32(x&-x))+(31-Math.clz32(y&-y)),k^(x&-x)^(y&-y));
  }
}
const owner=(s:number)=>s>>1;
const bound=(x:number,a:number,b:number)=>x<a?a:x>b?b:x;
const loss=(z:number)=>{
  // Smooth utility near either a survival or a damage boundary. Saturate
  // above the boundary but sharply penalize two simultaneous long shots.
  if(z>=0)return .65/(1+1.12*z+z*z*.6);
  return .65-z*.7+z*z*.38;
};

// A full rotation has ten attacks, but a short-lived team may not get to
// use them. Compare legal pairs against both HP bars, accounting for the
// order on the last hit. The only revealed enemy slot is the announced one.
// The second slot is marginalized over the public remaining element counts.
export class Mixed9 {
  readonly incomingRate=new Float64Array(5);
  cleared=0;
  remainingHeal=0;
  private readonly attack=new Float32Array(phase*2);
  private readonly cost=new Float32Array(phase*2);
  private readonly pay=new Float32Array(phase*2);
  private readonly lead=new Float32Array(1000);
  private readonly both=new Float32Array(1000);
  private readonly early=new Float32Array(1000);
  private readonly late=new Float32Array(1000);
  private readonly restore=new Float32Array(1000);
  private readonly edge=new Int8Array(40);
  private readonly mult=new Float64Array(40);
  private readonly risks=new Float64Array(4);
  private readonly options=new Float64Array(4);
  reserve?:Reserve9;
  conditioned=false;
  register(actions:ConstructorParameters<typeof Reserve9>[0]){
    if(this.continuation)this.reserve=new Reserve9(actions);
  }
  observe(turn:number,slot:string,damage:number){
    this.conditioned=this.reserve?.predict(turn,slot,damage)??false;
  }
  private readonly penalty:number;
  private readonly temp:number;
  private readonly powerByElement=new Float32Array(4096);
  private readonly countByElement=new Float32Array(4096);
  private readonly support=new Float32Array(1000);
  constructor(private readonly b:Board9,private readonly pairs:Pair9[],private readonly speed:boolean,
      private readonly continuation=false){
    const {field}=b;
    this.penalty=642+field.goal*2.0424;
    this.temp=continuation?(speed?435:1090):speed?545:860;
    this.incomingRate.fill(1);
    this.risks.set(field.elementLoss);
    for(let i=0;i<10;i++)for(let j=0;j<4;j++){
      const x=b.spells[i].x;
      const affinity=this.edge[i*4+j]=edge9(x.attr,attributes[j]);
      this.mult[i*4+j]=(1+affinity*.5)/x.vs.scale;
    }
    // On a mixed test, removing a water action changes both the damage
    // and the incoming exposure of an unspent wood spell. Store the four
    // changes per set before the battle, independently of the next hand.
    if(continuation){
      for(let mask=1;mask<1024;mask++){
        const bit=mask&-mask,i=31-Math.clz32(bit);
        const x=b.spells[i],power=x.plain/Math.max(.5,x.x.vs.scale);
        for(let z=0;z<4;z++){
          const delta=this.edge[4*i+z]-x.x.vs.good+x.x.vs.bad;
          this.powerByElement[mask*4+z]=this.powerByElement[(mask^bit)*4+z]+delta*power*.5;
          this.countByElement[mask*4+z]=this.countByElement[(mask^bit)*4+z]-delta*.5;
        }
      }
    }
    for(let k=0;k<1000;k++){
      const row=pairs[k];
      if(!row)continue;
      const {a,c}=row;
      const i=Math.floor(k%100/10),j=k%10;
      const boost=(a.chain+c.chain)*120;
      this.lead[k]=boost+120+60*a.combo;
      this.both[k]=this.lead[k]+120+60*c.combo;
      this.early[k]=bound(1-(a.protect+1.55*c.shared)/Math.max(.05,a.risk),.08,1);
      this.late[k]=bound(1-(c.protect+1.55*a.shared)/Math.max(.05,c.risk),.08,1);
      const regen=(v:number,clear:boolean)=>{
        const who=b.active[owner(v)];
        return clear||who.freeze<=Math.floor(k/100)?b.spells[v].regen:0;
      };
      this.restore[k]=regen(i,a.cured)+regen(j,c.cured);
      if(continuation){
        const left=b.spells[i].x,right=b.spells[j].x;
        const early=Math.max(0,5-Math.floor(k/100));
        const cured=Number(left.clear>0)+Number(right.clear>0)+Number(left.clear>1||right.clear>1);
        this.support[k]=early*(cured*19+21*(left.carry+right.carry))+
          Math.min(1,early)*31*(a.active+c.active);
      }
    }
    this.build();
  }
  private build(){
    const {attack,cost,pay,pairs}=this;
    const weight=this.continuation?(this.speed?.18:1.14):this.speed?.38:.72;
    // Prefix values for every remaining set and possible number of attacks.
    // They are estimates, never scores shown to the player.
    for(let cycle=0;cycle<=1;cycle++){
      for(let mask=3;mask<1024;mask++){
        const next=pairsLeft[mask];
        if(!next.length)continue;
        const t=5+5*cycle-count[mask]/2,first=t<5&&t%2===0;
        const offset=cycle*phase+11*mask;
        for(let pos=0;pos<next.length;pos+=2){
          const idx=t*100+next[pos],child=cycle*phase+11*next[pos+1];
          const {a,c}=pairs[idx];
          const left=this.early[idx]*a.risk,right=this.late[idx]*c.risk;
          const heal=a.instant+c.instant;
          const r1=(first?0:left)-heal;
          const r2=left+(first?0:right)-heal;
          const full=left+right-heal-.81*this.restore[idx];
          const x1=this.lead[idx]+30*a.advantage;
          const x2=this.both[idx]+30*(a.advantage+c.advantage);
          const hit=a.normal*(1.045+.05*(a.advantage>=0?1:0));
          const sum=hit+c.normal*1.078;
          for(let n=1;n<=count[mask];n++){
            const at=offset+n;
            const power=n===1?hit:n===2?sum:sum+attack[child+n-2];
            const risk=n===1?r1:n===2?r2:full+cost[child+n-2];
            const bonus=n===1?x1:n===2?x2:x2+pay[child+n-2];
            if(!pos||power-weight*risk+.009*bonus>attack[at]-weight*cost[at]+.009*pay[at]){
              attack[at]=power;cost[at]=risk;pay[at]=bonus;
            }
          }
        }
      }
    }
  }
  private outlook(base:number,n:number,target:number,life:number){
    const {attack,cost,pay,temp,penalty}=this;
    let best=-1e8;
    let prefix=base,limit=n;
    for(let block=0;block<2;block++){
      for(let k=1;k<=limit;k++){
        const slot=prefix+k;
        const p=attack[slot]-(block?Math.min(5,k)*1.32:0);
        const sigma=1+4.85*Math.sqrt(k);
        const reach=(p-target)/sigma;
        const alive=(life-cost[slot])/(1+3.2*Math.sqrt(k));
        const v=pay[slot]-k*penalty+4.8*p-temp*(loss(reach)+loss(alive));
        if(block===1){
          const full=base+n;
          const value=v+pay[full]-penalty*n+attack[full]*4.8;
          if(value>best)best=value;
        }else if(v>best)best=v;
        if(reach>1.1)break;
      }
      if(base>=phase||block||target<=attack[base+n]||life<cost[base+n]-10)break;
      target-=attack[base+n];
      life-=cost[base+n];
      prefix=phase+11*1023;
      limit=10;
    }
    return best;
  }
  choose(idx:number,t:number,next:number,left:number,hp:number,missing:number,liveA:number,liveB:number,
    known:number,pressure:number,h:History9,q:number,unlocked=0){
    const i=Math.floor((idx%100)/10),j=idx%10;
    const {a,c}=this.pairs[idx];
    const first=t<5&&t%2===0;
    const heal=Math.min(missing,a.instant+c.instant);
    const life=hp+heal;
    const posterior=this.conditioned?this.reserve:undefined;
    const weight=posterior?.probability??h.probability;
    const values=this.options;
    let best=-1e9;
    const ix=(t>=5?phase:0)+11*next;
    const forward=t%2===0;
    const shown=this.b.field.loss*pressure;
    const aa=this.early[idx]*this.incomingRate[owner(i)];
    const bb=this.late[idx]*this.incomingRate[owner(j)];
    const gain=this.restore[idx]*.36+this.remainingHeal;
    let sumPower=0,sumCost=0;
    const n=count[next];
    const pool=(t<5&&!posterior?Math.max(this.b.field.elements9.length,10):10)-2*(t%5)-1;
    const scaleUnknown=this.b.field.loss/Math.max(.1,this.b.field.meanHit);
    if(this.continuation&&n){
      for(let z=0;z<4;z++){
        sumPower+=weight[z]*this.powerByElement[next*4+z];
        sumCost+=weight[z]*this.countByElement[next*4+z];
      }
    }
    for(let z=0;z<4;z++){
      if(!weight[z])continue;
      const l=forward?known:z,r=forward?z:known;
      const da=liveA*this.mult[4*i+l],db=liveB*this.mult[4*j+r];
      const al=this.edge[4*i+l],ar=this.edge[4*j+r];
      const unknown=posterior?posterior.damage[z]*scaleUnknown:this.risks[z];
      const x=aa*(forward?shown:unknown)*(1-al*.5);
      const y=bb*(forward?unknown:shown)*(1-ar*.5);
      const a1=life-(first?0:x),a2=life-x-(first?0:y);
      const v1=this.lead[idx]-this.penalty+30*al+4.8*da-this.temp*(
        loss((da-left)/(.2+.034*da))+loss(a1/(.42+.105*x)));
      const d=da+db;
      const points=this.both[idx]-2*this.penalty+30*(al+ar)+4.8*d;
      let v=v1;
      if(da<left*1.07){
        const v2=points-this.temp*(loss((d-left)/(.35+.028*d))+loss(a2/(.7+.13*(x+y))));
        v=Math.max(v,v2);
        if(t<9&&d<left*1.04){
          const future=life-x-y;
          let expected=0,drain=0;
          if(this.continuation&&n&&pool>1){
            const strength=(n>4?.54:n>2?.73:.91)/(pool-1);
            expected=(pool*sumPower-this.powerByElement[next*4+z])*strength;
            drain=(pool*sumCost-this.countByElement[next*4+z])*strength*this.b.field.loss;
          }
          const rest=this.outlook(ix,n,left-d-expected,future+gain-drain);
          v=Math.max(v,points+rest-this.temp*loss(future/(.68+.15*(x+y))));
        }
      }
      values[z]=v;
      if(v>best)best=v;
    }
    const scale=this.continuation?(this.speed?290:1120):this.speed?465:840;
    let aggregate=0;
    for(let z=0;z<4;z++)if(weight[z])aggregate+=weight[z]*Math.exp((values[z]-best)/scale);
    return best+scale*Math.log(Math.max(1e-12,aggregate))+q*(this.speed?24:54)+
      (this.continuation?this.support[idx]+120*unlocked:0);
  }
}
export function indexOfElement9(name?:string){return name?attributes.indexOf(name):-1;}
