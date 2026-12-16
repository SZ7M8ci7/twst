import {compile9,field9,resolve9,type Board9,type Card9} from './v9Board';
import {publicHit9} from './v9Pair';
import {candidateSatisfiesConstraints,cardVariants,withPlan,withPolicy} from './variants';
import type {Candidate,SearchInput} from './types';
import type {Catalog} from './candidateGenerator';

// Enumerate partial rotations instead of assuming a knockout on attack 9
// or 10. A spell in the second slot can activate a buff before the first
// attack, even if that second attack never happens. Order is reconstructed
// only as a suggestion. It cannot force the player to use an unseen card.
const bits=new Uint8Array(1024);
const edges:number[][]=Array.from({length:1024},()=>[]);
for(let m=1;m<1024;m++){
  bits[m]=bits[m>>1]+(m&1);
  if(bits[m]%2)continue;
  const x=m&-m,i=31-Math.clz32(x);
  for(let y=m^x;y;y&=y-1){
    const j=31-Math.clz32(y&-y);
    edges[m].push(i*10+j,j*10+i,(m^x^(y&-y))*2);
  }
}

interface Entry9 {
  move:number;points:number;cost:number;variance:number;bridge:number;
}
interface Route9 {
  value:number;length:number;gain:number;life:number;power:number;spread:number;
  mask:number;prefix:number;
}
export interface Burst9 extends Route9 {
  candidate:Candidate;
  proposal:Candidate;
}
const square=(x:number)=>x*x;
function action9(b:Board9,i:number,j:number,partial:boolean):Entry9{
  const a=publicHit9(b,i,j,3,false),c=publicHit9(b,j,i,3,true);
  const mixed=b.field.mixed;
  const same=(i>>1)===(j>>1);
  const details=(i:number,v:typeof a)=>{
    const s=b.spells[i],x=s.x;
    const chance=Math.min(1,b.active[i>>1].crit+v.critUp);
    const upside=Math.max(0,v.tail*x.vs.scale/x.vs.best-v.normal);
    const single=v.normal+.27*upside;
    const variance=square(v.normal)*(square(.0289)+.0625*chance*(1-chance))/
      (v.duo?3:x.hitCount);
    const vv=x.vs.good+x.vs.bad-square(x.vs.good-x.vs.bad);
    const swing=square(single*.5/x.vs.scale)*vv;
    const armor=Math.min(.68*v.risk,v.protect*(a.cured||c.cured?1:.68));
    const heal=v.instant+v.regen;
    const carry=v.active*(same?.22:.9)*b.spells[i^1].paired;
    const speed=single*(mixed?1+.065*vv:1);
    const points=120+60*v.combo+30*v.advantage;
    return {hit:speed,variance:Math.max(0,variance+swing*.72),points,cost:v.risk-armor,heal,carry};
  };
  const first=details(i,a),second=details(j,c);
  const gain=120*(a.chain+c.chain);
  return {
    move:first.hit+(partial?0:second.hit),
    points:first.points+(partial?0:second.points)+gain,
    cost:(partial?.74*first.cost:first.cost+second.cost)-first.heal-second.heal,
    variance:first.variance+(partial?0:second.variance),
    bridge:first.carry+second.carry,
  };
}
const empty9=():Entry9=>({move:0,points:0,cost:0,variance:0,bridge:0});
function choose9(b:Board9,actions:Entry9[],memo:Map<number,Entry9>,keys:number[]){
  for(let i=0;i<10;i++)for(let j=0;j<10;j++)if(i!==j){
    // The lasting buff value depends on the other equipped spell.
    const key=1024*keys[i]+32*keys[j]+(b.spells[i].x.enduring?4*(b.spells[i^1].x.m):0)
      +(b.spells[j].x.enduring?b.spells[j^1].x.m:0),index=10*i+j;
    let both=memo.get(key),one=memo.get(key+16384);
    if(!both||!one){
      both=action9(b,i,j,false);one=action9(b,i,j,true);
      memo.set(key,both);memo.set(key+16384,one);
    }
    actions[index]=both;actions[index+100]=one;
  }
}

