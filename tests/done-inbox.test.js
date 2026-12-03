import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TRANSIENT_TIMEOUT_MS,
  MAX_INBOX_ITEMS,
  buildInboxItemFromAgent,
  buildInboxItemFromNotification,
  buildTransientToast,
  clearInboxItems,
  deckVisibleSlice,
  dismissInboxItem,
  formatCompletedAge,
  hasFloatingMod,
  isAgentFinishedNotification,
  nextTransientExpiryMs,
  pruneTransientToasts,
  pushTransientToast,
  syncDoneAgentsIntoInbox,
  upsertInboxItem,
} from '../mods/done-inbox/model.js';
import { sessionLabel } from '../mods/session-agents/names.js';

const sampleContext = {
  spaces: [
    { id: 'sp1', name: 'herdr_mods', tabs: [{ id: 'tb1', name: '1', named: false }] },
    { id: 'sp2', name: 'Fountain', tabs: [{ id: 'tb2', name: '2', named: false }] },
  ],
  agents: [
    {
      address: 't2m',
      pane: 'pn1',
      space: 'sp1',
      space_name: 'herdr_mods',
      tab: 'tb1',
      status: 'done',
      seq: 12,
      app: 'antigravity',
      title: '',
      program: { key: 'antigravity', name: 'Antigravity', icon: 'icons/antigravity.svg', tint: false },
    },
    {
      address: 'box/t5',
      pane: 'pn2',
      space: 'sp2',
      space_name: 'Fountain',
      tab: 'tb2',
      status: 'done',
      seq: 20,
      app: 'codex',
      title: '[ . ] ans1203-Respond to test | Fountain',
      program: { key: 'codex', name: 'Codex', icon: 'icons/codex.svg', tint: false },
    },
  ],
  terminals: [
    {
      address: 't2m',
      created_ms: 1,
      title: '',
      labels: {
        'herdr.session-title': 'Herdr App Sidebar Redesign',
        'herdr.session-id': 's1',
        'herdr.session-owner': '1:',
      },
    },
    {
      address: 'box/t5',
      created_ms: 2,
      title: '[ . ] ans1203-Respond to test | Fountain',
    },
  ],
  panes: [
    { pane: 'pn1', tab: 'tb1', terminal: 't2m' },
    { pane: 'pn2', tab: 'tb2', terminal: 'box/t5' },
  ],
  sessionLabel,
};

test('isAgentFinishedNotification accepts finished agent alerts and ignores non-completion toasts', () => {
  assert.equal(
    isAgentFinishedNotification(
      { title: 'An agent finished', body: 'herdr_mods / 1', level: 'info', action: { name: 'agent.focus', args: { terminal: 't2m' } } },
      { title: 'An agent finished', body: 'herdr_mods · Herdr App Sidebar Redesign', level: 'info', action: { name: 'agent.focus', args: { terminal: 't2m' } } },
    ),
    true,
  );
  assert.equal(
    isAgentFinishedNotification(
      { title: 'Build done', body: 'All tests green', level: 'success', action: { name: 'pane.focus', args: { pane: 'pn1' } } },
    ),
    true,
  );
  assert.equal(
    isAgentFinishedNotification(
      { title: 'An agent needs you', body: 'herdr_mods / 1', level: 'info', action: { name: 'agent.focus', args: { terminal: 't2m' } } },
    ),
    false,
  );
  assert.equal(
    isAgentFinishedNotification(
      { title: '已复制', body: 'hello world', level: 'info' },
    ),
    false,
  );
  assert.equal(
    isAgentFinishedNotification(
      { title: 'devbox needs login', body: 'devbox needs login; run hc machine login devbox', level: 'warning', action: { name: 'pane.focus', args: { pane: 'pn1' } } },
    ),
    false,
  );
  assert.equal(
    isAgentFinishedNotification(
      { title: 'Error', body: 'Task finished with error', level: 'error', action: { name: 'pane.focus', args: { pane: 'pn1' } } },
    ),
    false,
  );
});

