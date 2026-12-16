import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,appendFileSync} from 'node:fs';
import {read,write,root,pooled,runner,mean} from './io.mjs';
import {digest} from './model.mjs';
import {panel,account} from './panel.mjs';
import {summary,interval,rnd,pairedChecks} from './paired.mjs';
const spec=JSON.parse(readFileSync(new URL('./fixed.json',import.meta.url)));
assert([1,2,3].includes(spec.rounds));
assert([1,2,3,4].includes(spec.screen)&&Number.isInteger(spec.blocks)&&spec.blocks>=8&&spec.blocks<=100);
const design=panel(spec),arg=process.argv[2];
const subset=g=>design.filter(e=>(e.slot+e.cell+Math.floor(e.cell/4))%4===g);
if(arg!=='report'){
  const g=Number(arg);
  assert.equal(digest(read('model/experiment.json')),spec.frozen);
  const list=subset(g).map(entry=>({spec,entry}));
  assert.equal(list.length,48*spec.rounds);
  const start=performance.now();
  const rows=await pooled(run=>run(list,(n)=>{if(n%4===0)console.log('Fixed-budget accounts',n,'of',list.length);}),4,'./fixed-worker.mjs');
  write('fixed/fixed-'+g+'.json.gz',{g,runner:runner(),spec,seconds:(performance.now()-start)/1000,rows});
}else{
  pairedChecks();
  const runs=[],rows=[];
  for(let g=0;g<4;g++){
    const part=read('fixed/fixed-'+g+'.json.gz');
    assert.equal(part.g,g);assert.deepEqual(part.spec,spec);
    assert.deepEqual(part.rows.map(r=>r.meta.id),subset(g).map(e=>e.id));
    rows.push(...part.rows);runs.push(part.runner);
  }
  assert.equal(new Set(rows.map(r=>r.meta.roster)).size,design.length);
  assert(rows.every(r=>r.meta.budget===0&&r.meta.levels===0&&r.meta.newer>0));
  // Check the actual ownership draws against the other two panels,
  // including cards, limit breaks and levels, before estimating the effect.
  const historical=['v9-extra-20261216-blind-a','v9-extra-20261216-fixed-b'].filter(ns=>ns!==spec.namespace);
  const seen=new Set(historical.flatMap(namespace=>panel({namespace,rounds:1}).map(e=>account(spec,e).meta.roster)));
  assert(!rows.some(r=>seen.has(r.meta.roster)));
  const measure=(key,name,source)=>{
    const pairs=source.map(r=>{
      const prev=r.results.base[key],current=r.results[name][key];
      assert.equal(prev.ids.length,key==='pooled'?18:6);
      assert.equal(current.ids.length,prev.ids.length);
      assert(prev.ids.includes(prev.leader)&&current.ids.includes(current.leader));
      if(prev.leader===current.leader)assert.equal(prev.value,current.value);
      return {a:prev.value,b:current.value,meta:r.meta,changed:prev.leader!==current.leader,
        common:current.ids.filter(id=>prev.ids.includes(id)).length/current.ids.length};
    });
    return {...summary(pairs),ci:interval(pairs,'fixed/'+key+'/'+name),changed:pairs.filter(e=>e.changed).length,
      overlap:rnd(mean(pairs.map(e=>e.common)))};
  };
  const outcomes={};
  for(const k of ['pooled','primary','counter','group']){
    outcomes[k]=Object.fromEntries(['selected','full'].map(name=>[name,measure(k,name,rows)]));
  }
  const byExam=Object.fromEntries([...new Set(rows.map(r=>r.meta.exam))].sort().map(exam=>[
    exam,measure('pooled','selected',rows.filter(r=>r.meta.exam===exam))]));
  const result={spec,runs,disjointFrom:seen.size,accounts:rows.length,games:rows.reduce((a,r)=>a+r.games,0),outcomes,byExam};
  write('fixed-report/fixed.json',result);
  write('fixed-report/evidence.json.gz',rows);
  const md=['# 編成生成だけを更新した場合','',
    '手札の重みを現行V9に固定。各方式で6案ずつ3系統を生成し、予選で選んだ1案を別乱数で再採点。学習・実時間比較とは異なる'+rows.length+'手持ち。','',
    '|編成案|更新|V9|更新後|変化率|95%信頼区間|改善 / 同等 / 低下 / 両方0|','|---|---|---:|---:|---:|---:|---:|'];
  for(const [k,arms] of Object.entries(outcomes))for(const [name,s] of Object.entries(arms)){
    const caption={pooled:'全18案',primary:'基本6案',counter:'別方針6案',group:'組み合わせ6案'}[k];
    md.push('|'+[caption,name==='selected'?'選定版':'最終版',rnd(s.a,1),rnd(s.b,1),s.relative+'%',
      s.ci.percent?.map(x=>rnd(x,2)+'%').join(' ～ ')??'算出不可',[s.win,s.tie,s.loss,s.empty].join(' / ')].join('|')+'|');
  }
  md.push('','両方0は両方式とも得点できなかった件数。重複する編成は同じ乱数での採点を共有。計測は対戦数を固定し、時間制限なし。');
  writeFileSync(root+'/fixed-report/summary.md',md.join('\n')+'\n');
  if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,md.join('\n')+'\n');
  console.log('V9_FIXED',JSON.stringify(result));
}
