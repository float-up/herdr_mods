import test from 'node:test';
import assert from 'node:assert/strict';
import { Features } from '../server/features.js';

test('web cancellation during poll drops the old response without stopping a replacement job', async () => {
  let resolvePoll;
  const polled = new Promise(resolve => { resolvePoll = resolve; });
  let pollReady;
  const entered = new Promise(resolve => { pollReady = resolve; });
  const calls = [], cores = [];
  const factory = () => {
    let finish;
    const core = {
      ready: Promise.resolve(),
      async call(method, params) {
        calls.push(params);
        if (params.argv[3] === 'run') return new Promise(resolve => { finish = resolve; });
        if (params.argv.at(-1) === 'poll') { pollReady(); return polled; }
        return { code: 0, stdout: Buffer.from('{"done":true}').toString('base64'), stderr: '' };
      },
      close() { this.closed = true; finish?.({ code: 0, stdout: '', stderr: '' }); },
    };
    cores.push(core); return core;
  };
  const features = new Features(factory), target = { root: '/repo', on: 'remote' };
  try {
    const first = await features.call('search.start', { target, query: 'old' });
    const waiting = features.call('search.poll', { target: { root: '/wrong', on: 'other' }, token: first.token });
    await entered;
    const second = await features.call('search.start', { target, query: 'new' });
    resolvePoll({ code: 0, stdout: Buffer.from('{"done":true,"rows":[{"path":"stale"}]}').toString('base64'), stderr: '' });
    assert.deepEqual(await waiting, { done: true, rows: [], reason: 'cancelled' });
    assert.equal(features.search.token, second.token);
    assert.equal(calls.find(c => c.argv.at(-1) === 'poll').on, 'remote');
    assert.equal(calls.find(c => c.argv.at(-1) === 'poll').cwd, '/repo');
  } finally { features.close(); }
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(cores.every(c => c.closed));
});

test('web empty query never starts a worker', async () => {
  const features = new Features(() => assert.fail('No connection for empty query'));
  assert.deepEqual(await features.call('search.start', { target: { root: '/repo' }, query: '  ' }), { token: null });
  features.close();
});

test('search polls reuse one control connection and release both connections on completion', async () => {
  const cores = []; let polls = 0;
  const features = new Features(() => {
    let finish;
    const core = { ready: Promise.resolve(), call: async (_method, params) => {
      if (params.argv[3] === 'run') return new Promise(resolve => { finish = resolve; });
      assert.equal(params.argv.at(-1), 'poll');
      return { code: 0, stdout: Buffer.from(JSON.stringify({ done: ++polls === 3, rows: [] })).toString('base64'), stderr: '' };
    }, close() { this.closed = true; finish?.({ code: 0, stdout: '', stderr: '' }); } };
    cores.push(core); return core;
  });
  const target = { root: '/repo' };
  try {
    const { token } = await features.call('search.start', { target, query: 'needle' });
    for (let i = 0; i < 3; i++) await features.call('search.poll', { target, token });
    assert.equal(cores.length, 2);
    assert.ok(cores.every(core => core.closed));
    assert.equal(features.search, null);
  } finally { features.close(); }
});

test('failed control transport is replaced for bounded stop cleanup', async () => {
  const cores = [];
  const features = new Features(() => {
    let finish;
    const core = { ready: Promise.resolve(), call: async (_method, params) => {
      if (params.argv[3] === 'run') return new Promise(resolve => { finish = resolve; });
      if (params.argv.at(-1) === 'poll') { core.closed = true; throw new Error('connection lost'); }
      return { code: 0, stdout: Buffer.from('{"done":true}').toString('base64'), stderr: '' };
    }, close() { this.closed = true; finish?.({ code: 0, stdout: '', stderr: '' }); } };
    cores.push(core); return core;
  });
  const target = { root: '/repo' };
  const { token } = await features.call('search.start', { target, query: 'needle' });
  await assert.rejects(features.call('search.poll', { target, token }), /connection lost/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cores.length, 3);
  assert.ok(cores.every(core => core.closed));
  features.close();
});
