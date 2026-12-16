// In a five-turn encounter each move in a small, unrestricted pool
// occurs once, with a uniformly selected subset occurring twice. Infer
// the next action from public counts, without a reference to either deck.
// Profiles with fixed turns, ambiguous damage values or different drawing
// rules fall back to the unconditioned encounter prior.
export interface PublicAction9 {
  slotLabel:string;
  estimatedDamage:number;
  fixedOrder?:number;
  preferFirstDuplicate?:boolean;
}
function choose(n:number,k:number){
  let x=1;
  for(let i=0;i<k;i++)x=x*(n-i)/(i+1);
  return x;
}

export class Opponent9 {
  private readonly counts:Uint8Array;
  private readonly extra:number;
  private readonly slots:string[];
  private readonly power:number[];
  private readonly single=new Float64Array(121);
  private valid=false;
  private turns=0;
  same=0;
  shared=0;
  separate=0;
  mean=0;
  constructor(actions:readonly PublicAction9[]){
    const n=actions.length;
    this.slots=actions.map(a=>a.slotLabel);
    this.power=actions.map(a=>a.estimatedDamage/1000);
    this.counts=new Uint8Array(n);
    this.extra=10-n;
    const positions=new Set(this.slots).size;
    if(n<5||n>10||positions>=4&&n<10)return;
    if(actions.some((a,i)=>a.fixedOrder||a.preferFirstDuplicate||!(a.estimatedDamage>0)||
        this.index(a.slotLabel,a.estimatedDamage)!==i))return;
    for(let zero=0;zero<=n;zero++)for(let one=0;one<=n-zero;one++){
      const twice=n-zero-one;
      const left=this.extra-twice;
      let mass=0,weighted=0;
      // A move seen once is twice as likely to have been drawn from
      // two copies as from one. A move seen twice is already exhausted.
      for(let k=Math.max(0,left-zero);k<=Math.min(left,one);k++){
        const w=choose(one,k)*choose(zero,left-k)*2**k;
        mass+=w;
        weighted+=w*k;
      }
      this.single[11*zero+one]=mass?weighted/mass:NaN;
    }
    this.valid=true;
  }
  private index(slotLabel:string,damage:number){
    for(let i=0;i<this.power.length;i++)
      if(this.slots[i]===slotLabel&&this.power[i]===damage/1000)return i;
    return -1;
  }
  played(first:string,firstDamage:number,second:string,secondDamage:number){
    if(!this.valid||this.turns<0)return;
    const a=this.index(first,firstDamage),b=this.index(second,secondDamage);
    if(a<0||b<0||++this.counts[a]>2||++this.counts[b]>2)this.turns=-1;
    else this.turns++;
  }
  predict(turn:number,slot:string,damage:number){
    if(!this.valid)return false;
    if(turn===1){this.counts.fill(0);this.turns=0;}
    if(turn!==this.turns+1||turn>5)return false;
    const known=this.index(slot,damage);
    if(known<0||this.counts[known]>=2)return false;
    let zero=0,one=0;
    for(let i=0;i<this.counts.length;i++){
      const c=this.counts[i]+Number(i===known);
      if(!c)zero++;
      if(c===1)one++;
    }
    const singly=this.single[11*zero+one];
    if(!Number.isFinite(singly))return false;
    const unseen=1+(this.extra-(this.counts.length-zero-one)-singly)/(zero||1);
    const repeat=singly/(one||1);
    let same=0,joint=0,other=0,total=0;
    for(let i=0;i<this.counts.length;i++){
      const c=this.counts[i]+Number(i===known);
      const weight=c===0?unseen:c===1?repeat:0;
      total+=weight;
      if(this.slots[i]===slot){
        same+=weight;
        joint+=weight*this.power[i];
      }else other+=weight*this.power[i];
    }
    if(Math.abs(total-(11-2*turn))>1e-6)return false;
    this.mean=(joint+other)/total;
    this.same=same/total;
    this.shared=same>1e-6?joint/same:this.mean;
    this.separate=total>same+1e-6?other/(total-same):this.mean;
    return true;
  }
}
