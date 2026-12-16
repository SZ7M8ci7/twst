import model from '@/assets/examModels/groups-v9.json';
import { field9,compile9,type Card9,type Field9 } from './v9Board';
import { baseUnit9,groupNames9,unitFeatures9 } from './v9GroupFeatures';
import { compileActor9,type FormationActor9 } from './v9Formation';
import { candidateSatisfiesConstraints,cardVariants,challengeVariants,withPolicy } from './variants';
import type { Candidate,PolicyKind,SearchInput } from './types';
import type { Catalog } from './candidateGenerator';

export const groupStamp9=model.stamp;
type Card=Card9['card'];
interface Option {
  x:Card;
  a:number;b:number;c:number;duo:number;
  values:Float64Array;
  top:Float64Array;
}
interface Slot {key:number;own:Option[];guest:Option[]}
interface GroupTeam {cards:Card[];value:number}

function scores9(field:Field9,unit:Card9,actor:(features:number[])=>number){
  const values=new Float64Array(16*6),top=new Float64Array(6).fill(-Infinity);
  const attack=field.attacking,df=field.kind==='DEFENCE';
  const base=baseUnit9(field);
  const gain=df?.23:attack?.11:.18;
  const linked=((1<<unit.links.length)-1)|(unit.duo?8:0);
  for(let k=0;k<16;k++){
    if((k&linked)!==k)continue;
    const x=unitFeatures9(field,unit.active(k));
    const p=x[base],v=actor(x);
    // The first pass maximizes predicted team return. Complementary passes
    // emphasize damage, protection and scoring bonuses to bracket a KO.
    values[k]=v+.26*gain*p;
    if(df){
      values[k+16]=p+.45*x[14]+.58*x[23]+.35*x[7]+.8*v;
      values[k+32]=p+.18*x[42]+.32*x[18]+.44*x[7]+.46*x[16]+1.32*v;
      values[k+48]=p+.18*x[58]-.1*x[42]+.55*x[7]-.37*x[23];
    }else if(!attack){
      values[k+16]=p+.34*x[49]+.22*x[34]+.41*x[66]+1.85*v;
      values[k+32]=p+.22*x[42]+.17*x[20]+.52*x[39]+1.23*v;
      values[k+48]=2.1*v+p+.46*x[7]+1.8*x[29]+.07*x[20];
    }else if(field.unified){
      values[k+16]=x[36]+.2*x[42]+.44*(x[20]-x[21])+2*x[7]+1.4*v;
      values[k+32]=p+.52*(x[20]-x[21])+1.5*x[7]+1.32*v;
      values[k+48]=p+.33*x[38]+2*x[30]+.7*x[27]+.27*x[36];
    }else{
      values[k+16]=x[42]+.92*x[33]*15+.16*x[66]+.25*x[27];
      values[k+32]=p+1.35*x[29]+.19*x[38]+.75*v;
      values[k+48]=x[42]+x[33]*13+.45*x[38]+.2*x[66]+.75*x[29]+.88*v;
    }
    if(attack&&field.unified&&field.mixed){
      // A neutral spell may have high mean power, yet can never exploit
      // an advantageous match to cross the KO threshold one action early.
      // Use an attainable upper range for mixed opponents, pricing the
      // shared survival benefit on the same favorable draw.
      const active=unit.active(k);
      let burst=0,range=0,elemental=0,buffs=0,short=Infinity;
      for(const s of active.spells){
        const t=s.x;
        const raw=active.atk*active.rateAtk*t.vs.scale*(s.enabled?2.4:t.hits)*
          ((s.enabled?t.duo:t.base)+s.dmg)*(1+.25*Math.sqrt(Math.min(1,active.crit)));
        const free=active.freeze<4||t.clear>0;
        const expected=free?s.paired:raw;
        const extra=Math.max(0,Math.max(raw,s.paired)-raw);
        const good=Math.min(1,4*t.vs.good);
        burst+=expected;
        range+=good*(t.vs.best/t.vs.scale-1)*expected;
        elemental+=good;
        buffs+=t.buffs*(free?1:.43)+.17*extra*Number(!free);
        short=Math.min(short,expected);
      }
      const core=burst+.36*x[34]+1.13*x[7]+1.25*x[27]+.66*v;
      const life=x[20]-x[21]+.17*field.loss*elemental;
      values[k+64]=core+.81*range+1.45*buffs+.41*life-.19*short;
      values[k+80]=core+.47*range+2.38*buffs+.82*life-.35*short;
    }else{
      values[k+64]=values[k+16];values[k+80]=values[k+32];
    }
    for(let m=0;m<6;m++)top[m]=Math.max(top[m],values[k+16*m]);
  }
  return {values,top};
}

