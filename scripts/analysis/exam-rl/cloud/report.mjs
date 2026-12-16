import assert from 'node:assert/strict';
import {diagnostics} from './diagnostics.mjs';
import {writeFileSync,appendFileSync} from 'node:fs';
import {digest} from './model.mjs';
import {spec,model,precheck,rowsFor,marks,replicates,partitions,design,selected,arms,nonce,verifyInput,fingerprints} from './experiment.mjs';
import {account,sparse,panel} from './panel.mjs';
import {runner,root,read,write,mean} from './io.mjs';
import {rnd,summary,compare,byAccount,splitBy,pairedChecks,score,group} from './paired.mjs';

pairedChecks();
const rows=[],hosts=[],ids=new Set(),rosters=new Set(),entries=design.filter(selected);
const frozen=digest(model);
for(let g=0;g<partitions;g++){
  const chunk=read('rows/part-'+g+'.json.gz');
  assert.equal(chunk.g,g);
  assert.equal(chunk.frozen,frozen);assert.deepEqual(chunk.spec,spec);
  assert.deepEqual(chunk.fingerprints,fingerprints);
  const expected=rowsFor(g);
  assert.equal(chunk.rows.length,expected.length*replicates);
  hosts.push({g,host:chunk.host,searchSeconds:chunk.seconds,auditSeconds:chunk.auditSeconds});
  for(const [i,r] of chunk.rows.entries()){
    const {meta,seed,order,scores,audits}=r;
    const example=expected[Math.floor(i/replicates)];
    assert.deepEqual(meta,account(spec,example).meta);verifyInput(meta);
    assert.equal(seed,i%replicates);assert.deepEqual(order,arms(example,seed));
    assert.equal(r.nonce,nonce(meta,seed));
    assert(!ids.has(r.nonce));ids.add(r.nonce);rosters.add(meta.roster);
    assert.equal(new Set(Object.values(audits).map(a=>a.prefix)).size,1);
    for(const name of order){
      const z=scores[name];
      assert(z.calls>0&&z.total>=z.calls&&z.lanes===6);
      assert(z.peak.every((x,k)=>x>=0&&(!k||x>=z.peak[k-1])));
      assert.equal(z.key,fingerprints[name]);
      assert.equal(digest(z.candidate),audits[name].action);
      assert.equal(z.throughput.at(-1),z.calls);
    }
    for(const [arm,a] of Object.entries(audits)){
      assert.equal(a.key,fingerprints[arm]);
      const blocks=precheck?3:sparse(meta)?spec.rareBlocks:spec.blocks;
      const c=scores[arm.startsWith('fixed')?'base':arm].candidate;
      assert.equal(a.action,digest(c));
      assert.equal(a.games,c?blocks*300:0);
      assert.equal(a.peaks.length,a.games/300);
      assert(a.peaks.every((x,i)=>Number.isFinite(x)&&x>=a.peaks30[i]));
    }
    rows.push(r);
  }
}
rows.sort((x,y)=>x.meta.id-y.meta.id||x.seed-y.seed);
assert.equal(rows.length,entries.length*replicates);
assert.equal(rosters.size,entries.length);
assert.equal(new Set(rows.map(r=>r.audits.base.prefix)).size,rows.length);
const unique=rows.filter(r=>!r.seed).map(r=>r.meta);
const names=[...new Set(rows.flatMap(r=>r.order))];
const others=[...new Set(rows.flatMap(r=>Object.keys(r.audits)))].filter(k=>k!=='base'&&k!=='classic');
const map=(xs,fn)=>Object.fromEntries(xs.map(k=>[k,fn(k)]));
function timing(name){
  const a=rows.filter(r=>r.scores[name]),zs=a.map(r=>r.scores[name]);
  const deadlines=name==='classic'?[...marks,30000,60000,180000]:marks;
  const duration=zs.map(r=>r.ms).sort((a,b)=>a-b);
  const first=zs.filter(x=>x.first!==null).map(r=>r.first).sort((a,b)=>a-b);
  return {n:zs.length,elapsed:rnd(mean(duration),1),p95:rnd(duration[Math.floor(.95*duration.length)],1),
    missing:zs.filter(x=>!x.candidate).length,late:zs.filter(x=>x.ms>deadlines.at(-1)).length,
    firstMedian:first.length?rnd(first[first.length>>1],1):null,
    peak:deadlines.map((_,i)=>rnd(mean(zs.map(x=>x.peak[i])),1)),
    calls:deadlines.map((_,i)=>rnd(mean(zs.map(x=>x.throughput[i])),1)),
    usesNew:zs.filter(x=>x.newCards>0).length,usesFour:zs.filter(x=>x.cost===4).length,
    changedRoute:zs.filter(x=>x.route?.changed).length,
    differentRoster:a.filter(r=>r.scores.base.action?.roster!==r.scores[name].action?.roster).length,
    differentLoadout:a.filter(r=>r.scores.base.action?.loadout!==r.scores[name].action?.loadout).length,
    changedCandidate:a.filter(r=>r.audits.base.action!==r.audits[name].action).length};
}
const compareAll=map(others,k=>compare(rows,k));
const selector=precheck?'repeat':'both';
const slices={};
for(const k of [selector,...(precheck?[]:['full'])]){
  const p=byAccount(rows,k);
  const byCategory=group(p,e=>e.meta.category);
  slices[k]={categories:splitBy(rows,k,x=>x.category),exam:splitBy(rows,k,x=>x.exam),
    growth:splitBy(rows,k,x=>x.growth),style:splitBy(rows,k,x=>x.style),
    budget:splitBy(rows,k,x=>x.budget),levels:splitBy(rows,k,x=>x.levels),
    size:splitBy(rows,k,x=>x.ssr<134?'100-133':x.ssr<168?'134-167':'168-200'),
    seed:map([...new Set(rows.map(r=>r.seed))],s=>summary(byAccount(rows.filter(r=>r.seed===s),k))),
    stability:map(Object.keys(byCategory),key=>compare(rows.filter(r=>r.meta.category===key),k).stable),
    order:map(['first','second'],side=>{
      const subset=rows.filter(r=>(r.order.indexOf(k)<r.order.indexOf('base'))===(side==='first'));
      return subset.length?summary(subset.map(r=>({a:score(r.audits.base),b:score(r.audits[k])}))):null;
    })};
}
const fixedScope={};
for(const arm of ['fixed','fixedAll']){
  const active=rows.filter(r=>r.audits[arm]?.route?.changed);
  if(active.length)fixedScope[arm]={activePairs:active.length,...compare(active,arm)};
}
const time=map(names,timing);
const meta={hands:entries.length,pairs:rows.length,lanes:6,seconds:10,marks,
  exams:[...new Set(unique.map(m=>m.exam))],sizes:new Set(unique.map(m=>m.ssr)).size,
  minimumNewSSR:Math.min(...unique.map(m=>m.newer)),cadence:replicates,
  budget4:unique.filter(x=>x.budget===4).length,levels10:unique.filter(x=>x.levels===10).length,
  searches:rows.reduce((n,r)=>n+r.order.length,0),audits:rows.reduce((n,r)=>n+Object.values(r.audits).reduce((s,a)=>s+a.games,0),0),
  calls:rows.reduce((n,r)=>n+Object.values(r.scores).reduce((s,z)=>s+z.calls,0),0),
  runs:[...new Set(hosts.map(h=>h.host.run))],runnerCPUs:[...new Set(hosts.map(h=>h.host.cpus))]};