export function burstOptions9(input:SearchInput,catalog:Catalog,stop:()=>boolean){
  const own=new Map(input.roster.map(c=>[c.name,c]));
  const banned=new Set(input.excludedSupportNames);
  const guest=new Map(input.supports.filter(c=>!banned.has(c.name)).map(c=>[c.name,c]));
  const prepared=new Map<string,{field:ReturnType<typeof field9>;compile:ReturnType<typeof compile9>}>();
  const dp=new Float64Array(2048);
  const choice=new Int16Array(2048);
  const child=new Int16Array(2048);
  const utility=new Float64Array(200);
  const stats=Array.from({length:2048},empty9);
  const actions:Entry9[]=[];
  return (parent:Candidate,limit=8)=>{
    if(input.preset.kind!=='ATTACK'||parent.cost||stop())return [];
    const key=parent.challengeIds.join('|');
    let setup=prepared.get(key);
    if(!setup){
      const field=field9(input,parent.challengeIds);
      setup={field,compile:compile9(field,catalog)};
      prepared.set(key,setup);
    }
    const {field,compile}=setup,unified=field.unified;
    const owned=parent.cards.filter(c=>!c.support);
    if(parent.cards.length!==5||owned.length!==5-Number(unified)||new Set(owned.map(c=>c.name)).size!==owned.length)return [];
    const options=parent.cards.map(a=>{
      const c=(a.support?guest:own).get(a.name);
      if(!c||c.totsu!==a.totsu||c.level!==a.level||a.additionalLevels)return [];
      return cardVariants(c,catalog[c.name].rare,a.support).map(compile);
    });
    if(options.some(a=>!a.length))return [];
    const table=new Map<number,Entry9>();
    const team:Card9[]=[],ids:number[]=[];
    const ranked:Burst9[]=[];
    const goal=field.goal,penalty=642+2.0424*goal;
    const materialize=(mask:number,magic:string[])=>{
      const order:number[]=[];
      let last:number|undefined;
      for(let pos=mask;pos>1;pos=child[pos]){
        const code=choice[pos];
        if(code>=100)last=code;
        else order.push(code);
      }
      order.sort((a,b)=>actions[b].move-actions[a].move);
      // Keep a multi-turn effect before the owner's second spell.
      for(const k of order.slice())if(actions[k].bridge>0){
        const i=order.indexOf(k);
        if(i>0)order.unshift(...order.splice(i,1));
      }
      if(last!==undefined)order.push(last);
      return order.map((x):[string,string]=>[magic[Math.floor(x%100/10)],magic[x%10]]);
    };
    const round=()=>{
      const cards=team.map(a=>a.card);
      const active=team.map((_,i)=>resolve9(team,i));
      const board={field,team,active,ids:[],spells:active.flatMap(a=>a.spells)};
      const initial=active.reduce((s,a)=>s+a.hp+3.5*a.passive,0);
      for(let i=0;i<10;i++)ids[i]=3*(i>>1)+board.spells[i].x.m-1;
      choose9(board,actions,table,ids);
      let best:Route9|undefined,plan:NonNullable<Candidate['preferredPlan']>=[];
      // Multiple slopes preserve fast, high-bonus and durable loadouts.
      for(let mode=0;mode<3;mode++){
        if(stop())return;
        const bonus=(unified?[.004,.013,.032]:[.001,.029,.125])[mode];
        const survival=unified?[.21,1.15,.48][mode]:0;
        const bridge=unified?.45:mode===0?.97:.69;
        for(let k=0;k<200;k++){
          const a=actions[k];
          if(a)utility[k]=a.move+bonus*a.points-survival*a.cost+bridge*a.bridge*(k>=100?.07:1);
        }
        dp[1]=-Infinity;
        for(let m=3;m<1024;m++){
          const moves=edges[m];
          if(!moves.length)continue;
          const pos=2*m;
          let high=-Infinity,odd=-Infinity;
          for(let k=0;k<moves.length;k+=3){
            const a=moves[k],b=moves[k+1],to=moves[k+2];
            const both=utility[a]>=utility[b]?a:b;
            const last=utility[a+100]>=utility[b+100]?a+100:b+100;
            const full=utility[both]+dp[to];
            if(full>high){high=full;choice[pos]=both;child[pos]=to;}
            const part=utility[both]+dp[to+1];
            if(part>odd){odd=part;choice[pos+1]=both;child[pos+1]=to+1;}
            const end=utility[last]+dp[to];
            if(end>odd){odd=end;choice[pos+1]=last;child[pos+1]=to;}
          }
          dp[pos]=high;dp[pos+1]=odd;
          for(let j=pos;j<=pos+1;j++){
            const x=actions[choice[j]],y=stats[child[j]],p=stats[j];
            p.move=x.move+y.move;p.points=x.points+y.points;
            p.cost=x.cost+y.cost;p.variance=x.variance+y.variance;
            p.bridge=y.bridge+(choice[j]>=100?0:x.bridge);
          }
        }
        const initialCycle=stats[2046];
        const previous=best;
        for(let cycle=0;cycle<2;cycle++){
          const start=cycle?initialCycle:stats[0];
          if(cycle&&start.move>goal+3)continue;
          for(let m=3;m<1024;m++){
            if(!edges[m].length)continue;
            for(let odd=0;odd<=1;odd++){
              const mask=2*m+odd,n=10*cycle+bits[m]-odd;
              const p=stats[mask];
              const boost=(start.bridge+p.bridge*Math.min(1,Math.max(0,n-2)/6))*bridge;
              const power=start.move+p.move+boost;
              const spread=Math.sqrt(start.variance+p.variance+square(.28+boost*.24));
              const low=goal-power;
              if(low>spread*5.8||low< -goal*.54)continue;
              const gain=start.points+p.points;
              const life=initial-(start.cost+p.cost)*(unified?.88:1);
              const hazard=unified?Math.max(0,-life/(3.3*Math.sqrt(n))):0;
              const gap=low/Math.max(.15,spread);
              // Model how a 300-battle maximum switches between adjacent
              // action counts. A theoretical clear with tiny probability
              // is less useful than the next reliably attainable finish.
              const reach=gap+(unified?.59*hazard:0);
              const rare=Math.max(0,reach-(unified?1.6:1.42));
              const loss=(unified?1350:965)/(1+Math.exp((unified?1.68-reach:1.6-reach)*2.85));
              const risk=(unified?160:95)*rare*rare+185*hazard*hazard;
              const value=gain+4.8*(power+1.68*spread)-penalty*n-loss-risk;
              if(!best||value>best.value)best={value,length:n,gain,life,power,spread,mask,prefix:cycle?2046:0};
            }
          }
        }
        if(best&&best!==previous){
          const magic=cards.flatMap((a,i)=>a.selectedMagic.map(m=>i+'-M'+m));
          plan=[...materialize(best.prefix,magic),...materialize(best.mask,magic)];
        }
      }
      if(!best||!candidateSatisfiesConstraints(input,{cards},catalog))return;
      const c=withPolicy({...parent,cards,estimate:best.value},'effects-duo');
      ranked.push({...best,candidate:c,proposal:withPlan(c,plan,'turn')});
    };
    const visit=(i:number)=>{
      if(stop())return;
      if(i===5){round();return;}
      for(const u of options[i]){
        if(stop())return;
        team[i]=u;
        visit(i+1);
      }
    };
    visit(0);
    return ranked.sort((a,b)=>b.value-a.value).slice(0,limit);
  };
}
