// Reconcile the three independently produced reports without rerunning
// a simulator. Never import code from the downloaded data artifacts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {read,write,runner,root,mean} from './io.mjs';
import {summary,interval,rnd,byAccount,compare,group,label,score} from './paired.mjs';

const spec=JSON.parse(fs.readFileSync(new URL('./review.json',import.meta.url)));
if(process.argv[2]==='plan'){
  for(const k of ['timed','initial','replication']){
    assert(Number.isSafeInteger(spec[k])&&spec[k]>0);
    fs.appendFileSync(process.env.GITHUB_OUTPUT,k+'='+spec[k]+'\n');
  }
  process.exit(0);
}
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const ref=read('timed/report.json'),model=read('timed/model.json'),raw=read('timed/raw.json.gz');
assert.equal(hash(model),ref.frozen);
assert.equal(ref.runner.run,String(spec.timed));
assert.equal(ref.meta.pairs,raw.length);
const seen=new Set();
for(const rows of Object.values(group(raw,r=>r.meta.id))){
  assert.equal(rows.length,ref.meta.cadence);
  assert.equal(new Set(rows.map(r=>r.meta.roster)).size,1);
  seen.add(rows[0].meta.roster);
}
assert.equal(seen.size,ref.meta.hands);
for(const r of raw){
  assert.equal(new Set(Object.values(r.audits).map(a=>a.prefix)).size,1);
  assert.equal(new Set(r.order).size,r.order.length);
  for(const name of r.order){
    const s=r.scores[name],a=r.audits[name];
    assert.equal(s.lanes,6);
    assert.equal(a.key,s.key);assert.equal(a.action,hash(s.candidate));
    assert.equal(a.peaks.length*300,a.games);
  }
}
const many=(pairs,tag)=>({...summary(pairs),ci:interval(pairs,tag)});
function effect(pairs,tag){
  const wins=pairs.filter(p=>p.a===0&&p.b>0),losses=pairs.filter(p=>p.a>0&&p.b===0);
  const positive=pairs.filter(p=>p.a>0&&p.b>0);
  const n=pairs.length;
  return {all:many(pairs,tag),zeroToPositive:wins.length,positiveToZero:losses.length,
    zeroShift:rnd([...wins,...losses].reduce((s,p)=>s+p.b-p.a,0)/n),
    bothScored:positive.length?many(positive,tag+'/positive'):null};
}
const fixed={};
for(const file of ['initial','replication']){
  const result=read(file+'/fixed.json'),rows=read(file+'/evidence.json.gz');
  assert.equal(result.spec.frozen,ref.frozen);
  assert(result.runs.every(r=>r.run===String(spec[file])));
  assert.equal(rows.length,result.accounts);
  for(const r of rows){assert(!seen.has(r.meta.roster));seen.add(r.meta.roster);}
  const effects={};
  for(const name of ['pooled','primary','counter','group']){
    const pairs=rows.map(r=>({meta:r.meta,a:r.results.base[name].value,b:r.results.selected[name].value}));
    const value=effect(pairs,file+'/'+name);
    assert.equal(value.all.delta,result.outcomes[name].selected.delta);
    assert.equal(value.all.n,result.outcomes[name].selected.n);
    effects[name]=value;
  }
  fixed[file]=effects;
}
const timed={};
for(const [key,control] of [['both','fixed'],['full','fixedAll']]){
  const pairs=byAccount(raw,key);
  const impact=effect(pairs,'sensitivity/'+key);
  assert.equal(impact.all.delta,ref.comparisons[key].delta);
  const choice=compare(raw,key,control);
  // Apply new hand weights to the old recommendation first. The second
  // term includes search, changed plans and interaction between policies.
  assert(Math.abs(choice.delta+ref.comparisons[control].delta-impact.all.delta)<.0003);
  const perExam={};
  for(const [exam,rows] of Object.entries(group(pairs,p=>p.meta.exam)))perExam[exam]=many(rows,key+'/exam/'+exam);
  timed[key]={impact,choice,hand:ref.comparisons[control],perExam};
}
const sample=raw.filter(r=>r.scores.classic);
const matched={};
if(sample.length){
  assert(sample.every(r=>!r.meta.budget&&!r.meta.levels&&r.seed===0));
  for(const arm of ['classic','base','both','full']){
    const series=sample.map(r=>r.scores[arm]);
    const times=arm==='classic'?[1,3,5,10,30,60,180]:[1,3,5,10];
    const reference=sample.map(r=>r.scores.classic.peak.at(-1));
    matched[arm]={n:sample.length,times,
      peak:times.map((_,i)=>rnd(mean(series.map(s=>s.peak[i])),1)),
      calls:times.map((_,i)=>rnd(mean(series.map(s=>s.throughput[i])),1)),
      rate:times.map((_,i)=>{
        const vals=series.flatMap((s,j)=>reference[j]>0?[s.peak[i]*100/reference[j]]:[]);
        return vals.length?rnd(mean(vals),2):null;
      }),ratesN:reference.filter(x=>x>0).length};
  }
}
const timing={};
for(const arm of ['both','full','repeat']){
  const relevant=raw.filter(r=>r.scores[arm]);
  const clusters=Object.values(group(relevant,r=>r.meta.id));
  const effectAt=(metric,name)=>{
    const pairs=clusters.map(rs=>({meta:rs[0].meta,a:mean(rs.map(r=>metric(r.scores.base))),b:mean(rs.map(r=>metric(r.scores[arm])))}));
    return many(pairs,arm+'/'+name);
  };
  timing[arm]={
    moments:[1,3,5,10].map((seconds,i)=>({seconds,peak:effectAt(s=>s.peak[i],'peak'+seconds),
      positiveBeforeDeadline:effectAt(s=>Number(s.peak[i]>0),'nonzero'+seconds)})),
    first:effectAt(s=>s.first??10000,'first')
  };
}
const versusClassic={};
if(sample.length){
  const labelFor=(r,k)=>label(score(r.audits.classic),score(r.audits[k]));
  for(const r of sample){
    const key=labelFor(r,'base')+'-to-'+labelFor(r,'both');
    versusClassic[key]=(versusClassic[key]??0)+1;
  }
}
const others=raw.filter(r=>r.meta.category!=='unified/ATTACK');
const outsideUnifiedAttack=others.length?compare(others,'both'):null;
const summaryData={spec,runner:runner(),accounts:seen.size,matched,timed,fixed,timing,versusClassic,outsideUnifiedAttack};
write('review/sensitivity.json',summaryData);
const md=['# 追加学習の効果の確認','',seen.size+'手持ちで所有・育成データの重複なし。3つの実験の学習モデル識別子と全推薦の照合に成功。','',
  '## 現行V9からの平均点差','',
  '|更新版|同じ推薦で手札だけ変更|推薦変更を含む残りの差|合計|','|---|---:|---:|---:|'];
