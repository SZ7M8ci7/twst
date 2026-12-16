import {attackTable,type AttackTable,type AttackUnit} from './v8Attack';
import {candidateSatisfiesConstraints,withPolicy} from './variants';
import {canonicalFormation} from './v9Identity';
import type {Catalog} from './candidateGenerator';
import type {Candidate,SearchInput} from './types';

type Unit=AttackUnit;
type Option={unit:Unit;ratings:Float64Array};
type Hit={score:number;team:Unit[]};

function option(unit:Unit,pressure:number):Option{
  const ratings=new Float64Array(48);
  const elements=unit.spells.reduce((s,t)=>s+Number(t.attr!=='無'),0);
  const spell=unit.spells.flatMap(x=>x.effects);
  const cover=spell.reduce((s,t)=>s+(t.type==='cleanse'?(t.both?1.4:.7):0),0);
  const boosts=spell.filter(t=>t.type!=='cleanse').length;
  const extra=unit.spells.filter(x=>x.hits>1).length;
  for(let i=0;i<unit.profiles.length;i++){
    const p=unit.profiles[i];
    // The neutral attribute has less high-end potential in an all-element
    // test, but can still be a good partner. Don't price every DUO as two
    // complete attacks, nor a frozen boost as guaranteed score.
    const elastic=p.power*(1+.097*elements);
    const buff=(p.frozen?.42:1)*boosts+cover;
    const bonus=.45*extra+.5*buff;
    ratings[i]=elastic+.25*p.hp+2.8*p.chain+bonus;
    ratings[16+i]=p.power+.42*p.hp+5.5*p.chain+1.45*buff+.88*extra;
    ratings[32+i]=elastic+Math.min(1.6,pressure*.122)*p.hp+1.3*p.chain+.85*buff+.28*extra;
  }
  return {unit,ratings};
}

// When three cards stay fixed, a choice of two characters determines the
// active links of all five cards. First tabulate the best outfit and pair
// of spells for each possible partner. Then solve both changed slots jointly.
function replace(table:AttackTable,base:Unit[],i:number,j:number,all:Option[][],
    variants:Option[][],stop:()=>boolean,mode:number){
  const core=base.filter((_,k)=>k!==i&&k!==j);
  const n=base[0].link.length;
  const offset=16*mode;
  const choices=(borrow:boolean)=>{
    const picks:Unit[]=[],scores=new Float64Array(n*n).fill(-Infinity);
    for(const p of all[Number(borrow)]){
      const a=p.unit;
      if(a.id===core[0].id||a.id===core[1].id||a.id===core[2].id)continue;
      const k=a.link[core[0].who]|a.link[core[1].who]|a.link[core[2].who];
      const id=a.who*n;
      for(let y=0;y<n;y++){
        if(y===a.who)continue;
        const s=p.ratings[offset+(k|a.link[y])];
        if(s>scores[id+y]){scores[id+y]=s;picks[id+y]=a;}
      }
    }
    return {scores,picks};
  };
  const left=choices(base[i].card.support),right=base[i].card.support===base[j].card.support?
    left:choices(base[j].card.support);
  const flags=core.map(a=>variants[a.id].map(x=>{
    const t=x.unit;
    return {t,p:x.ratings,mask:core.reduce((s,z)=>z===a?s:s|t.link[z.who],0)};
  }));
  const result:Hit[]=[];
  const units=core.slice();
  const keep=5;
  let bound=-Infinity;
  for(let x=0;x<n;x++){
    if(stop())return [];
    for(let y=0;y<(left===right?x:n);y++){
      const a=left.picks[x*n+y],b=right.picks[y*n+x];
      if(!a||!b||a.id===b.id)continue;
      let score=left.scores[x*n+y]+right.scores[y*n+x];
      for(let k=0;k<3;k++){
        let best=-Infinity;
        for(const {t,p,mask} of flags[k]){
          const value=p[offset+(mask|t.link[x]|t.link[y])];
          if(value>best){best=value;units[k]=t;}
        }
        score+=best;
      }
      if(score+4<=bound)continue;
      units[3]=a;units[4]=b;
      // Resolve capacity. With a single copy an M2 trigger consumes an
      // attack of its partner. A mutual pair frees both other spells.
      for(let k=0;k<5;k++){
        let required=0,space=2,uses=0,mutual=0;
        const who=units[k].who;
        for(let m=0;m<5;m++)if(m!==k){
          const z=units[m];
          if(z.who===who)space++;
          if(z.duo===who)required++;
          if(z.who===units[k].duo){
            uses=1;
            if(z.duo===who)mutual=1;
          }
        }
        score+=.75*mutual-7*Math.max(0,required+uses-mutual-space);
      }
      if(score<=bound)continue;
      result.push({score,team:units.slice()});
      if(result.length>keep){
        result.sort((a,b)=>b.score-a.score);
        result.length=keep;
        bound=result[keep-1].score;
      }
    }
  }
  return result;
}

export function exchange9(input:SearchInput,catalog:Catalog,stop:()=>boolean){
  let latest:AttackTable|undefined;
  let all:Option[][]=[],byId:Option[][]=[];
  const cache=new Map<string,Candidate[]>();
  return (parent:Candidate,phase=0,limit=16)=>{
    if(input.preset.kind!=='ATTACK'||!input.supports.length||parent.cost||stop())return [];
    const table=attackTable(input,catalog,parent.challengeIds,stop);
    if(!table)return [];
    if(table!==latest){
      all=[];byId=[];cache.clear();
      for(const group of [table.own,table.support]){
        const items:Option[]=[];
        for(const t of group){
          if(stop())return [];
          const p=option(t,table.pressure);
          items.push(p);(byId[t.id]??=[]).push(p);
        }
        all.push(items);
      }
      latest=table;
    }
    const team:Unit[]=[];
    for(const v of parent.cards){
      const item=table.byName[Number(v.support)].get(v.name)?.find(t=>v.level===t.card.level&&
        t.card.totsu===v.totsu&&v.selectedMagic.join()===t.card.selectedMagic.join());
      if(!item)return [];
      team.push(item);
    }
    if(team.length!==5||team.some(t=>!t.link.length))return [];
    const mode=(phase%3+3)%3;
    const key=team.map(t=>t.id).sort((a,b)=>a-b).join('/')+'#'+mode;
    const prior=cache.get(key);
    if(prior)return prior.slice(0,limit);
    const hits:Hit[]=[];
    for(let i=0;i<4;i++)for(let j=i+1;j<5;j++){
      if(stop())return [];
      hits.push(...replace(table,team,i,j,all,byId,stop,mode));
    }
    const out:Candidate[]=[],seen=new Set<string>();
    for(const x of hits.sort((a,b)=>b.score-a.score)){
      const cards=x.team.map(a=>a.card);
      if(!candidateSatisfiesConstraints(input,{cards},catalog))continue;
      const raw=canonicalFormation(withPolicy({...parent,cards,estimate:x.score},'effects-duo'));
      if(seen.has(raw.id))continue;
      seen.add(raw.id);
      out.push(raw);
    }
    cache.set(key,out);
    return out.slice(0,limit);
  };
}
