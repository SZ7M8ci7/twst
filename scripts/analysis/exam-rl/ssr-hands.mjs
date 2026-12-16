import {random} from './policy.mjs';
import {release} from './monthly-data.mjs';

export const bands=[[10,29],[30,59],[60,89],[90,119],[120,150]];
export const ownership=['varied','characters','element'];
export const development=['developing','favorites','broad'];
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
const integer=(rng,lo,hi)=>lo+Math.floor(rng()*(hi-lo+1));

export function makeSsrHand(rt,month,band,seed,settings={}){
  const rng=random(seed),[lo,hi]=bands[band];
  const count=settings.count??integer(rng,lo,hi),style=settings.style??ownership[integer(rng,0,2)];
  const training=settings.training??development[integer(rng,0,2)];
  if(count<lo||count>hi||!ownership.includes(style)||!development.includes(training))throw Error('Invalid SSR roster specification');
  const pool=Object.values(rt.catalog).filter(c=>month===null||(release(c)&&release(c)<=month))
    .sort((a,b)=>a.name.localeCompare(b.name,'en'));
  const characters=[...new Set(pool.map(c=>c.chara))];
  const favorites=new Set(characters.map(name=>[rng(),name]).sort((a,b)=>a[0]-b[0]).slice(0,4).map(v=>v[1]));
  const element=['火','水','木','無'][integer(rng,0,3)];
  const byRarity=Object.fromEntries(['SSR','SR','R'].map(r=>[r,pool.filter(c=>c.rare===r)]));
  function pick(cards,n,weighted){
    if(n>cards.length)throw Error('Insufficient eligible cards');
    return cards.map(c=>{
      let weight=1;
      if(weighted&&style==='characters'&&favorites.has(c.chara))weight=7;
      if(weighted&&style==='element'&&(c.magic1atr===element||c.magic2atr===element))weight=4;
      return [Math.log(1-rng())/weight,c];
    }).sort((a,b)=>b[0]-a[0]).slice(0,n).map(x=>x[1]);
  }
  const sr=clamp(Math.round(count*(.55+rng()*.85)+integer(rng,8,32)),0,byRarity.SR.length);
  const r=clamp(Math.round(count*(.25+rng()*.55)+integer(rng,14,40)),0,byRarity.R.length);
  const owned=[...pick(byRarity.SSR,count,true),...pick(byRarity.SR,sr,true),...pick(byRarity.R,r,true)];
  function state(c,support){
    const focused=favorites.has(c.chara)||rng()<.15;
    const base=support?.65+.35*rng():training==='developing'?.08+.67*rng():
      training==='favorites'?(focused?.80+.20*rng():.10+.53*rng()):.50+.50*rng();
    const u=rng();
    const totsu=clamp(Math.floor((base*.46+u*.54+(c.rare==='R'?.22:c.rare==='SR'?.10:-.14))*5),0,4);
    const cap=rt.api.getMaxLevelAtLimitBreak(c.rare,totsu);
    const level=clamp(Math.round(cap*(base+.20*(rng()-.5))),1,cap);
    const skill=()=>clamp(Math.round(1+9*(base+.40*(rng()-.5))),1,10);
    return {name:c.name,totsu,level,magicLevels:[skill(),skill(),skill()],buddyLevels:[skill(),skill(),skill()],allowUpgrade:false};
  }
  const roster=owned.map(c=>state(c,false));
  const supports=pick(byRarity.SSR,integer(rng,5,30),false).map(c=>state(c,true));
  return {roster,supports};
}

// Each band has nine independent accounts crossing ownership bias and training.
// Spread the sizes over the entire band, including the two endpoints.
export function accountPanel(rt){
  return bands.flatMap(([lo,hi],b)=>Array.from({length:9},(_,i)=>{
    const count=lo+Math.round((hi-lo)*((i*5+2*b)%9)/8),style=ownership[i%3],training=development[Math.floor(i/3)];
    const id='ssr-'+b+'-'+i;
    return {id,band:b,count,style,training,hand:makeSsrHand(rt,null,b,'test-ssr-panel:'+id,{count,style,training})};
  }));
}