if(spec.focus){
  // No repeated owners across the exploratory and confirmation studies.
  const used=new Set();
  for(const [namespace,rounds] of [['v9-extra-20261216-blind-a',1],['v9-extra-20261216-fixed-b',1],['v9-extra-20261216-fixed-c',3]]){
    for(const e of panel({namespace,rounds}))used.add(account(spec,e).meta.roster);
  }
  assert.equal(used.size,960);
  assert(unique.every(x=>!used.has(x.roster)));
  assert.equal(unique.filter(sparse).length,128);
  assert.equal(unique.filter(x=>x.exam.endsWith('統一木DF')).length,64);
  meta.disjointFrom=used.size;
}
const extra=precheck?{}:{selectedVsFull:compare(rows,'both','full'),thirty:compare(rows,'both','base',30),
  fullThirty:compare(rows,'full','base',30)};
if(!precheck)extra.diagnostics=diagnostics(rows);
if(spec.focus)extra.focus=map(['both','full','fixed','fixedAll'],name=>({
  attack:compare(rows.filter(r=>sparse(r.meta)),name),
  wood:compare(rows.filter(r=>!sparse(r.meta)),name)
}));
if(time.classic)extra.legacy=map(precheck?['base']:['base','both','full'],k=>compare(rows,k,'classic'));
const report={runner:runner(),spec,meta,frozen,training:model?.summary??null,hosts,time,comparisons:compareAll,extra,fixedScope,slices};
write('report/report.json',report);
write('report/raw.json.gz',rows);
write('report/model.json',model);

const csv=fields=>fields.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',');
const raw=[csv(['account','exam','ssr','new_ssr','ownership','growth','max_breaks','max_levels','seed','arm','order','score300','score30','battles',
  'peak1','peak3','peak5','peak10','peak30','peak60','peak180','calls1','calls3','calls5','calls10','calls30','calls60','calls180','end_ms','first_ms','spent','new_cards','policy','weights_changed','recommendation_sha256'])];
