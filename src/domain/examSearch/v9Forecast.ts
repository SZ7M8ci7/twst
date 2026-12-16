import { type Board9 } from './v9Board';
import type { Pair9 } from './v9Pair';

type Hit=Pair9['a'];
// The seven public rates per spell are attack, additive damage, critical
// probability, attack down, damage down, opposing reduction and nullification.
// Recompute the pair on the current turn without rerolling any random effect.
export function forecast9(status:Float64Array,index:number,spell:Hit,clear=spell.cured) {
  const k=index*7;
  if(status[k+6])return 0;
  const power=Math.max(0,status[k]+spell.powerUp-(clear?0:status[k+3]));
  const coefficient=Math.max(0,spell.coefficient+status[k+1]-(clear?0:status[k+4])-status[k+5]);
  const crit=Math.min(1,status[k+2]+spell.critUp);
  return power*coefficient*spell.multiplier*(1+.25*crit);
}


// An announced action may change an attack in this turn. Store rates, not
// a reference to the opponent's deck. Effects on another, unannounced slot
// are unknown, except for actions explicitly affecting both targets.
export interface Reaction9 {
  attack:number;damage:number;guard:number;heal:number;
  together:boolean;attribute?:string;
}
export function reacted9(b:Board9,status:Float64Array|undefined,i:number,cast:Hit,
    rates:Reaction9,same:boolean,announced:boolean,beforeSecond:boolean){
  const guard=announced||rates.together?rates.guard:0;
  const hit=(announced||same||rates.together)&&!beforeSecond&&(!rates.attribute||rates.attribute===cast.attr);
  const down=hit?rates.attack:0,drop=hit?rates.damage:0;
  if(!(guard||down||drop))return status?forecast9(status,i,cast):cast.normal;
  const who=b.active[i>>1],at=i*7;
  if(status?.[at+6])return 0;
  const strength=(status?status[at]:who.atk*who.rateAtk)+cast.powerUp;
  const power=Math.max(0,strength-(status&&!cast.cured?status[at+3]:0)-down*who.atk);
  const base=(status?status[at+1]:b.spells[i].dmg)+cast.coefficient;
  const ratio=Math.max(0,base-(status&&!cast.cured?status[at+4]:0)-(status?status[at+5]:0)-drop-guard);
  const crit=Math.min(1,(status?status[at+2]:who.crit)+cast.critUp);
  return power*ratio*cast.multiplier*(1+.25*crit);
}

const index9:Record<string,number>={火:0,木:1,水:2,無:3};

// Keep only the attributes of completed enemy actions. In the second
// cycle the enemy reshuffles the same ten actions. In the first cycle we
// estimate frequencies conservatively from the public action pool.
export class History9 {
  private readonly pool=new Float64Array(4);
  private readonly seen=new Float64Array(4);
  private readonly again=new Float64Array(4);
  private readonly weight=new Float64Array(4);
  readonly probability=new Float64Array(4);
  private readonly edges=new Float64Array(4);
  private readonly upper=new Float64Array(4);
  private readonly unique:boolean;
  constructor(b:Board9){
    const elements=b.field.elements9;
    for(const x of elements)this.pool[index9[x]??3]++;
    this.unique=elements.length>=10;
  }
  played(turn:number,first:string,second:string){
    const h=turn<=5?this.seen:this.again;
    h[index9[first]??3]++;
    h[index9[second]??3]++;
  }
  start(turn:number,known?:string){
    const {seen,pool,again,weight,edges,upper}=this;
    if(turn===1){seen.fill(0);again.fill(0);}
    const k=known?index9[known]:-1;
    let count=0;
    for(let i=0;i<4;i++){
      const announced=Number(k===i);
      const remain=turn>5?seen[i]-again[i]-announced:
        this.unique?pool[i]-seen[i]-announced:Math.max(0,pool[i]-seen[i]-announced)+.4*pool[i];
      count+=weight[i]=Math.max(0,remain);
    }
    if(!count){weight.set(pool);count=weight[0]+weight[1]+weight[2]+weight[3]||1;}
    for(let i=0;i<4;i++)this.probability[i]=weight[i]/count;
    for(let i=0;i<3;i++){
      const good=weight[(i+1)%3],bad=weight[(i+2)%3];
      edges[i]=(good-bad)/count;
      upper[i]=good?1.5:bad===count?.5:1;
    }
    upper[3]=1;
  }
  edge(attr:string){return this.edges[index9[attr]??3];}
  high(attr:string){return this.upper[index9[attr]??3];}
}
