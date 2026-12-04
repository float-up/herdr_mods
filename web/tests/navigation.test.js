import test from 'node:test';
import assert from 'node:assert/strict';
import { agentGroups } from '../client/navigation.js';

test('agents use exact machine/space ownership, pane first, labels then ancestors, cycles stay unassigned', () => {
  const spaces = [
    { id: 's1', name: 'repo', machine: null, tabs: [{ id: 'tb1', root: { terminal: 't1' } }] },
    { id: 'remote/s1', name: 'repo', machine: 'remote', tabs: [{ id: 'remote/tb1', root: { terminal: 'remote/t1' } }] },
  ];
  const agent = (address, extra = {}) => ({ address, status: { app: 'codex' }, ...extra });
  const terminals = [agent('t1'), agent('remote/t1'), agent('remote/t2', { parent: 'remote/t1' }),
    agent('remote/t3', { labels: { 'herdr.space': 's1', 'herdr.tab': 'tb1' } }),
    agent('remote/t4', { parent: 't2' }), agent('t5', { parent: 't6' }), agent('t6', { parent: 't5' }),
    agent('unknown/t9', { labels: { 'herdr.space': 's1' } })];
  const groups = agentGroups(spaces, terminals);
  assert.deepEqual(groups.map(g => [g.id, g.agents.map(a => a.terminal.address)]), [
    ['s1', ['t1']], ['remote/s1', ['remote/t1', 'remote/t2', 'remote/t3', 'remote/t4']],
    ['unassigned:', ['t5', 't6']], ['unassigned:unknown', ['unknown/t9']],
  ]);
  assert.equal(groups[1].agents[1].tab.id, 'remote/tb1');
});
