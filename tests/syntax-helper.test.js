import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
const build = spawnSync('cargo', ['build','--release','--locked','--manifest-path',new URL('../tools/syntax/Cargo.toml',import.meta.url).pathname], {encoding:'utf8'});
assert.equal(build.status,0,build.stderr);
const binary = new URL('../tools/syntax/target/release/herdr-syntax', import.meta.url).pathname;
async function launch() {
  const reservation=createServer(); reservation.listen(0,'127.0.0.1'); await once(reservation,'listening');
  const port=reservation.address().port; await new Promise(resolve=>reservation.close(resolve));
  const token=randomBytes(16).toString('hex');
  const child=spawn(binary,[String(port),token],{stdio:['ignore','pipe','ignore']});
  const exited=once(child,'exit');
  const [ready] = await once(child.stdout,'data');
  assert.equal(ready.toString().trim(),'ready');
  return {url:`http://127.0.0.1:${port}/${token}`,child,exited};
}
test('helper serves one authenticated memory request and exits', async()=>{
  const p=await launch();
  try {
    const response=await fetch(p.url,{method:'POST',body:JSON.stringify(['js','const α = "中文😀";'])});
    assert.equal(response.status,200);
    const spans=await response.json();
    assert.ok(spans.some(([start,end,kind])=>start===0&&end===5&&kind==='keyword'));
    assert.equal((await p.exited)[0],0);
    await assert.rejects(fetch(p.url,{method:'POST',body:'[]'}));
  } finally {p.child.kill();}
});
test('helper rejects a wrong token and oversized source without parsing',async()=>{
  for(const invalid of ['token','size']) {
    const p=await launch();
    try {
      await assert.rejects(fetch(invalid==='token'?p.url+'0':p.url,{method:'POST',body:JSON.stringify(['js',invalid==='size'?'x'.repeat(1024*1024+1):'const x=1;'])}));
      assert.notEqual((await p.exited)[0],0);
    } finally {p.child.kill();}
  }
});
test('unused helper expires instead of becoming a resident service',async()=>{
  const p=await launch();
  try {assert.notEqual((await p.exited)[0],0);} finally {p.child.kill();}
});
