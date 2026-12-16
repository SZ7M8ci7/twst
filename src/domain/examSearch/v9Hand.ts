import type { Candidate,SearchInput } from './types';
import { DefenceFinish9 } from './v9Finish';
import { Guard9 } from './v9Guard';
import { BasicFinish9 } from './v9BasicFinish';
import { AttackFinish9 } from './v9AttackFinish';
import { Volley9 } from './v9Volley';
import { Mixed9,indexOfElement9 } from './v9Mixed';
import { forecast9,History9,reacted9,type Reaction9 } from './v9Forecast';
import type { Catalog } from './candidateGenerator';
import { board9,edge9,type Board9 } from './v9Board';
import { pair9,profile9,pairNames9,pairValue9,publicHit9,type Pair9,type Profile9 } from './v9Pair';

// Public-state controller. The only per-turn inputs are the displayed hand,
// the player's spent spells, HP bars and a single announced enemy action.
export interface Public9 {
  visible:readonly string[];used:ReadonlySet<string>;turn:number;
  opening?:string;
  hp:number;maxHp:number;enemyHp:number;dealt?:number;reaction?:Reaction9;knownElement?:string;incoming?:number;merit?:number;rates?:Float64Array;
}
type Reply=[string,string];
const size=new Uint8Array(1024);
for(let i=1;i<size.length;i++)size[i]=size[i>>1]+(i&1);
const moves:number[][]=Array.from({length:1024},()=>[]);
for(let mask=1;mask<1024;mask++){
  if(size[mask]%2)continue;
  for(let i=0;i<10;i++)if(mask&(1<<i))for(let j=i+1;j<10;j++)if(mask&(1<<j))
    moves[mask].push(10*i+j,10*j+i,mask^(1<<i)^(1<<j));
}
const bounded=(x:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,x));
export type HandWeights9={features:string[];models:Record<string,number[]>};
export function actorWeights9(model:HandWeights9,board:Board9,policy?:Candidate['policy']){
  if(model.features.join()!==pairNames9.join())throw Error('Incompatible action model.');
  const planned=policy==='learned-hand-v9-cover'||policy==='learned-hand-v9-window'||
    policy==='learned-hand-v9-flow'||policy==='learned-hand-v9-surge';
  const branch=planned?'continuation':policy==='learned-hand-v9-aim'||policy==='learned-hand-v9-rush'?'precise':
    policy==='learned-hand-v9-guard'||policy==='learned-hand-v9-tail'?'response':undefined;
  const field=board.field;
  const special=field.kind==='DEFENCE'&&field.unified&&field.elements9.length&&field.elements9.every(x=>x==='木')?'wood':
    field.attacking&&field.unified&&field.mixed?'mixed':undefined;
  return (branch&&special?model.models[field.role+'/'+branch+'/'+special]:undefined)??
    (branch?model.models[field.role+'/'+branch]:undefined)??
    model.models[board.field.role]??model.models[board.field.kind];
}
export class Controller9 {
  private readonly pairs:Pair9[]=[];
  private readonly value:Float64Array;
  private readonly rest=new Float64Array(2048);
  private readonly schedule=new Float64Array(1000);
  private readonly numbers=new Map<string,number>();
  private readonly profile:Profile9;
  private readonly depth:number;
  private readonly bias:number;
  private readonly style:number;
  private readonly lastTurn:number;
  private readonly defence?:DefenceFinish9;
  readonly guard?:Guard9;
  readonly respond:boolean;
  readonly precise:boolean;
  readonly continuation:boolean;
  publicFree=0;
  private readonly unlocked?:Board9;
  private readonly restored=new Map<number,Pair9['a']>();
  private readonly basic?:BasicFinish9;
  private readonly attack?:AttackFinish9;
  private readonly volley?:Volley9;
  readonly mixed?:Mixed9;
  readonly rates=new Float64Array(70);
  readonly reuse:boolean;
  // Only the first decision is deterministic conditional on the one
  // announced action. Keep per-pair utilities, never a draw or its outcome.
  private readonly openings=new Map<string,Float64Array>();
  openingRates?:Float64Array|null;
  readonly history?:History9;
  constructor(readonly b:Board9,c:Candidate,w:readonly number[],shared?:{pairs:Pair9[];profile:Profile9}){
    this.reuse=!!shared;
    if(shared)this.pairs=shared.pairs;
    const p=this.profile=shared?.profile??profile9(b),field=b.field;
    const exposure=c.policy==='learned-hand-v9-cover'||c.policy==='learned-hand-v9-window';
    this.continuation=c.policy==='learned-hand-v9-flow'||c.policy==='learned-hand-v9-surge';
    if(this.continuation&&b.field.freeze>0)this.unlocked={...b,active:b.active.slice()};
    this.precise=c.policy==='learned-hand-v9-aim'||c.policy==='learned-hand-v9-rush'||exposure||this.continuation;
    const guard=c.policy==='learned-hand-v9-guard'||c.policy==='learned-hand-v9-tail'||this.precise;
    this.respond=guard&&field.kind!=='DEFENCE';
    this.style=c.policy==='learned-hand-v9-push'||c.policy==='learned-hand-v9-tail'||c.policy==='learned-hand-v9-rush'||c.policy==='learned-hand-v9-window'||c.policy==='learned-hand-v9-surge'?1:c.policy==='learned-hand-v9-save'?2:0;
    b.ids.forEach((id,i)=>this.numbers.set(id,i));
    this.bias=c.preferredPlanMode==='turn'?1.8:c.preferredPlanMode==='priority'?1:.55;
    this.depth=field.attacking?10:5;
    this.value=new Float64Array(this.depth*100);
    this.lastTurn=field.kind==='BASIC'?(this.style===2?5:this.style===1?4:p.ratio>1.36?4:5):5;
    const hints=c.preferredPlan??[];
    for(let t=0;t<this.depth;t++){
      const pair=hints[t];
      const offset=t*100;
      for(let i=0;i<10;i++)for(let j=0;j<10;j++){
        if(i===j)continue;
        const a=this.pairs[offset+i*10+j]??=pair9(b,p,t+1,i,j);
        let score=0;
        if(pair){
          const x=b.ids[i],y=b.ids[j];
          const same=Number(pair.includes(x))+Number(pair.includes(y));
          score+=this.bias*(same*.47+Number(same===2)*.36+Number(x===pair[0])*.11);
        }
        if(field.kind==='BASIC'){
          if(t+1===this.lastTurn){
            score+=.09*(a.c.tail+a.a.tail*.19);
          }else if(t+1<this.lastTurn)score-=.045*(a.a.damage+a.c.damage);
        }
        if(this.style===1){
          score+=(a.a.damage+a.c.damage)*.023+a.a.damage*.003;
          if(field.kind==='DEFENCE')score+=(a.a.guard+a.c.guard)*.16;
        }else if(this.style===2){
          score+=.088*(a.a.instant+a.c.instant+a.a.regen+a.c.regen+a.a.protect+a.c.protect);
          if(t%5<3)score-=.041*(a.a.risk+a.c.risk);
        }
        this.schedule[offset+i*10+j]=score;
      }
    }
    if(field.kind==='DEFENCE'){
      if(guard)this.guard=new Guard9(b,this.pairs,this.style===1,this.precise,exposure);
      else this.defence=new DefenceFinish9(b,this.pairs,this.style);
    }
    if(field.kind==='BASIC')this.basic=new BasicFinish9(b,this.pairs,this.style,this.lastTurn,this.precise,this.continuation);
    if(field.mixed)this.history=new History9(b);
    if(field.kind==='ATTACK'){
      if(this.respond&&!field.mixed&&!field.unified)this.volley=new Volley9(b,this.pairs,this.style===1,this.precise,this.continuation);
      else {
        this.attack=new AttackFinish9(b,this.pairs,this.style);
        if(this.respond&&field.mixed&&field.unified)this.mixed=new Mixed9(b,this.pairs,this.style===1,this.continuation);
      }
    }
    this.update(w);
  }
  // Exact best additive completion for each set of unused spells. A block
  // contains all 10 spells of one cycle. This table has no draw information.
  update(w:readonly number[]){
    if(w.length!==pairNames9.length||!w.every(Number.isFinite))throw Error('Invalid action weights.');
    this.openings.clear();
    const {value,pairs,rest,schedule}=this;
    for(let t=0;t<value.length;t++)if(pairs[t])value[t]=schedule[t]+pairValue9(pairs[t].x,w);
    for(let cycle=0;cycle<this.depth/5;cycle++){
      const ix=cycle*1024;
      for(let mask=1;mask<1024;mask++){
        const entries=moves[mask];
        if(!entries.length)continue;
        const turn=5-size[mask]/2;
        if(this.b.field.kind==='BASIC'&&turn>=this.lastTurn)continue;
        const offset=(cycle*5+turn)*100;
        let best=-Infinity;
        for(let j=0;j<entries.length;j+=3){
          const s=Math.max(value[offset+entries[j]],value[offset+entries[j+1]])+rest[ix+entries[j+2]];
          if(s>best)best=s;
        }
        rest[ix+mask]=best;
      }
    }
  }
  // Only the affected pair needs a new estimate if an earlier cleanse
  // lifted Freeze. Cache by the two active cards, never by a future hand.
  private unlockedHit(idx:number,i:number,j:number,turn:number,second:boolean,base:Pair9['a']){
    const a=i>>1,c=j>>1,mask=this.publicFree;
    const x=this.b.active[a],y=this.b.active[c];
    const freeX=!!((mask>>a)&1)&&x.freeze>=turn,freeY=!!((mask>>c)&1)&&y.freeze>=turn;
    if(!this.unlocked||(!freeX&&!freeY))return base;
    const k=idx*8+Number(second)*4+Number(freeX)+Number(freeY)*2;
    const prev=this.restored.get(k);
    if(prev)return prev;
    this.unlocked.active[a]=freeX?{...x,freeze:0}:x;
    this.unlocked.active[c]=freeY?{...y,freeze:0}:y;
    const result=publicHit9(this.unlocked,i,j,turn,second);
    this.restored.set(k,result);
    return result;
  }
  choose(s:Public9):Reply|null{
    const {visible,used,turn,knownElement}=s;
    if(turn<1||turn>this.depth||visible.length<2)return null;
    const {b,value,pairs,rest,numbers}=this;
    const p=this.profile,field=b.field;
    const t=turn-1,slot=t*100,cycle=t>=5?1024:0;
    this.history?.start(turn,knownElement);
    let mask=1023;
    for(const magic of used){
      const i=numbers.get(magic);
      if(i!==undefined)mask&=~(1<<i);
    }
    this.volley?.observe(mask,s.rates);
    const reaction=this.respond?s.reaction:undefined;
    const threat=s.enemyHp/1000+(reaction?.heal??0),missing=(s.maxHp-s.hp)/1000;
    const announced=t%2===0?0:1;
    const revealed=this.mixed?indexOfElement9(knownElement):-1;
    const hp=s.hp/1000;
    const pressure=bounded(((s.incoming??field.loss*1000)/1000)/Math.max(.25,field.loss),.25,2.5);
    const df=field.kind==='DEFENCE',bs=field.kind==='BASIC';
    let initial:Float64Array|undefined;
    if(this.reuse&&turn===1&&s.opening!==undefined&&used.size===0){
      initial=this.openings.get(s.opening);
      if(!initial){
        initial=new Float64Array(100).fill(NaN);
        this.openings.set(s.opening,initial);
      }
    }
    let max=-Infinity,first=-1,second=-1;
    for(const k of visible){
      const i=numbers.get(k);
      if(i===undefined||!(mask&(1<<i)))continue;
      for(const m of visible){
        const j=numbers.get(m);
        if(j===undefined||j===i||!(mask&(1<<j)))continue;
        const idx=slot+10*i+j,pair=pairs[idx],next=mask^(1<<i)^(1<<j);
        if(initial&&!Number.isNaN(initial[idx])){
          if(initial[idx]>max){max=initial[idx];first=i;second=j;}
          continue;
        }
        const a=this.publicFree?this.unlockedHit(idx,i,j,turn,false,pair.a):pair.a;
        const c=this.publicFree?this.unlockedHit(idx,j,i,turn,true,pair.c):pair.c;
        const va=b.spells[i].x.vs,vb=b.spells[j].x.vs;
        const deltaA=announced===0&&knownElement?edge9(a.attr,knownElement)-a.advantage:
          this.history?this.history.edge(a.attr)-a.advantage:0;
        const deltaB=announced===1&&knownElement?edge9(c.attr,knownElement)-c.advantage:
          this.history?this.history.edge(c.attr)-c.advantage:0;
        const gainA=1+.5*deltaA/Math.max(.5,va.scale),gainB=1+.5*deltaB/Math.max(.5,vb.scale);
        const same=(i>>1)===(j>>1);
        const cleanSecond=!!reaction&&b.spells[j].x.clear>0;
        const liveA=reaction?reacted9(b,s.rates,i,a,reaction,same,announced===0,
          cleanSecond&&(same||b.spells[j].x.clear>1)):s.rates?forecast9(s.rates,i,a):a.normal;
        const liveB=reaction?reacted9(b,s.rates,j,c,reaction,same,announced===1,
          cleanSecond):s.rates?forecast9(s.rates,j,c):c.normal;
        const da=liveA*gainA,db=liveB*gainB,total=da+db;
        let q=value[idx]+rest[cycle+next];
        const immediate=a.instant+c.instant;
        q-=Math.max(0,immediate-missing)*(df?.33:.042);
        const hit=announced===0?a:c;
        const delta=announced===0?deltaA:deltaB;
        const off=announced===0?deltaB:deltaA;
        const danger=a.risk+c.risk+hit.risk*(pressure-1)-(delta*pressure+off)*field.loss*.5-
          a.protect-c.protect;
        if(df){
          q+=delta*.34*field.loss*pressure+(1-pressure)*hit.cost*.16;
          if(turn<5){
            if(total>=threat)q-=10+.15*(total-threat);
            if(turn===4){
              const a1=31-Math.clz32(next);
              if(a1>=0){
                const a2=31-Math.clz32(next^(1<<a1));
                if(a2>=0){
                  const finish=pairs[400+10*a1+a2];
                  const high=Math.max(finish.a.damage,finish.c.damage);
                  const low=Math.min(finish.a.damage,finish.c.damage);
                  const left=threat-total;
                  if(left>0&&high>=left)q+=.42+.062*(high-left);
                  else if(left>0&&high+low>=left)q+=.045*(high+low-left)-.11*Math.min(finish.a.cost,finish.c.cost);
                  else if(left>0)q-=.17*(finish.a.cost+finish.c.cost);
                }
              }
            }
          }else{
            const firstKill=da>=threat;
            const secondKill=!firstKill&&total>=threat;
            const loss=firstKill?0:secondKill?a.cost*pressure:a.cost*pressure+c.cost;
            const life=hp+Math.min(missing,immediate)-(firstKill?0:secondKill?a.risk*pressure:danger);
            q=.075*(firstKill?da:total)-.26*loss+(life<=0?-12:0)+.02*q;
          }
          if(turn<=3&&field.burn>0){
            const first=b.active[i>>1],second=b.active[j>>1];
            const clearA=b.spells[i].x.clear,clearB=b.spells[j].x.clear;
            const burnA=first.burn*first.baseHp,burnB=second.burn*second.baseHp;
            const both=(i>>1)!==(j>>1);
            const rescue=(clearA||both&&clearB>1?burnA:0)+(both&&(clearB||clearA>1)?burnB:0);
            q+=.23*rescue*(5-turn)/4;
          }
          if(this.guard){
            const v=this.guard.score(idx,next,threat,da,db,pressure,missing,s.rates);
            q=.32*v+(this.precise?(this.style===1?(turn<3?.11:.044):(turn<3?.057:.014)):
              this.style===1?(turn<3?.072:.026):(turn<3?.21:.082))*q;
          }else if((turn>=3||this.style===1)&&this.defence){
            const v=this.defence.score(idx,next,threat,da,db,pressure,missing);
            q=.32*v+(turn===5?.04:this.style===1?(turn<3?.15:.04):this.style===2?.4:.17)*q;
          }
        }else if(bs&&this.basic){
          const v=this.basic.score(idx,next,threat,hp,da,db,da/Math.max(.01,pair.a.normal),db/Math.max(.01,pair.c.normal),
            1.5*deltaA,1.5*deltaB,(s.merit??0)+(this.respond&&s.dealt!==undefined?s.dealt/1000-(field.goal-threat):0));
          if(turn<3){
            const budget=threat/Math.max(.6,this.lastTurn-turn+.73);
            q+=delta*.31+(da+db-a.normal-c.normal)*.055-.06*Math.abs(total-budget);
            q=this.precise?(turn===1?.26:.13)*q+(turn===1?.25:.38)*v:q+.18*v;
          }else q=v*.31+q*(this.style===2?.46:this.style===1?.08:.2);
        }else{
          q+=.13*(da+db-a.normal-c.normal)+.24*(delta+off)-.6*Number(announced===0&&danger>hp);
          if(this.style!==2)q+=.059*da+.014*db;
          const safe=hp+Math.min(missing,immediate);
          if(field.loss>0&&this.history){
            const health=(this.style===1?.33:this.style===2?1.15:.71);
            const weight=health*bounded((threat/18+1)*field.loss/Math.max(8,hp),.3,1.5);
            const survive=Math.min(missing,immediate)+.5*(a.regen+c.regen)-danger;
            q+=weight*(survive*.19+.57*(delta+off)+.25*hit.protect*pressure);
            if(turn<=5&&total<threat&&safe<danger*.88)q-=weight*2.5;
          }
          const bestA=this.history&&announced===1?liveA*this.history.high(a.attr)/va.scale:da;
          const bestB=this.history&&announced===0?liveB*this.history.high(c.attr)/vb.scale:db;
          if(this.volley)q=this.volley.choose(idx,t,next,threat,da,db,q,s.rates)
            -(safe<danger&&total<threat?1400:0);
          else if(this.mixed&&this.history&&revealed>=0)
            q=this.mixed.choose(idx,t,next,threat,hp,missing,liveA,liveB,revealed,pressure,this.history,q,
              a.chain+c.chain-pair.a.chain-pair.c.chain);
          else q=this.attack!.choose(idx,t,next,threat,da,db,bestA,bestB,deltaA,deltaB,q,safe,danger);
        }
        if(hp+Math.min(missing,immediate)<danger&&total<threat)q-=p.need*2.6;
        if(initial)initial[idx]=q;
        if(q>max){max=q;first=i;second=j;}
      }
    }
    return first<0?null:[b.ids[first],b.ids[second]];
  }
}
export function handController9(input:SearchInput,c:Candidate,catalog:Catalog,model:HandWeights9){
  const b=board9(input,c,catalog);
  return new Controller9(b,c,actorWeights9(model,b,c.policy));
}

// Cache only immutable features on a private search worker. Changing the
// order, active skills, challenges, level, guest or preset changes the key.
// A new controller (including its observation history) is always created.
export function workerHandFactory9(){
  const tables=new Map<string,{b:Board9;pairs:Pair9[];profile:Profile9}>();
  return (input:SearchInput,c:Candidate,catalog:Catalog,model:HandWeights9)=>{
    const key=JSON.stringify([input.preset,c.challengeIds,c.cards]);
    let entry=tables.get(key);
    if(!entry){
      const b=board9(input,c,catalog);
      entry={b,pairs:[],profile:profile9(b)};
      if(tables.size>=6)tables.delete(tables.keys().next().value!);
    }else tables.delete(key);
    tables.set(key,entry);
    return new Controller9(entry.b,c,actorWeights9(model,entry.b,c.policy),entry);
  };
}
