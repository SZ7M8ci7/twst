import type {PublicAction9} from './v9Opponent';

interface Announced9 extends PublicAction9 {
  element?:string;
}
const elements=['火','木','水','無'];
const tables=new Map<string,Float64Array>();

// One move per opponent is mandatory, the others are sampled uniformly
// without replacement. For an unordered selection S of ten actions there
// are product_i |S intersect slot_i| ways to choose the mandatory moves.
// Sum the masses over supersets of each public observation. No RNG and
// no realization of a hidden move is passed to this calculation.
function likelihood(masks:number[],n:number){
  const key=masks.join()+':'+n;
  const cached=tables.get(key);
  if(cached)return cached;
  const a=new Float64Array(1<<n),size=new Uint8Array(1<<n);
  for(let i=1;i<a.length;i++){
    size[i]=size[i&(i-1)]+1;
    if(size[i]!==10)continue;
    let m=1;
    for(const positions of masks)m*=size[positions&i];
    a[i]=m;
  }
  for(let j=1;j<a.length;j*=2)for(let k=0;k<a.length;k+=2*j)
    for(let i=k;i<k+j;i++)a[i]+=a[i+j];
  if(tables.size>=12)tables.delete(tables.keys().next().value!);
  tables.set(key,a);
  return a;
}

export class Reserve9 {
  private readonly slots:string[];
  private readonly element:number[];
  private readonly power:number[];
  private readonly mass?:Float64Array;
  private used=0;
  private shuffled=0;
  private steps=0;
  readonly probability=new Float64Array(4);
  readonly damage=new Float64Array(4);
  constructor(actions:readonly Announced9[]){
    this.slots=actions.map(a=>a.slotLabel);
    this.element=actions.map(a=>elements.indexOf(a.element??''));
    this.power=actions.map(a=>a.estimatedDamage);
    const unique=[...new Set(this.slots)];
    if(unique.length<4||unique.length>10||actions.length<10||actions.length>15)return;
    if(actions.some((a,i)=>this.element[i]<0||a.fixedOrder||a.preferFirstDuplicate||
        !(a.estimatedDamage>0)||this.find(a.slotLabel,a.estimatedDamage)!==i))return;
    const masks=unique.map(s=>this.slots.reduce((bits,l,i)=>bits|(l===s?1<<i:0),0));
    this.mass=likelihood(masks,actions.length);
  }
  private find(slot:string,power:number){
    for(let i=0;i<this.slots.length;i++)if(this.slots[i]===slot&&this.power[i]===power)return i;
    return -1;
  }
  played(turn:number,a:string,first:number,b:string,second:number){
    if(!this.mass||this.steps<0)return;
    const i=this.find(a,first),j=this.find(b,second);
    const mask=(1<<i)|(1<<j);
    const late=turn>5;
    if(turn!==this.steps+1||i<0||j<0||i===j||((late?this.shuffled:this.used)&mask)||
      late&&(mask&this.used)!==mask){
      this.steps=-1;return;
    }
    if(late)this.shuffled|=mask;
    else this.used|=mask;
    this.steps++;
  }
  // Supply probabilities and conditional mean damage for each public
  // element. In the second half all ten earlier attacks are public.
  predict(turn:number,slot:string,power:number){
    const mass=this.mass;
    if(!mass)return false;
    if(turn===1){this.used=this.shuffled=this.steps=0;}
    if(turn!==this.steps+1||turn>10)return false;
    const i=this.find(slot,power),late=turn>5;
    if(i<0||late&&!(this.used&(1<<i)))return false;
    const prior=late?this.shuffled:this.used;
    if(prior&(1<<i))return false;
    const fixed=prior|(1<<i);
    const w=this.probability,d=this.damage;
    w.fill(0);d.fill(0);
    let total=0;
    for(let j=0;j<this.slots.length;j++){
      const bit=1<<j;
      if((fixed&bit)||late&&!(this.used&bit))continue;
      const count=late?1:mass[fixed|bit];
      w[this.element[j]]+=count;
      d[this.element[j]]+=this.power[j]*count;
      total+=count;
    }
    if(!total)return false;
    for(let z=0;z<4;z++)if(w[z]){
      d[z]/=w[z]*1000;
      w[z]/=total;
    }
    return true;
  }
}
