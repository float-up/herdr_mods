import test from 'node:test';
import assert from 'node:assert/strict';
import { workerArgs, rpcArgs, parseRpc, launchSearch, pollSearch, cancelSearch } from '../mods/code-search/task.js';
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

test('worker argv preserves Unicode, shell metacharacters and comma globs; RPC validates transport', () => {
  const options = { root: '/repo/中文\npath', query: '$(touch x) " ;', include: ['*.{cc,h}'] };
  const args = workerArgs('source', 'token', options);
  assert.deepEqual(args.slice(0, 4), ['-c', 'source', 'run', 'token']);
  assert.deepEqual(JSON.parse(args[4]), options);
  assert.deepEqual(rpcArgs('rpc', 'token', 'stop'), ['-c', 'rpc', 'token', 'stop']);
  assert.throws(() => rpcArgs('rpc', 'token', 'shell'));
  assert.throws(() => parseRpc({ code: 0, stdout: '{}', truncated: true }), /不完整/);
  assert.throws(() => parseRpc({ code: 2, stdout: '', stderr: 'offline' }), /offline/);
  assert.throws(() => parseRpc({ code: 0, stdout: 'invalid' }));
});

test('launch tracks exit and error without rejecting the background task', async () => {
  const job = {}, wait = deferred();
  const running = launchSearch(job, () => wait.promise);
  assert.equal(job.exited, undefined); wait.resolve({ code: 2, stderr: 'missing rg' }); await running;
  assert.equal(job.exited, true); assert.equal(job.failure, 'missing rg');
  const thrown = {}; await launchSearch(thrown, () => { throw new Error('offline'); });
  assert.equal(thrown.exited, true); assert.match(thrown.failure, /offline/);
});

for (const phase of ['delay', 'rpc']) test(`poll discards obsolete results when cancelled during ${phase}`, async () => {
  const job = { started: 0 }, wait = deferred(); let current = true, calls = 0;
  const result = pollSearch(job, { current: () => current, now: () => 0,
    sleep: async () => { if (phase === 'delay') await wait.promise; },
    call: async () => { calls++; if (phase === 'rpc') await wait.promise; return { rows: ['stale'], done: true }; },
  });
  await Promise.resolve(); current = false; wait.resolve();
  assert.equal(await result, null); assert.equal(job.polling, false);
  assert.equal(calls, phase === 'rpc' ? 1 : 0);
});

test('poll is single-flight, waits after completion, and preserves file replace snapshots', async () => {
  const job = { started: 0 }, wait = deferred(), delays = []; let clock = 200;
  const deps = { current: () => true, now: () => clock, sleep: async ms => delays.push(ms), call: async () => wait.promise };
  const running = pollSearch(job, deps); await Promise.resolve();
  await assert.rejects(pollSearch(job, deps), /获取结果/);
  const batch = { replace: true, rows: [{ path: 'a' }], done: false };
  wait.resolve(batch); assert.equal(await running, batch);
  clock += 60;
  await pollSearch(job, { ...deps, elapsed: true, call: async () => ({ pending: true }) });
  assert.deepEqual(delays, [180, 120]);
});

test('pending startup has a bounded wait, but exited workers can still deliver a final batch', async () => {
  const deps = { current: () => true, sleep: async () => {}, now: () => 10001, call: async () => ({ pending: true }) };
  await assert.rejects(pollSearch({ started: 0 }, deps), /未就绪/);
  await assert.rejects(pollSearch({ started: 9999, exited: true }, deps), /未就绪/);
  assert.deepEqual(await pollSearch({ started: 0, exited: true }, { ...deps, call: async () => ({ done: true, rows: [] }) }), { done: true, rows: [] });
});

test('cancellation retries startup race, honours native close bounds and always releases web transport', async () => {
  let count = 0, released = 0; const delays = [];
  await cancelSearch({}, { call: async () => ({ pending: ++count < 3 }), sleep: async ms => delays.push(ms), release: () => released++ });
  assert.equal(count, 3); assert.deepEqual(delays, [100, 100]); assert.equal(released, 1);
  count = 0;
  await cancelSearch({}, { call: async () => { count++; return { pending: true }; }, sleep: async () => {}, attempts: 3, delay: 60 });
  assert.equal(count, 3);
  count = 0;
  await cancelSearch({}, { call: async () => { count++; return { pending: true }; } });
  assert.equal(count, 1);
  await cancelSearch({}, { call: async () => { throw new Error('lost'); }, release: () => released++ });
  assert.equal(released, 2);
  await cancelSearch({ exited: true }, { call: () => assert.fail('already exited'), release: () => released++ });
  assert.equal(released, 3);
});