// Enumerate five character slots. A duplicate is allowed once, including
// a guest copy; two owned copies of the same card are never emitted.
// With the other character names fixed the additive model is separable:
// maximize each slot, then give the single guest slot to the best upgrade.
export function* groupProposals9(input:SearchInput,catalog:Catalog,stop:()=>boolean,passes=[0,1,2,3]):Generator<Candidate>{
  if(model.features.join()!==groupNames9.join())throw Error('Incompatible character model.');
  const ids=challengeVariants(input)[0];
  const field=field9(input,ids),compile=compile9(field,catalog);
  const network=(model.models as Record<string,FormationActor9>)[field.role];
  const actor=compileActor9(network,groupNames9.length);
  const excluded=new Set(input.excludedSupportNames);
  const index=new Map<string,Slot>();
  for(const [collection,guest] of [[input.roster,false],[field.unified?input.supports:[],true]] as const){
    for(const card of collection){
      if(guest&&excluded.has(card.name))continue;
      const raw=catalog[card.name];
      if(!raw)continue;
      const name=String(raw.chara);
      if(!index.has(name))index.set(name,{key:index.size+1,own:[],guest:[]});
    }
  }
  const who=(s:string)=>index.get(s)?.key??0;
  const active=new Uint8Array(index.size+1);
  const groups=Array.from(index.values());
  for(const [collection,guest] of [[input.roster,false],[field.unified?input.supports:[],true]] as const){
    for(const card of collection){
      if(stop())return;
      if(guest&&excluded.has(card.name))continue;
      const raw=catalog[card.name];
      if(!raw)continue;
      const bucket=index.get(String(raw.chara))!;
      const pool=guest?bucket.guest:bucket.own;
      for(const v of cardVariants(card,raw.rare,guest)){
        const unit=compile(v);
        pool.push({x:v,a:who(unit.links[0]),b:who(unit.links[1]),c:who(unit.links[2]),
          duo:who(unit.duo),...scores9(field,unit,actor)});
      }
    }
  }
  const chosen:Slot[]=[],units:Card[]=[];
  const required=[...new Set(input.requiredCharacters??[])].map(who);
  const support=field.unified;
  const seen=new Set<string>();
  const policy:PolicyKind=field.kind==='DEFENCE'?(support?'learned-hand-v9-tail':'learned-hand-v9'):
    field.attacking?'effects-duo':'effects-tail';
  if(required.some(k=>!k))return;
  for(const mode of passes){
    if(stop())return;
    const byTop=(a:Option,b:Option)=>b.top[mode]-a.top[mode];
    for(const {own,guest} of groups){own.sort(byTop);guest.sort(byTop);}
    groups.sort((a,b)=>(b.own[0]?.top[mode]??-1e4)-(a.own[0]?.top[mode]??-1e4));
    const top:GroupTeam[]=[];
    const width=80,offset=mode*16;
    let floor=-Infinity,count=0,abort=false;
    const select=()=>{
      for(let k=0;k<required.length;k++)if(!active[required[k]])return;
      let sum=0,delta=-Infinity,borrow=-1,helper:Card|undefined;
      for(let i=0;i<5;i++){
        const {own,guest}=chosen[i];
        const twice=i>0&&chosen[i]===chosen[i-1];
        const next=i<4&&chosen[i]===chosen[i+1];
        let best=-1e6,win:Card|undefined;
        for(let j=0;j<own.length;j++){
          const o=own[j];
          if(o.top[mode]<=best)break;
          if(twice&&o.x.name===units[i-1]?.name)continue;
          const mask=active[o.a]+2*active[o.b]+4*active[o.c]+8*active[o.duo];
          const value=o.values[offset+mask];
          if(value>best){best=value;win=o.x;}
        }
        if(!win&&(!support||next||sum< -5e5))return;
        sum+=best;
        if(win)units[i]=win;
        if(!support||next)continue;
        for(let j=0;j<guest.length;j++){
          const o=guest[j];
          if(o.top[mode]-best<=delta)break;
          const mask=active[o.a]+2*active[o.b]+4*active[o.c]+8*active[o.duo];
          const value=o.values[offset+mask]-best;
          if(value>delta){delta=value;helper=o.x;borrow=i;}
        }
      }
      const score=sum+(support?delta:0);
      if((support&&!helper)||score<=floor||score< -5e5)return;
      const cards=units.slice(0,5);
      if(helper)cards[borrow]=helper;
      if(!candidateSatisfiesConstraints(input,{cards},catalog))return;
      top.push({cards,value:score});top.sort((a,b)=>b.value-a.value);
      if(top.length>width)top.pop();
      if(top.length===width)floor=top[width-1].value;
    };
    const visit=(depth:number,start:number,duplicate:boolean,missing:boolean)=>{
      if(depth===5){
        if((count++&511)===0&&stop()){abort=true;return;}
        select();return;
      }
      for(let k=start;k<groups.length&&!abort;k++){
        const slot=groups[k];
        if(!slot.own.length&&(!support||missing))break;
        const repeat=depth>0&&slot===chosen[depth-1];
        if(repeat&&(duplicate||!slot.own.length))continue;
        chosen[depth]=slot;
        if(!repeat)active[slot.key]=1;
        visit(depth+1,k,duplicate||repeat,missing||!slot.own.length);
        if(!repeat)active[slot.key]=0;
      }
    };
    visit(0,0,false,false);
    if(abort)return;
    let issued=0;
    for(const {cards,value} of top){
      cards.sort((a,b)=>Number(a.support)-Number(b.support)||a.name.localeCompare(b.name));
      const c=withPolicy({cards,challengeIds:ids,cost:0,estimate:value,policy,id:''},policy);
      if(seen.has(c.id))continue;
      seen.add(c.id);
      yield c;
      if(++issued>=14)break;
    }
  }
}
