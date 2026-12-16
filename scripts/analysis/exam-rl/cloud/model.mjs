import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import * as api from '../../../../artifacts/v9-cloud/runtime/api.mjs';

export {api};
export const rt={api,catalog:Object.fromEntries(api.cards.map(c=>[c.name,c]))};
export const digest=obj=>createHash('sha256').update(JSON.stringify(obj)).digest('hex');
export const parts=['formation','hand','groups'];
export const original=Object.fromEntries(parts.map(k=>[k,structuredClone(api[k])]));
export const fingerprint=()=>digest(parts.map(k=>api[k].models));
export const baseline=fingerprint();
export const outcome=t=>t.retired?0:Math.max(0,t.score);

// The simulator and search import the same JSON objects in this module.
// Change arrays in place, preserving any aliases held by an imported module.
export function install(patch={}){
  for(const kind of Object.keys(patch))assert(parts.includes(kind),kind);
  const assign=(dest,ref,x)=>{
    if(Array.isArray(ref)){
      assert(x.length===ref.length&&x.every(Number.isFinite));
      for(let i=0;i<x.length;i++)dest[i]=x[i];
    }else{
      assert.deepEqual(Object.keys(x).sort(),Object.keys(ref).sort());
      for(const k of Object.keys(ref))assign(dest[k],ref[k],x[k]);
    }
  };
  for(const kind of parts){
    for(const k of Object.keys(patch[kind]??{}))assert(Object.hasOwn(original[kind].models,k),k);
    for(const [key,values] of Object.entries(original[kind].models)){
      assign(api[kind].models[key],values,patch[kind]?.[key]??values);
    }
  }
  return fingerprint();
}
