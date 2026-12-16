import fs from 'node:fs';
import path from 'node:path';
import {start,digest,writeJson,readJson,root} from './runtime.mjs';
import {fitValueModel} from './value-model.mjs';
import {formats} from './augmented-presets.mjs';
import {random} from './policy.mjs';
import {allowedFor,availableMonth,bootstrap,directory,events,exams,inputFor,makeHand,priors,protocolHash,release,streams,trainingTiers} from './monthly-data.mjs';

const observedMonth=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit'}).format(new Date());
const args=process.argv.slice(2),through=args.find(a=>a.startsWith('--through='))?.slice(10)??observedMonth;
if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(through)||through<bootstrap)throw Error('Use --through=YYYY-MM from '+bootstrap);
const rt=await start({extraModules:streams});
const totalRows=16,battles=8;
const host=rt.api.createResourceBattleHost();
async function collect(input,seed) {
  const ids=Object.keys(input.challengeLocks),space=rt.api.formationSpace(input,rt.catalog,ids),rng=random(seed);
  const rows=[];
  let pair;
  for(let i=0;i<totalRows;i++){
    const stage=i%4;
    let cards;
    if(stage===3&&pair)cards=pair;
    else{
      cards=space.randomTeam(rng);
      if(stage!==0)cards=space.improve(cards,priors[input.preset.kind],rng,25).team;
      pair=stage===2?cards:null;
    }
    let trialInput=input;
    if(stage>=2&&pair){
      const index=cards.findIndex(c=>!c.support&&rt.catalog[c.name].rare==='SSR');
      if(index>=0){
        const card=cards[index],low=Math.floor(i/4)%2+1,totsu=low+Number(stage===3);
        const changed={...card,totsu,level:Math.min(card.level,rt.api.getMaxLevelAtLimitBreak('SSR',low))};
        const variants=rt.api.cardVariants(changed,'SSR');
        cards=cards.slice();cards[index]=variants[totsu===3?1:0];
        trialInput={...input,roster:input.roster.map(c=>c.name===card.name?changed:c)};
      }
    }
    const candidate=space.candidate(cards);
    await host.prepare(trialInput,candidate);
    let sum=0;
    for(let n=0;n<battles;n++)sum+=host.trial(seed+':battle:'+Math.floor(i/4)+':'+n,candidate.policy).score;
    const x=space.describe(cards);
    if(!Number.isFinite(sum)||!x.every(Number.isFinite))throw Error('Invalid sample '+seed);
    rows.push({x,reward:sum/battles/10000});
  }
  return rows;
}
try {
  const observationFile='first-observed.json';
  const observed=fs.existsSync(path.join(directory,observationFile))?readJson(observationFile,directory):{};
  for(const card of Object.values(rt.catalog))if(!release(card)&&!observed[card.name])observed[card.name]=observedMonth;
  writeJson(observationFile,observed,directory);
  const sampling={...rt,observedMonths:observed};
  const months=[bootstrap,...new Set(Object.values(rt.catalog).map(c=>availableMonth(sampling,c)).filter(m=>m&&m>bootstrap&&m<=through).sort())];
  const history=[],groups=[];
  for(const month of months){
    let simulated=0,reused=0;
    for(const {preset,parents} of exams)for(const tier of trainingTiers){
      const seed=['train',month,preset.id,tier].join('|'),hand=makeHand(sampling,month,tier,seed);
      const entries=[...hand.roster,...hand.supports].map(c=>rt.catalog[c.name]);
      if(entries.some(c=>!availableMonth(sampling,c)||availableMonth(sampling,c)>month))throw Error('Post-cutoff card in training');
      const key=digest(seed).slice(0,24),name='sample-'+key+'.json';
      const stamp=digest([protocolHash,rt.api.ENGINE_VERSION,preset,hand,entries]);
      let sample=fs.existsSync(path.join(directory,name))?readJson(name,directory):null;
      if(!sample||sample.stamp!==stamp){
        const rows=await collect(inputFor(rt,preset,hand),seed);
        sample={stamp,rows,month,parents,cardNames:[...new Set(entries.map(c=>c.name))],handHash:digest(hand)};
        writeJson(name,sample,directory);simulated+=rows.length*battles;
      }else reused+=sample.rows.length*battles;
      groups.push({...sample,id:key,event:preset.id,kind:preset.kind,format:formats(preset)});
    }
    const folds={};
    for(const held of [...events,null]){
      const allowed=allowedFor(held);
      const training=groups.filter(g=>g.parents.every(id=>allowed.has(id)));
      const shared=fitValueModel(training,null,rt.api.ENGINE_VERSION,{centers:priors,ridge:32});
      const weights={};
      for(const format of ['normal','unified']){
        const fit=fitValueModel(training.filter(g=>g.format===format),null,rt.api.ENGINE_VERSION,{centers:shared.weights,ridge:24});
        for(const [kind,w] of Object.entries(fit.weights))
          weights[format+'/'+kind]=w.map((v,j)=>.8*v+.2*priors[kind][j]);
      }
      folds[held??'full']={weights,battles:training.length*totalRows*battles,
        usedCards:[...new Set(training.flatMap(g=>g.cardNames))].sort(),
        usedParents:[...new Set(training.flatMap(g=>g.parents))].sort(),handHashes:[...new Set(training.map(g=>g.handHash))]};
    }
    writeJson('fit-'+month+'.json',{month,features:rt.api.formationFeatures,folds},directory);
    history.push({month,simulated,reused,total:folds.full.battles});
    console.log(month,history.at(-1));
  }
  writeJson('update.json',history,directory);
  if(args.includes('--publish')){
    const full=readJson('fit-'+months.at(-1)+'.json',directory).folds.full;
    const file=path.join(root,'src','domain','examSearch','formationWeights.ts');
    fs.writeFileSync(file+'.tmp','// Generated by monthly-update.mjs --publish.\nexport const formationWeights: Record<string,number[]> = '+
      JSON.stringify(full.weights,null,2)+';\n');
    fs.renameSync(file+'.tmp',file);
  }
} finally {await rt.close();}
