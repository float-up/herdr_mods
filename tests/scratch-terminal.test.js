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
  AGENT_CLOSE_CONFIRM_MS,
  isAgentTab,
  decideAgentTabClose,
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

test('decideAgentTabClose requires second Cmd+W within window for agent tabs only', () => {
  const empty = { tabId: null, expiresAt: 0 };

  // Non-agent tab closes immediately on first Cmd+W
  assert.equal(decideAgentTabClose('tb-shell', false, empty, 1000).action, 'close');

  // Agent tab requires confirmation on first Cmd+W
  const first = decideAgentTabClose('tb-agent', true, empty, 1000, AGENT_CLOSE_CONFIRM_MS);
  assert.equal(first.action, 'confirm');
  assert.equal(first.nextGuard.tabId, 'tb-agent');
  assert.equal(first.nextGuard.expiresAt, 4000);

  // Second Cmd+W within 3s on same tab closes and resets guard
  const second = decideAgentTabClose('tb-agent', true, first.nextGuard, 2500, AGENT_CLOSE_CONFIRM_MS);
  assert.equal(second.action, 'close');
  assert.equal(second.nextGuard.tabId, null);

  // Second Cmd+W after 3s timeout asks again
  const expired = decideAgentTabClose('tb-agent', true, first.nextGuard, 4500, AGENT_CLOSE_CONFIRM_MS);
  assert.equal(expired.action, 'confirm');

  // Switching to another agent tab resets confirmation for the new tab
  const other = decideAgentTabClose('tb-agent-2', true, first.nextGuard, 2000, AGENT_CLOSE_CONFIRM_MS);
  assert.equal(other.action, 'confirm');
  assert.equal(other.nextGuard.tabId, 'tb-agent-2');
});
