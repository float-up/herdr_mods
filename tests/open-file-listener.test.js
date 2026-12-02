import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPEN_FILE_LABEL,
  parentDir,
  parseOpenFileLabel,
  resolveTerminalTarget,
  computeContextCwd,
  collectPendingOpenRequests,
} from '../mods/git-tabs/open-file-model.js';

test('parseOpenFileLabel validates open file, open dir, close, and rejects invalid inputs', () => {
  const fileReq = parseOpenFileLabel(JSON.stringify({
    v: 1,
    id: 'abc123',
    action: 'open',
    kind: 'file',
    path: '/repo/src/main.cc',
    cwd: '/repo',
    line: 42,
    col: 8,
    blame: true,
    focus: false,
  }));
  assert.deepEqual(fileReq, {
    id: 'abc123',
    action: 'open',
    kind: 'file',
    path: '/repo/src/main.cc',
    cwd: '/repo',
    line: 42,
    col: 8,
    blame: true,
    focus: false,
  });

  const dirReq = parseOpenFileLabel(JSON.stringify({
    v: 1,
    id: 'dir1',
    action: 'open',
    kind: 'dir',
    path: '/repo/src',
    line: 99,
    blame: true,
  }));
  assert.deepEqual(dirReq, {
    id: 'dir1',
    action: 'open',
    kind: 'dir',
    path: '/repo/src',
    cwd: null,
    line: null,
    col: null,
    blame: false,
    focus: true,
  });

  assert.deepEqual(parseOpenFileLabel('{"id":"c1","action":"close"}'), { id: 'c1', action: 'close' });
  assert.equal(parseOpenFileLabel('not-json'), null);
  assert.equal(parseOpenFileLabel('{"id":"","action":"open","path":"/a"}'), null);
  assert.equal(parseOpenFileLabel('{"id":"x","action":"open","path":"relative/a.cc"}'), null);
  assert.equal(parseOpenFileLabel('{"id":"x","action":"delete","path":"/a"}'), null);
});

test('resolveTerminalTarget resolves local, remote, sub-agent parent, and label fallbacks', () => {
  const spaces = [
    { id: 'sp-local', machine: null, folder: '/Users/dev/app', active: false, tabs: [{ id: 'tb-1', active: true }] },
    { id: 'box/sp-r', machine: 'box', folder: '/home/dev/repo', active: true, tabs: [{ id: 'box/tb-r1', active: false }, { id: 'box/tb-r2', active: true }] },
  ];
  const panes = [
    { pane: 'p1', terminal: 't1', tab: 'tb-1', cwd: '/Users/dev/app' },
    { pane: 'box/p2', terminal: 'box/t5', tab: 'box/tb-r1', cwd: '/home/dev/repo/sub' },
  ];
  const terminals = [
    { address: 't1', cwd: '/Users/dev/app', labels: {} },
    { address: 'box/t5', cwd: '/home/dev/repo/sub', labels: {} },
    { address: 'box/t9', parent: 'box/t5', cwd: '/home/dev/repo/sub', labels: {} },
    { address: 'box/t10', cwd: '/home/dev/repo', labels: { 'herdr.space': 'sp-r', 'herdr.tab': 'tb-r2' } },
  ];

  // Direct local pane
  assert.deepEqual(resolveTerminalTarget(terminals[0], terminals, panes, spaces), {
    on: null,
    space: 'sp-local',
    tab: 'tb-1',
    pane: 'p1',
    cwd: '/Users/dev/app',
  });

  // Remote sub-agent resolves via parent pane
  assert.deepEqual(resolveTerminalTarget(terminals[2], terminals, panes, spaces), {
    on: 'box',
    space: 'box/sp-r',
    tab: 'box/tb-r1',
    pane: 'box/p2',
    cwd: '/home/dev/repo/sub',
  });

  // Remote terminal without pane resolves via prefixed herdr.space/herdr.tab labels
  assert.deepEqual(resolveTerminalTarget(terminals[3], terminals, panes, spaces), {
    on: 'box',
    space: 'box/sp-r',
    tab: 'box/tb-r2',
    pane: null,
    cwd: '/home/dev/repo',
  });
});

test('computeContextCwd and collectPendingOpenRequests deduplicate seen IDs', () => {
  assert.equal(parentDir('/repo/src/main.cc'), '/repo/src');
  assert.equal(parentDir('/file.txt'), '/');

  assert.equal(computeContextCwd({ kind: 'dir', path: '/repo/sub', cwd: '/repo' }, { cwd: '/other' }), '/repo/sub');
  assert.equal(computeContextCwd({ kind: 'file', path: '/repo/src/a.cc', cwd: '/repo' }, { cwd: '/other' }), '/repo');
  assert.equal(computeContextCwd({ kind: 'file', path: '/etc/hosts', cwd: null }, { cwd: null }), '/etc');

  const terms = [
    { address: 't1', labels: { [OPEN_FILE_LABEL]: JSON.stringify({ id: 'seen-1', action: 'open', path: '/a' }) } },
    { address: 't2', labels: { [OPEN_FILE_LABEL]: JSON.stringify({ id: 'new-2', action: 'open', path: '/b', line: 7 }) } },
    { address: 't3', labels: { [OPEN_FILE_LABEL]: 'corrupt' } },
  ];
  const pending = collectPendingOpenRequests(terms, new Set(['seen-1']));
  assert.equal(pending.length, 1);
  assert.equal(pending[0].term.address, 't2');
  assert.equal(pending[0].request.id, 'new-2');
  assert.equal(pending[0].request.line, 7);
});
