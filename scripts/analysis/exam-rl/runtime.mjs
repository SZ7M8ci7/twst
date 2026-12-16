import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {createServer} from 'vite';
import {eventOf, hash} from './policy.mjs';

export const root = fileURLToPath(new URL('../../../',import.meta.url));
export const output = path.join(root,'artifacts','exam-rl-cv-v1');
export const valueOutput = path.join(root,'artifacts','exam-rl-cv-v2');
export function writeJson(name,data,directory=output) {
  fs.mkdirSync(directory,{recursive:true});
  const file=path.join(directory,name);
  fs.writeFileSync(file+'.tmp',JSON.stringify(data)+'\n');
  fs.renameSync(file+'.tmp',file);
}
export function readJson(name,directory=output) { return JSON.parse(fs.readFileSync(path.join(directory,name),'utf8')); }
export function digest(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
export async function start({plugins=[],extraModules=[]}={}) {
  const server=await createServer({root,configFile:path.join(root,'vite.config.mts'),
    plugins:[...plugins,{name:'no-scan',configResolved(c){c.optimizeDeps.include=[]; c.optimizeDeps.noDiscovery=true;}}],
    server:{middlewareMode:true,ws:false,hmr:false,watch:null},appType:'custom',logLevel:'error'});
  try {
    const modules=await Promise.all(['workers/resourceBattleHost','domain/examSearch/scheduler','domain/examSearch/variants',
      'domain/examSearch/statistics','domain/examSearch/types','utils/calculations','utils/examPresets','domain/examSearch/roster',
      'utils/buddyEffects','utils/buffParser',...extraModules]
      .map(id=>server.ssrLoadModule('/src/'+id+'.ts')));
    const api=Object.assign({},...modules);
    const raw=JSON.parse(fs.readFileSync(path.join(root,'src/assets/chara.json'),'utf8'));
    const catalog=Object.fromEntries(raw.map(c=>[c.name,c]));
    const groups=new Map();
    for(const c of raw.filter(c=>c.rare==='SSR' && /^202[0-3]\//.test(c.implementation_date)).sort((a,b)=>hash(a.name)-hash(b.name))) {
      if(!groups.has(c.chara)) groups.set(c.chara,[]);
      groups.get(c.chara).push(c);
    }
    const hand=(count,level)=>[...groups.values()].flatMap(group=>group.slice(0,count).map(c=>api.maxSkillsCard(c.name,level,4)));
    const roster=hand(2,110), supports=hand(3,120);
    const inputs=api.examPresetDefinitions.map(preset=>({preset, roster, supports,budget:0,itemsPerLimitBreak:1,
      target:0,attempts:30,desiredProbability:0.05,tolerance:0,maxRemoved:1,
      challengeLocks:Object.fromEntries((preset.specialChallenges??[]).map(c=>[c.id,'on']))}));
    const semanticKey=p=>digest([p.kind,p.enemyElement,p.enemyHp,p.difficulty??1.5,
      p.enemies.map(e=>e.actions.map(({name,...rest})=>rest)),(p.specialChallenges??[]).map(c=>[c.score,c.effects])]);
    const metadata=inputs.map(({preset})=>({id:preset.id,event:eventOf(preset.id),signature:semanticKey(preset)}));
    return {api,catalog,inputs,metadata,roster,supports,close:()=>server.close()};
  } catch(e) {await server.close();throw e;}
}

export function evaluate(engine,candidate,prefix,n,api) {
  const scores=[];
  let fitness=0;
  for(let i=0;i<n;i++) {
    const trial=engine.trial(prefix+':'+i,candidate.policy);
    if(!Number.isFinite(trial.score)) throw new Error('Non-finite simulation score');
    scores.push(trial.score);
    fitness+=trial.fitness??trial.score;
  }
  return {scores,fitness:fitness/n,best30:api.expectedBestScore({scores},30)};
}
