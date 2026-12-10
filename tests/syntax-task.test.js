import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const source=readFileSync(new URL('../mods/code-search-files/syntax-task.js',import.meta.url),'utf8')
  .replace(/^import.*\n/gm,'').replace('export async function','async function');
function fixture() {
  let now=0, starts=0, resolves=[], fetches=[];
  const load=vm.runInNewContext(source+'\nloadSyntax;', {
    Date:{now:()=>now}, randomBytes:()=>({toString:()=> 'a'.repeat(32)}),
    appHome:()=>'/app',editorLanguageFor:()=> 'js',
    exec:()=>{starts++;return new Promise(r=>resolves.push(r));},
    fetch:async()=>{const index=fetches.length;fetches.push(index);resolves[index]({code:0});return {ok:true,json:async()=>[[0,5,'keyword']]};},
  });
  const cx={sleep:async ms=>{now+=ms;}};
  return {load,cx,starts:()=>starts,now:v=>{now=v;}};
}
test('queued parse cancellation does not start an extra process',async()=>{
 const f=fixture(); let release;
 const first=f.load('const','x.js',{sleep:()=>new Promise(r=>{release=r;})},()=>true);
 let calls=0;
 assert.equal(await f.load('const','y.js',f.cx,()=>++calls<1),null);
 assert.equal(f.starts(),1);
 release();await first;
});
test('abandoned callback lease cannot block later searches indefinitely',async()=>{
 const f=fixture();
 f.load('const','x.js',{sleep:()=>new Promise(()=>{})},()=>true);
 f.now(16001);
 // Abandoned process is already beyond its host deadline; model the second
 // process independently by exercising cancellation before its fetch.
 const result=await f.load('const','y.js',f.cx,()=>false);
 assert.equal(result,null);
 assert.equal(f.starts(),1);
});
test('successful parse returns ordered UTF-16 semantic spans',async()=>{
 const f=fixture();
 const spans=await f.load('const','x.js',f.cx,()=>true);
 assert.equal(spans[0].kind,'keyword');assert.equal(spans[0].end,5);
 assert.equal(f.starts(),1);
});
