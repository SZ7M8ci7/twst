import type {Board9} from './v9Board';
import type {Pair9} from './v9Pair';
import {Opponent9,type PublicAction9} from './v9Opponent';

// Two enemy actions may come from one opponent. In that case a single-target
// debuff on either action also weakens the other hit. Marginalize that event
// instead of treating the identity or strength of a hidden hit as known.
type Hit=Pair9['a'];
const cap=(x:number)=>Math.max(0,Math.min(1,x));
const factor=(x:Hit)=>x.risk>0?x.cost/x.risk:0;
export class Exposure9 {
  private readonly same:number;
  opponent?:Opponent9;
  private predicted=false;
  register(pool:readonly PublicAction9[]){
    this.opponent=new Opponent9(pool);
  }
  observe(turn:number,slot:string,damage:number){
    this.predicted=this.opponent?.predict(turn,slot,damage)??false;
  }
  private readonly mean:number;
  private readonly uncertain:number;
  private readonly scale:Float64Array;
  private readonly announced:Float64Array;
  private readonly discounted:Float64Array;
  private readonly residual:Float64Array;
  private readonly hits:Float64Array;
  // Filled by the simulator at each decision, exclusively from visible
  // modifiers and the one attack that is disclosed before the turn.
  readonly armor=new Float64Array(5);
  readonly vulnerable=new Float64Array(5);
  readonly evasion=new Float64Array(5);
  power=0;
  attack=1;
  coefficient=1;
  activeAttack=0;
  activeDamage=0;
  constructor(readonly b:Board9,readonly tail:boolean){
    this.same=1/Math.max(1,b.field.positions);
    this.mean=b.field.meanHit;
    this.uncertain=tail?.62:.82;
    this.scale=new Float64Array(10);
    this.announced=new Float64Array(100);
    this.discounted=new Float64Array(100);
    this.residual=new Float64Array(100);
    this.hits=new Float64Array(100);
    for(let i=0;i<10;i++){
      const x=b.spells[i].x;
      this.scale[i]=1-.5*(x.vs.good-x.vs.bad);
      for(let j=0;j<10;j++){
        const y=b.spells[j].x,ix=i*10+j;
        const against=x.weaken+y.linkedAttack,drop=x.reduce+y.linkedDamage;
        this.announced[ix]=against;
        this.discounted[ix]=drop;
        this.residual[ix]=against+y.weaken-y.linkedAttack;
        this.hits[ix]=drop+y.reduce-y.linkedDamage;
      }
    }
  }
  cost(i:number,j:number,spell:Hit,partner:Hit,known:boolean,cleared:number){
    const ix=i*10+j,who=i>>1;
    const x=this.b.spells[i].x;
    const clean=cleared&(1<<who);
    const hit=(clean?0:this.vulnerable[who])-this.armor[who];
    const exposed=1-this.evasion[who];
    const external=1-cap(((x.weaken||x.reduce?0:spell.protect)+partner.shared)/Math.max(.1,spell.risk));
    const up=known?this.attack:1.08,coef=known?this.coefficient:1;
    const separate=Math.max(0,up-this.announced[ix])*Math.max(0,coef+hit-this.discounted[ix]);
    const together=Math.max(0,up+(known?0:this.activeAttack)-this.residual[ix])*
      Math.max(0,coef+hit+(known?0:this.activeDamage)-this.hits[ix]);
    const opponent=this.predicted?this.opponent:undefined;
    const same=opponent?.same??this.same;
    const prior=this.tail&&!known?same+.22*same*(1-same):same;
    const one=known?this.power:(opponent?.separate??this.mean)*this.uncertain/1.08;
    const two=known?this.power:(opponent?.shared??this.mean)*this.uncertain/1.08;
    const result=(1-prior)*one*separate+prior*two*together;
    return factor(spell)*this.scale[i]*exposed*external*result;
  }
  continuation(i:number,j:number,t:number){
    if(t>=3)return 0;
    const x=this.b.spells[i].x,y=this.b.spells[j].x;
    // One or two later rounds can still benefit, particularly when an
    // otherwise expensive off-element recovery must be cast before T4.
    const persistence=x.carry+y.carry;
    const seen=this.predicted?this.opponent:undefined;
    return persistence*(seen?.same??this.same)*(seen?.mean??this.mean)*(this.tail?.29:.22)*(t===2?.55:1);
  }
}