test('buildInboxItemFromNotification resolves session title, space, and transparent Codex icon', () => {
  const raw = {
    title: 'An agent finished',
    body: 'Fountain / 2',
    level: 'success',
    icon: 'icons/codex.svg',
    action: { name: 'pane.focus', args: { pane: 'pn2' } },
  };
  const resolved = { ...raw, body: 'Fountain · ans1203-Respond to test' };
  const item = buildInboxItemFromNotification(raw, resolved, sampleContext, 1000);
  assert.equal(item.address, 'box/t5');
  assert.equal(item.spaceName, 'Fountain');
  assert.equal(item.title, 'ans1203-Respond to test');
  assert.equal(item.programName, 'Codex');
  assert.equal(item.icon, 'mods/session-agents/codex.svg');
  assert.equal(item.seq, 20);
});

test('upsertInboxItem stacks multiple agents without evicting and deduplicates same completion seq', () => {
  const itemA = buildInboxItemFromAgent(sampleContext.agents[0], sampleContext.terminals[0], sampleContext, 1000);
  const itemB = buildInboxItemFromAgent(sampleContext.agents[1], sampleContext.terminals[1], sampleContext, 2000);

  let state = upsertInboxItem([], {}, itemA);
  assert.equal(state.changed, true);
  assert.equal(state.items.length, 1);

  // Duplicate seq is ignored
  const dup = upsertInboxItem(state.items, state.seen, itemA);
  assert.equal(dup.changed, false);
  assert.equal(dup.items.length, 1);

  // Second agent stacks on top without pushing out the first
  state = upsertInboxItem(state.items, state.seen, itemB);
  assert.equal(state.changed, true);
  assert.equal(state.items.length, 2);
  assert.equal(state.items[0].address, 'box/t5');
  assert.equal(state.items[1].address, 't2m');

  // Same agent completing a later task increments count and moves to top
  const itemA2 = buildInboxItemFromAgent({ ...sampleContext.agents[0], seq: 15 }, sampleContext.terminals[0], sampleContext, 9000);
  state = upsertInboxItem(state.items, state.seen, itemA2);
  assert.equal(state.changed, true);
  assert.equal(state.items.length, 2);
  assert.equal(state.items[0].address, 't2m');
  assert.equal(state.items[0].count, 2);
});

test('syncDoneAgentsIntoInbox captures unseen done agents and respects user confirmation', () => {
  const first = syncDoneAgentsIntoInbox([], {}, sampleContext, 5000);
  assert.equal(first.changed, true);
  assert.equal(first.items.length, 2);
  assert.equal(first.seen['t2m'], 12);
  assert.equal(first.seen['box/t5'], 20);

  // User confirms/removes t2m while its status is still "done" at seq 12
  const dismissed = dismissInboxItem(first.items, first.items.find((i) => i.address === 't2m').id);
  assert.equal(dismissed.changed, true);
  assert.equal(dismissed.items.length, 1);

  // Subsequent sync must NOT re-add t2m at seq 12
  const resync = syncDoneAgentsIntoInbox(dismissed.items, first.seen, sampleContext, 6000);
  assert.equal(resync.changed, false);
  assert.equal(resync.items.length, 1);

  // Once t2m completes a new task (seq 18), it appears again
  const nextContext = {
    ...sampleContext,
    agents: sampleContext.agents.map((a) => (a.address === 't2m' ? { ...a, seq: 18 } : a)),
  };
  const resyncNew = syncDoneAgentsIntoInbox(dismissed.items, first.seen, nextContext, 9000);
  assert.equal(resyncNew.changed, true);
  assert.equal(resyncNew.items.length, 2);

  // Agents missing numeric seq still settle in one pass without looping
  const noSeqCtx = {
    ...sampleContext,
    agents: [{ ...sampleContext.agents[0], address: 't9', seq: undefined }],
  };
  const noSeq1 = syncDoneAgentsIntoInbox([], {}, noSeqCtx, 10000);
  assert.equal(noSeq1.changed, true);
  assert.equal(noSeq1.seen['t9'], 0);
  const noSeq2 = syncDoneAgentsIntoInbox(noSeq1.items, noSeq1.seen, noSeqCtx, 10001);
  assert.equal(noSeq2.changed, false);

  assert.deepEqual(clearInboxItems(), []);
});

