import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCRATCH_LABEL_KEY,
  SCRATCH_LABEL_VALUE,
  resolveScratchOrigin,
  buildHcRunArgs,
  parseRunAddress,
  isScratchTerminal,
  findLiveScratchTerminal,
  shortenCwd,
} from '../mods/scratch-terminal/model.js';
import {
  isAgentTab,
} from '../mods/scratch-close/model.js';

test('resolveScratchOrigin detects local and remote machine and cwd from focused pane or space', () => {
  const spaces = [
    { id: 's-local', active: false, machine: null, folder: '/Users/me/proj', name: 'proj', tabs: [{ id: 't1' }] },
    { id: 'dev/s1', active: true, machine: 'dev', folder: '/workspace', name: 'dev', tabs: [{ id: 'dev/t1' }] },
  ];
  const panes = [
    { pane: 'p1', tab: 't1', cwd: '/Users/me/proj/sub' },
    { pane: 'dev/p1', tab: 'dev/t1', cwd: '/workspace/app' },
  ];

  const remote = resolveScratchOrigin(spaces, panes, { space: 'dev/s1', pane: 'dev/p1', cwd: '/workspace/app' });
  assert.deepEqual(remote, { machine: 'dev', cwd: '/workspace/app', space: 'dev/s1', spaceName: 'dev' });

  const localFallback = resolveScratchOrigin(spaces, panes, { space: 's-local', pane: null, cwd: null });
  assert.deepEqual(localFallback, { machine: null, cwd: '/Users/me/proj/sub', space: 's-local', spaceName: 'proj' });
});

test('buildHcRunArgs constructs ephemeral detached hc run invocation', () => {
  const localArgs = buildHcRunArgs({ machine: null, cwd: '/tmp/work' });
  assert.deepEqual(localArgs, [
    'run', '--json', '--bg', '--rm', '--no-parent', '--no-notify',
    '--label', `${SCRATCH_LABEL_KEY}=${SCRATCH_LABEL_VALUE}`,
    '--cwd', '/tmp/work',
  ]);

  const remoteArgs = buildHcRunArgs({ machine: 'devbox', cwd: '' });
  assert.deepEqual(remoteArgs, [
    'run', '--json', '--bg', '--rm', '--no-parent', '--no-notify',
    '--label', `${SCRATCH_LABEL_KEY}=${SCRATCH_LABEL_VALUE}`,
    '--on', 'devbox',
  ]);
});

test('parseRunAddress parses hc run JSON and qualifies remote addresses when needed', () => {
  assert.equal(parseRunAddress('{"address":"t9","state":"live"}\n', null), 't9');
  assert.equal(parseRunAddress('{"address":"t9","state":"live"}\n', 'devbox'), 'devbox/t9');
  assert.equal(parseRunAddress('{"address":"devbox/t9","state":"live"}\n', 'devbox'), 'devbox/t9');
  assert.equal(parseRunAddress('invalid', null), null);
});

test('isScratchTerminal and findLiveScratchTerminal identify scratch terminals via label or registry', () => {
  const terms = [
    { address: 't1', state: 'live', labels: { 'herdr.space': 's1' } },
    { address: 'dev/t8', state: 'live', labels: { [SCRATCH_LABEL_KEY]: SCRATCH_LABEL_VALUE } },
    { address: 't2', state: 'exited', labels: { [SCRATCH_LABEL_KEY]: SCRATCH_LABEL_VALUE } },
  ];
  const reg = new Map([['t9', 'ov-9']]);

  assert.equal(isScratchTerminal('t1', terms, reg), false);
  assert.equal(isScratchTerminal('dev/t8', terms, reg), true);
  assert.equal(isScratchTerminal('t9', terms, reg), true);
  assert.equal(findLiveScratchTerminal(terms, reg)?.address, 'dev/t8');
  assert.equal(shortenCwd('/Users/me/work/app', '/Users/me'), '~/work/app');
  assert.equal(shortenCwd('/Users/me', '/Users/me'), '~');
});

test('isAgentTab detects tabs running agents via agents() or panes()', () => {
  const agents = [{ tab: 'tb-codex', status: 'working' }];
  const panes = [
    { tab: 'tb-shell', program: { agent: false }, app: null, status: null },
    { tab: 'tb-claude', program: { agent: true }, app: 'claude-code', status: 'idle' },
  ];
  assert.equal(isAgentTab('tb-codex', agents, panes), true);
  assert.equal(isAgentTab('tb-claude', agents, panes), true);
  assert.equal(isAgentTab('tb-shell', agents, panes), false);
  assert.equal(isAgentTab(null, agents, panes), false);
});

test('quit leaves a historical app name but shell tabs no longer require confirmation', () => {
  const shell = { tab: 'tab', terminal: 'remote/t6', program: { shell: true, agent: false }, app: 'codex', status: null };
  assert.equal(isAgentTab('tab', [], [shell]), false);
  assert.equal(isAgentTab('tab', [{ tab: 'tab', address: 'remote/t6', status: 'idle' }], [shell]), false);
  assert.equal(isAgentTab('tab', [], [{ ...shell, status: 'idle' }]), false);
  assert.equal(isAgentTab('tab', [], [{ ...shell, program: { agent: false, shell: false } }]), false);
  assert.equal(isAgentTab('tab', [], [shell, { tab: 'tab', program: { agent: true }, status: 'idle' }]), true);
  assert.equal(isAgentTab('tab', [{ tab: 'other', status: 'working' }], [shell]), false);
});

test('working, blocked, done and idle agents retain protection', () => {
  for (const status of ['working', 'blocked', 'done', 'idle']) {
    assert.equal(isAgentTab('tab', [], [{ tab: 'tab', program: { shell: false }, status }]), true);
  }
});
