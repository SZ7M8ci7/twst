import path from 'node:path';
import {examPresetDefinitions} from '../../../src/utils/examPresets.ts';
import {eventOf,hash} from './policy.mjs';
import {root,digest} from './runtime.mjs';

export const directory=path.join(root,'artifacts','exam-rl-augmented');
export const formats=p=>p.title.includes('統一')?'unified':'normal';
export const inScope=p=>formats(p)==='normal'||Boolean(p.specialChallenges?.length);
const real=examPresetDefinitions.filter(inScope);
const elements=['火','水','木'];
const category=p=>elements.includes(p.enemyElement)?'three':p.enemyElement;
const rotate=(element,n)=>elements.includes(element)?elements[(elements.indexOf(element)+n)%3]:element;
const signature=p=>digest([formats(p),p.kind,p.enemyElement,p.enemyHp,p.difficulty??1.5,
  p.enemies.map(e=>e.actions.map(({name,...a})=>a)),(p.specialChallenges??[]).map(c=>[c.rank,c.score,c.effects])]);
export const designs=[[0,112],[0,224],[0,448],[1,112],[1,224],[1,448],[3,112],[3,224]]
  .map(([copies,rows])=>({copies,rows,key:'s'+copies+'n'+rows}));

function makePreset(a,b,slot,attempt) {
  const token=digest([a.id,b.id,slot,attempt]).slice(0,16),id='aug-'+token;
  const rot=(slot+1)%3,same=category(a)===category(b),enemyElement=rotate(a.enemyElement,rot);
  const donorRot=category(b)==='three'&&category(a)==='three'?(elements.indexOf(enemyElement)-elements.indexOf(b.enemyElement)+3)%3:rot;
  const portion=[.25,.5,.75][slot],ratio=Math.max(.94,Math.min(1.06,b.enemyHp/a.enemyHp));
  const hpOffset=(hash(token+':hp')%401-200)/10000;
  const shiftedHp=100*Math.round(a.enemyHp*(1+portion*(ratio-1)+hpOffset)/100);
  const enemyHp=shiftedHp===a.enemyHp?shiftedHp+500:shiftedHp;
  const intensity=[.97,1.03,1.05][slot];
  function kit(enemy,offset) {
    const actions=enemy.actions.map(action=>{
      const v={...action,estimatedDamage:Math.round(action.estimatedDamage*intensity)};
      if(v.element)v.element=rotate(v.element,offset);
      if(v.effectAttribute)v.effectAttribute=rotate(v.effectAttribute,offset);
      v.name=v.name.replace(/[火水木](?=属性|ダメ)/g,e=>rotate(e,offset));
      return v;
    });
    return {name:enemy.name,actions};
  }
  const enemies=a.enemies.map(e=>kit(e,rot));
  const movable=e=>e.actions.every(x=>x.fixedOrder===undefined&&!x.preferFirstDuplicate);
  let mixedKit=false;
  if(same) {
    const options=[];
    for(const [i,own] of a.enemies.entries())for(const donor of b.enemies)
      if(movable(own)&&movable(donor)&&!a.enemies.some((e,j)=>j!==i&&e.name===donor.name))
        options.push({i,donor});
    if(options.length) {
      const {i,donor}=options[hash(token+':kit')%options.length];
      enemies[i]=kit(donor,donorRot);mixedKit=true;
    }
  }
  const bank=same&&slot!==0?b:a,offset=bank===b?donorRot:rot;
  const challenges=(bank.specialChallenges??[]).map((c,i)=>{
    let label=c.label.replace(/[火水木](?=属性|ダメ)/g,e=>rotate(e,offset));
    const effects=c.effects.map(e=>{
      const v={...e};
      if(v.attribute)v.attribute=rotate(v.attribute,offset);
      if(v.kind==='enemyMaxHp'){
        v.value=Math.round(enemyHp*e.value/bank.enemyHp);
        label=label.replace(String(e.value),String(v.value));
      }
      return v;
    });
    return {...c,id:id+'-challenge-'+i,label,effects};
  });
  const preset={id,title:(formats(a)==='unified'?'合成統一試験':'合成通常試験')+' '+token,
    kind:a.kind,enemyElement,enemyHp,enemies,...(a.difficulty===undefined?{}:{difficulty:a.difficulty}),
    ...(challenges.length?{specialChallenges:challenges}:{})};
  return {preset,parents:[a.id,b.id],slot,mixedKit,challengeSource:bank.id};
}

export function buildManifest() {
  const realHashes=new Set(real.map(signature)),events=[...new Set(real.map(p=>eventOf(p.id)))];
  const fixtures=new Map(),splits={};
  for(const held of [...events,null]) {
    const forbidden=new Set(real.filter(p=>eventOf(p.id)===held).map(signature));
    const train=real.filter(p=>eventOf(p.id)!==held&&!forbidden.has(signature(p)));
    const children=[],hashes=new Set(train.map(signature));
    for(const a of train) {
      const eligible=train.filter(b=>formats(b)===formats(a)&&b.kind===a.kind&&eventOf(b.id)!==eventOf(a.id));
      const preferred=eligible.filter(b=>category(a)===category(b));
      const pool=preferred.length?preferred:eligible;
      if(!pool.length)throw Error('No compatible training source: '+a.id);
      for(let slot=0;slot<3;slot++) {
        const rank=b=>hash(a.id+':donor:'+slot+':'+b.id);
        const b=[...pool].sort((x,y)=>rank(x)-rank(y)||x.id.localeCompare(y.id))[0];
        let child,hashKey;
        for(let attempt=0;attempt<100;attempt++){
          child=makePreset(a,b,slot,attempt);hashKey=signature(child.preset);
          if(!hashes.has(hashKey))break;
        }
        if(realHashes.has(hashKey)||hashes.has(hashKey))throw Error('Duplicate exam mechanics '+child.preset.id+' in '+held);
        hashes.add(hashKey);fixtures.set(child.preset.id,child);children.push(child.preset.id);
      }
    }
    splits[held??'full']={real:train.map(p=>p.id),children};
  }
  return {real,fixtures:[...fixtures.values()],splits,designs};
}
