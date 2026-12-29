import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionLabel, agentIconPath } from '../mods/session-agents/names.js';

test('live agent session title wins over host or old tab name', () => {
  assert.equal(sessionLabel({ address:'remote/t5', title:'user@host', program:{name:'Codex'} },
    {title:'[ . ] 实现文件搜索 | project'}, 'host'), '实现文件搜索 | project');
  assert.equal(sessionLabel({ address:'remote/t6', app:'codex', title:'⠸ 重构构建流水线 | demo_repo', program:{key:'codex', name:'Codex'} },
    {title:'⠸ 重构构建流水线 | demo_repo'}, 'host'), '重构构建流水线 | demo_repo');
});
test('session-bound agy title survives idle/blocked and never uses prompt summaries', () => {
  const cache = new Map();
  const agent = { address: 't3', app: 'antigravity', title: '', program: { key: 'antigravity', name: 'Antigravity' } };
  assert.equal(sessionLabel(agent, { created_ms: 100, title: '', labels: { 'herdr.session-title': 'Git Branch And Push Workflow', 'herdr.session-id': 'session-a', 'herdr.session-owner': '100:' } }, '1', cache),
    'Git Branch And Push Workflow');
  assert.equal(sessionLabel(agent, { created_ms: 100, title: '', labels: { 'herdr.session-id': 'session-a' }, report: { app: 'antigravity', state: 'idle' } }, '1', cache),
    'Git Branch And Push Workflow');
  assert.equal(sessionLabel(agent, { created_ms: 100, title: '', labels: { 'herdr.session-id': 'session-a' }, report: { app: 'antigravity', state: 'blocked', kind: 'permission', msg: 'Allow command?' } }, '1', cache),
    'Git Branch And Push Workflow');
  assert.equal(sessionLabel(agent, { created_ms: 100, title: '', report: { app: 'antigravity', state: 'working', msg: 'New Session Title' } }, '1', cache),
    'Antigravity');
  // A restarted terminal at the same address does not inherit the previous session's title.
  assert.equal(sessionLabel(agent, { created_ms: 200, title: '', report: { app: 'antigravity', state: 'idle' } }, '1', cache),
    'Antigravity');
});
test('generic status words in report.msg and automatic tab numbers are not used as titles', () => {
  const agent = { address: 't3', app: 'antigravity', title: '', program: { key: 'antigravity', name: 'Antigravity' } };
  assert.equal(sessionLabel(agent, { title: '', report: { app: 'antigravity', state: 'working', msg: 'Thinking...' } }, '1'), 'Antigravity');
  assert.equal(sessionLabel({ title: 'user@host:/repo', program: { name: 'Codex' } }, {}, 'My tab'), 'My tab');
  assert.equal(sessionLabel({ title: '/repo', program: { name: 'Codex' } }, {}, ''), 'Codex');
});
test('session titles containing email addresses or punctuation are preserved', () => {
  assert.equal(sessionLabel({title:'修复 user@example.com 登录', program:{name:'Codex'}}, {}), '修复 user@example.com 登录');
});
test('synced herdr.session-title label overrides prompt summary for agy', () => {
  const cache = new Map();
  const agent = { address: 't2m', app: 'antigravity', title: '', program: { key: 'antigravity', name: 'Antigravity' } };
  const terminal = {
    created_ms: 100,
    title: '',
    labels: { 'herdr.session-title': 'UI Adjustments And Tab Naming', 'herdr.session-id': 'session-a', 'herdr.session-owner': '100:' },
    report: { app: 'antigravity', state: 'working', msg: '1. 调整下 herdr。app 的前端 UI' },
  };
  assert.equal(sessionLabel(agent, terminal, '1', cache), 'UI Adjustments And Tab Naming');
});

test('agentIconPath overrides Codex white-box icon and preserves other icons', () => {
  assert.equal(agentIconPath({ key: 'codex', icon: 'icons/codex.svg' }), 'mods/session-agents/codex.svg');
  assert.equal(agentIconPath({ icon: 'icons/codex.svg' }), 'mods/session-agents/codex.svg');
  assert.equal(agentIconPath({ key: 'claude', icon: 'icons/claude.svg' }), 'icons/claude.svg');
  assert.equal(agentIconPath({ key: 'codex', icon: null }), null);
  assert.equal(agentIconPath(null), null);
});

test('old agy labels cannot leak across sessions, processes, or other programs', () => {
  const cache = new Map();
  const agent = { address: 't1', app: 'antigravity', program: { name: 'Antigravity' } };
  const term = { created_ms: 1, foreground: { pid: 10 }, labels: {
    'herdr.session-title': 'Old title', 'herdr.session-id': 'one', 'herdr.session-owner': '1:10',
  }};
  assert.equal(sessionLabel(agent, term, '1', cache), 'Old title');
  assert.equal(sessionLabel(agent, { ...term, foreground: { pid: 11 } }, '1', cache), 'Antigravity');
  assert.equal(sessionLabel(agent, { ...term, labels: { 'herdr.session-id': 'two', 'herdr.session-owner': '1:10' } }, '1', cache), 'Antigravity');
  assert.equal(sessionLabel(agent, { ...term, labels: { 'herdr.session-title': 'Legacy stale title' } }, '1'), 'Antigravity');
  assert.equal(sessionLabel({ ...agent, app: 'codex', title: 'Live Codex title' }, term, '1', cache), 'Live Codex title');
});