test('hasFloatingMod, formatCompletedAge, and MAX_INBOX_ITEMS behave as expected', () => {
  const tree = {
    id: 'root',
    children: [
      { id: 'work-body', floating: [{ id: 'done-inbox', content: { mod: 'done-inbox' }, edge: 'right', align: 'end' }] },
    ],
  };
  assert.equal(hasFloatingMod(tree, 'done-inbox'), true);
  assert.equal(hasFloatingMod(tree, 'other'), false);
  assert.equal(formatCompletedAge(100000, 110000), '刚刚');
  assert.equal(formatCompletedAge(100000, 100000 + 5 * 60000), '5m');
  assert.equal(formatCompletedAge(100000, 100000 + 3 * 3600000), '3h');
  assert.equal(MAX_INBOX_ITEMS, 100);
});

test('deckVisibleSlice produces up to 3 layered pages with wrap-around navigation', () => {
  const items = [
    { id: 'a', title: 'Page A' },
    { id: 'b', title: 'Page B' },
    { id: 'c', title: 'Page C' },
    { id: 'd', title: 'Page D' },
  ];
  const s0 = deckVisibleSlice(items, 0, 3);
  assert.equal(s0.activeIndex, 0);
  assert.deepEqual(s0.layers.map((l) => [l.item.id, l.depth]), [['a', 0], ['b', 1], ['c', 2]]);

  const s3 = deckVisibleSlice(items, 3, 3);
  assert.equal(s3.activeIndex, 3);
  assert.deepEqual(s3.layers.map((l) => [l.item.id, l.depth]), [['d', 0], ['a', 1], ['b', 2]]);

  const sNeg = deckVisibleSlice(items, -1, 3);
  assert.equal(sNeg.activeIndex, 3);
  assert.equal(deckVisibleSlice([{ id: 'only' }], 5, 3).layers.length, 1);
  assert.equal(deckVisibleSlice([], 0, 3).layers.length, 0);
});

test('transient toast helpers deduplicate copy toasts, respect timeouts, and prune expired items', () => {
  const now = 10000;
  const copy1 = buildTransientToast({ title: '已复制', body: 'foo', timeout: 1600 }, { title: '已复制', body: 'foo', timeout: 1600 }, now);
  assert.equal(copy1.dedupeGroup, 'copy');
  assert.equal(copy1.expiresAt, now + 1600);

  const copy2 = buildTransientToast({ title: '已复制', body: 'bar', timeout: 1600 }, { title: '已复制', body: 'bar', timeout: 1600 }, now + 200);
  let list = pushTransientToast([], copy1, now);
  list = pushTransientToast(list, copy2, now + 200);
  assert.equal(list.length, 1);
  assert.equal(list[0].body, 'bar');

  const warn = buildTransientToast(
    { title: 'An agent needs you', body: 'Fountain / 2', level: 'warning', action: { name: 'agent.focus', args: { terminal: 'box/t5' } } },
    { title: 'An agent needs you', body: 'Fountain · ans1203', level: 'warning', action: { name: 'agent.focus', args: { terminal: 'box/t5' } } },
    now + 300,
  );
  assert.equal(warn.expiresAt, now + 300 + DEFAULT_TRANSIENT_TIMEOUT_MS);
  list = pushTransientToast(list, warn, now + 300);
  assert.equal(list.length, 2);
  assert.equal(list[0].title, 'An agent needs you');

  assert.ok(nextTransientExpiryMs(list, now + 500) > 1000);
  const afterCopyExpired = pruneTransientToasts(list, now + 2000);
  assert.equal(afterCopyExpired.length, 1);
  assert.equal(afterCopyExpired[0].title, 'An agent needs you');
  assert.equal(pruneTransientToasts(list, now + 6000).length, 0);
  assert.equal(nextTransientExpiryMs(list, now + 6000), null);
});
