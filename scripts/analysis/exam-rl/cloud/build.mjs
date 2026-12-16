// Test-only Vite entries: use the app's real simulator, scheduler and island runtime.
// The coordinator runs in Node instead of a browser. No app or weight file is edited.
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';
import {examAutoBestWorkerHostPlugin} from '../../../../build/examAutoBestWorkerHostPlugin.mts';

const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(here,'../../../..');
const output=path.join(root,'artifacts/v9-cloud/runtime');
const touched=new Set();
const replaceOnce=(source,needle,update)=>{
  assert.equal(source.split(needle).length,2,'Stale instrumentation: '+needle);
  return source.replace(needle,()=>update);
};
function observe(){
  return {name:'v9-comparison',enforce:'pre',transform(src,id){
    const p=id.replaceAll('\\','/');
    if(p.endsWith('/workers/examSearch.worker.ts')){
      touched.add('coordinator');
      src=replaceOnce(src,'const baseNonce = '+String.fromCharCode(96)+'${Date.now()}:${Math.random()}'+String.fromCharCode(96)+';','const baseNonce = data.benchNonce;');
      src=replaceOnce(src,'chooseIslandCount(cores, memory);','(data.benchLanes ?? chooseIslandCount(cores, memory));');
      return replaceOnce(src,"new Worker(new URL('./examSearchIsland.worker.ts', import.meta.url), { type: 'module' })","new Worker('node-island')");
    }
    if(p.endsWith('/domain/examSearch/v9Hand.ts')){
      touched.add('controller');
      return replaceOnce(src,'this.update(w);','this.update(w); globalThis.__observeV9?.(this);');
    }
    if(p.endsWith('/workers/examSearchIslandRuntime.ts')){
      touched.add('island');
      return replaceOnce(src,'engine ??= createResourceBattleHost(quick);',
        'engine ??= globalThis.__traceV9(createResourceBattleHost(quick));');
    }
  }};
}
fs.mkdirSync(output,{recursive:true});
for(const [name,input] of [['api',path.join(here,'api.ts')],['coordinator',path.join(root,'src/workers/examSearch.worker.ts')]]){
  const {output:files}=await build({root,configFile:false,publicDir:false,logLevel:'error',
    plugins:[observe(),examAutoBestWorkerHostPlugin()],
    resolve:{alias:{'@':path.join(root,'src')}},
    build:{outDir:output,copyPublicDir:false,emptyOutDir:false,ssr:input,
      rollupOptions:{output:{format:'es',inlineDynamicImports:true,entryFileNames:name+'.mjs'}}}});
  assert.equal(files.filter(f=>f.isEntry).length,1);
}
assert.deepEqual([...touched].sort(),['controller','coordinator','island']);
console.log('Compiled the search coordinator, six-lane runtime and battle simulator.');