for(const [k,row] of Object.entries(timed))md.push('|'+[k==='both'?'選定版':'全更新版',row.hand.delta,row.choice.delta,row.impact.all.delta].join('|')+'|');
if(sample.length){
  md.push('','## 追加育成なしの同じ'+sample.length+'件で探索中に得た最高点の平均','','|方式|1秒|3秒|5秒|10秒|30秒|60秒|180秒|','|---|---:|---:|---:|---:|---:|---:|---:|');
  for(const [k,row] of Object.entries(matched))md.push('|'+[{classic:'従来3分',base:'現行V9',both:'選定版',full:'全更新版'}[k],
    ...Array.from({length:7},(_,i)=>row.peak[i]??'—')].join('|')+'|');
}
md.push('','## 編成単体の追試での平均点差','','|候補|全件|0点から得点|得点から0点|両方式が得点できた場合|','|---|---:|---:|---:|---:|');
for(const [k,x] of Object.entries(fixed.replication))md.push('|'+[{primary:'基本6案',counter:'別方針6案',group:'組み合わせ6案',pooled:'全18案'}[k],
  x.all.delta,x.zeroToPositive,x.positiveToZero,x.bothScored?.delta].join('|')+'|');
md.push('','両方式が得点できた場合の集計は、0点の影響を調べるための補足。全件を含む比較を主指標とする。');
fs.writeFileSync(root+'/review/summary.md',md.join('\n')+'\n');
fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,md.join('\n')+'\n');
console.log('V9_REVIEW',JSON.stringify(summaryData));