for(const {meta:m,seed,order,scores,audits} of rows)for(const [name,a] of Object.entries(audits)){
  const z=scores[name],c=z??scores.base;
  raw.push(csv([m.id,m.exam,m.ssr,m.newer,m.style,m.growth,m.budget,m.levels,seed,name,z?order.indexOf(name)+1:'',
    rnd(score(a)),rnd(score(a,30)),a.games,...Array.from({length:7},(_,i)=>z?.peak[i]),...Array.from({length:7},(_,i)=>z?.throughput[i]),z?rnd(z.ms,2):'',z?.first?rnd(z.first,2):'',
    c.cost,c.newCards,c.candidate?.policy,Number(!!a.route?.changed),a.action]));
}
writeFileSync(root+'/report/searches.csv','\ufeff'+raw.join('\r\n')+'\r\n');
const compact=[csv(['id','exam','ssr','style','growth','breaks','levels','v9','updated','change','percentage','result','seeds'])];
for(const x of byAccount(rows,selector)){
  compact.push(csv([x.meta.id,x.meta.exam,x.meta.ssr,x.meta.style,x.meta.growth,x.meta.budget,x.meta.levels,rnd(x.a),rnd(x.b),rnd(x.b-x.a),
    x.a?rnd((x.b/x.a-1)*100):'',x.result,x.seeds.map(t=>rnd(t.b-t.a,2)).join('/')]));
}
writeFileSync(root+'/report/accounts.csv','\ufeff'+compact.join('\r\n')+'\r\n');
const labels={base:'現行V9',both:'選定した更新',full:'すべて最終段階',formation:'編成だけ最終段階',hand:'手札だけ最終段階',
  repeat:'現行V9再実行',fixed:'同じ編成で手札のみ選定',fixedAll:'同じ編成で手札のみ最終段階'};
const table=[
  '# '+(precheck?'V9再実行の確認':'V9の追加学習と10秒探索'),
  '',meta.hands+'手持ち、各'+replicates+'乱数。各方式とも6ワーカー、1台で順番に実行。V9系は10秒時点の推薦を別の乱数で採点。',
  '','## 推薦編成の300戦最高点の平均','',
  '|方式|手持ち|現行V9点数|更新後点数|差|変化率|95%信頼区間|改善 / 同等 / 低下 / 両方0|',
  '|---|---:|---:|---:|---:|---:|---:|---:|',
  ...others.map(k=>{const s=compareAll[k];return '|'+[labels[k],s.n,rnd(s.a,1),rnd(s.b,1),rnd(s.delta,1),s.relative+'%',
    s.ci.percent?.map(x=>rnd(x,3)+'%').join(' ～ ')??'算出不可',[s.win,s.tie,s.loss,s.empty].join(' / ')].join('|')+'|';}),
  '','同じ手持ちの乱数を平均して1件とし、±0.5%を同等と判定。区間は試験枠ごとに手持ちを復元抽出した1万回の結果。',
  '','## 探索中の最高点の平均','',
  '|方式|実行数|1秒|3秒|5秒|10秒|10秒の平均戦闘数|10秒で推薦なし|',
  '|---|---:|---:|---:|---:|---:|---:|---:|',
  ...names.filter(k=>k!=='classic').map(k=>{const t=time[k];return '|'+[labels[k],t.n,...t.peak,t.calls.at(-1),t.missing].join('|')+'|';}),
  ...(spec.focus?['','## 別の手持ちでの再確認','',
    '|試験|更新|手持ち|変化率|95%信頼区間|改善 / 同等 / 低下|','|---|---|---:|---:|---:|---:|',
    ...Object.entries(extra.focus).flatMap(([name,parts])=>Object.entries(parts).map(([k,r])=>'|'+[
      k==='attack'?'統一全ATK':'統一木DF',labels[name],r.n,r.relative+'%',r.ci.percent?.map(x=>rnd(x,3)+'%').join(' ～ ')??'算出不可',
      [r.win,r.tie,r.loss].join(' / ')].join('|')+'|'))]:[]),
  ...(time.classic?['','## 従来3分との比較','','追加凸・追加レベルともに0、最初の探索乱数だけを使用。従来も6ワーカー。',
    ...Object.entries(extra.legacy).map(([name,s])=>'- '+labels[name]+' は '+s.n+'件中 '+(s.win+s.tie)+'件が同等以上。平均差 '+s.delta+' 点。')]:[]),
  '','探索中は通常の戦闘の最高点。推薦の評価には探索と独立した乱数を使用。計測対象にブラウザ描画は含めない。',''
].join('\n');
writeFileSync(root+'/report/summary.md',table);
if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,table);
console.log('V9_REPORT',JSON.stringify(report));
for(let i=0;i<compact.length;i+=25)console.log('V9_ACCOUNTS',JSON.stringify(compact.slice(i,i+25)));
console.log('V9_REPORT_DIGEST',digest(report));
