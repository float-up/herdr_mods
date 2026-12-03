import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HERDR_BUNDLE_ID,
  buildActionShellCommand,
  buildNotifySendArgs,
  buildOsaScriptArgs,
  buildTerminalNotifierArgs,
  dispatchSystemNotification,
  enrichNotificationProps,
  formatNotification,
  notificationSessionName,
  parseLoginToast,
  shellQuote,
  shouldUseSystemNotification,
} from '../mods/system-toast/model.js';
import { sessionLabel } from '../mods/session-agents/names.js';
import { folderDisplayName } from '../mods/smart-picker/tab-label.js';

test('shouldUseSystemNotification routes unfocused or hidden windows to OS', () => {
  assert.equal(shouldUseSystemNotification(null), false);
  assert.equal(shouldUseSystemNotification({ active: true, visible: true }), false);
  assert.equal(shouldUseSystemNotification({ active: false, visible: true }), true);
  assert.equal(shouldUseSystemNotification({ active: true, visible: false }), true);
  assert.equal(shouldUseSystemNotification({ active: false, visible: false }), true);
});

test('formatNotification normalizes title, body, login prompts and fallbacks', () => {
  assert.deepEqual(
    formatNotification({ title: 'Agent done', body: 'Build succeeded', level: 'success' }),
    { title: 'Agent done', message: 'Build succeeded', level: 'success', action: null },
  );
  assert.deepEqual(
    formatNotification({ title: 'Only title' }),
    { title: 'Herdr', message: 'Only title', level: 'info', action: null },
  );
  assert.deepEqual(
    formatNotification({}),
    { title: 'Herdr', message: 'Herdr notification', level: 'info', action: null },
  );
  assert.deepEqual(
    parseLoginToast('devbox needs login; run hc machine login devbox'),
    { machine: 'devbox', title: 'devbox needs a login: run', command: 'hc machine login devbox' },
  );
  const loginNotif = formatNotification({
    title: 'Ignored',
    body: 'devbox needs login; run hc machine login devbox',
    level: 'warning',
  });
  assert.equal(loginNotif.title, 'devbox needs a login: run');
  assert.equal(loginNotif.message, 'hc machine login devbox');
});

test('buildActionShellCommand safely quotes action name and JSON args', () => {
  const plainCmd = buildActionShellCommand(null, { homeDir: '/Users/alice' });
  assert.ok(plainCmd.includes(`tell application id "${HERDR_BUNDLE_ID}" to activate`));
  assert.ok(plainCmd.includes(`'/Users/alice/.local/bin/herdr-app'`));
  assert.equal(plainCmd.includes(`'do'`), false);

  const cmd = buildActionShellCommand(
    { name: 'agent.focus', args: { terminal: "box/t'1" } },
    { homeDir: '/Users/alice' },
  );
  assert.ok(cmd.includes(`tell application id "${HERDR_BUNDLE_ID}" to activate`));
  assert.ok(cmd.includes(`'/Users/alice/.local/bin/herdr-app'`));
  assert.ok(cmd.includes(`'do' 'agent.focus'`));
  assert.ok(cmd.includes(shellQuote(JSON.stringify({ terminal: "box/t'1" }))));
});

test('buildTerminalNotifierArgs escapes leading dashes and wires execute for actions', () => {
  const args = buildTerminalNotifierArgs(
    {
      title: '-blocked',
      message: '-needs input',
      action: { name: 'agent.focus', args: { terminal: 't1' } },
    },
    { homeDir: '/Users/alice' },
  );
  assert.equal(args[args.indexOf('-title') + 1], '\\-blocked');
  assert.equal(args[args.indexOf('-message') + 1], '\\-needs input');
  assert.equal(args.includes('-activate'), false);
  assert.ok(args.includes('-execute'));

  const noActionArgs = buildTerminalNotifierArgs({
    title: 'Info',
    message: 'Done',
    action: null,
  }, { homeDir: '/Users/alice' });
  assert.equal(noActionArgs.includes('-activate'), false);
  assert.ok(noActionArgs[noActionArgs.indexOf('-execute') + 1].includes(`tell application id "${HERDR_BUNDLE_ID}" to activate`));
});

test('buildOsaScriptArgs passes message and title via argv without script injection', () => {
  const args = buildOsaScriptArgs({
    title: 'Title "with" quotes',
    message: 'Line 1\nLine 2 \\ "ok"',
  });
  assert.equal(args[args.indexOf('--') + 1], 'Line 1\nLine 2 \\ "ok"');
  assert.equal(args[args.indexOf('--') + 2], 'Title "with" quotes');
});

test('dispatchSystemNotification prefers terminal-notifier and falls back to osascript on macOS', async () => {
  const calls = [];
  const res1 = await dispatchSystemNotification(
    { title: 'Agent done', body: 'Tests green', action: { name: 'agent.focus', args: { terminal: 't1' } } },
    { platform: 'macos', active: false, visible: false },
    async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'terminal-notifier') return { code: 0, stdout: '', stderr: '' };
      throw new Error('unexpected');
    },
    { homeDir: '/Users/alice' },
  );
  assert.deepEqual(res1, { backend: 'terminal-notifier', command: 'terminal-notifier' });
  assert.equal(calls.length, 1);

  const fallbackCalls = [];
  const res2 = await dispatchSystemNotification(
    { title: 'Needs input', body: 'Approve tool call' },
    { platform: 'macos', active: false, visible: true },
    async (cmd) => {
      fallbackCalls.push(cmd);
      if (cmd === 'osascript') return { code: 0, stdout: '', stderr: '' };
      throw new Error('ENOENT');
    },
  );
  assert.deepEqual(res2, { backend: 'osascript', command: 'osascript' });
  assert.deepEqual(fallbackCalls, [
    'terminal-notifier',
    '/opt/homebrew/bin/terminal-notifier',
    '/usr/local/bin/terminal-notifier',
    'osascript',
  ]);

  const deniedCalls = [];
  const res3 = await dispatchSystemNotification(
    { title: 'Permission denied', body: 'Fallback immediately' },
    { platform: 'macos', active: false, visible: false },
    async (cmd) => {
      deniedCalls.push(cmd);
      if (cmd === 'terminal-notifier') return { code: 3, stdout: '', stderr: 'Notifications are not allowed' };
      if (cmd === 'osascript') return { code: 0, stdout: '', stderr: '' };
      throw new Error('unexpected');
    },
  );
  assert.deepEqual(res3, { backend: 'osascript', command: 'osascript' });
  assert.deepEqual(deniedCalls, ['terminal-notifier', 'osascript']);
});

test('dispatchSystemNotification uses notify-send on Linux', async () => {
  const args = buildNotifySendArgs({ title: 'Error', message: 'Failed', level: 'error' });
  assert.deepEqual(args, ['-u', 'critical', '--', 'Error', 'Failed']);

  let seen = null;
  const res = await dispatchSystemNotification(
    { title: 'Done', body: 'All good', level: 'success' },
    { platform: 'linux', active: false, visible: false },
    async (cmd, argv) => {
      seen = { cmd, argv };
      return { code: 0, stdout: '', stderr: '' };
    },
  );
  assert.deepEqual(res, { backend: 'notify-send', command: 'notify-send' });
  assert.deepEqual(seen, { cmd: 'notify-send', argv: ['--', 'Done', 'All good'] });
});

test('enrichNotificationProps aligns agent and shell toast titles with smart-picker', () => {
  const ctx = {
    spaces: [
      {
        id: 'sp1',
        name: 'herdr_mods',
        folder: '/Users/bytedance/workspace/herdr_mods',
        tabs: [
          { id: 'tb1', name: '1', named: false },
          { id: 'tb2', name: '2', named: false },
        ],
      },
      {
        id: 'sp2',
        name: 'EB 入图',
        folder: '/cloudide/workspace/recomate_operators',
        tabs: [{ id: 'tb3', name: '2', named: false }],
      },
    ],
    agents: [
      { address: 't2m', pane: 'pn1', space: 'sp1', space_name: 'herdr_mods', tab: 'tb1', app: 'antigravity', title: '', program: { key: 'antigravity', name: 'Antigravity' } },
      { address: 'box/t5', pane: 'pn3', space: 'sp2', space_name: 'EB 入图', tab: 'tb3', app: 'codex', title: '', program: { key: 'codex', name: 'Codex' } },
    ],
    terminals: [
      { address: 't2m', created_ms: 1, title: '', labels: { 'herdr.session-title': 'UI Adjustments And Tab Naming', 'herdr.session-id': 'session-a', 'herdr.session-owner': '1:', where: 'herdr_mods / 1' } },
      { address: 't2v', created_ms: 2, cwd: '/Users/bytedance/workspace/herdr_mods/scripts', labels: { where: 'herdr_mods / 2' }, foreground: { name: 'zsh' } },
      { address: 'box/t5', created_ms: 3, title: '[ . ] 1202user_sharek | recomate_operators', labels: { where: 'EB 入图 / 2' } },
    ],
    panes: [
      { pane: 'pn1', tab: 'tb1', terminal: 't2m', focused: true, cwd: '/Users/bytedance/workspace/herdr_mods' },
      { pane: 'pn2', tab: 'tb2', terminal: 't2v', focused: true, cwd: '/Users/bytedance/workspace/herdr_mods/scripts', program: { name: 'zsh' } },
      { pane: 'pn3', tab: 'tb3', terminal: 'box/t5', focused: true, cwd: '/cloudide/workspace/recomate_operators' },
    ],
    sessionLabel,
    folderDisplayName,
  };

  // agy notification matched by agent.focus terminal
  const agy = enrichNotificationProps(
    { title: 'herdr_mods / 1', body: 'Finished', action: { name: 'agent.focus', args: { terminal: 't2m' } } },
    ctx,
  );
  assert.equal(agy.title, 'herdr_mods · UI Adjustments And Tab Naming');
  assert.equal(agy.body, 'Finished');

  // codex notification matched by pane.focus pane
  const codex = enrichNotificationProps(
    { title: 'EB 入图 / 2', body: 'Needs you', action: { name: 'pane.focus', args: { pane: 'pn3' } } },
    ctx,
  );
  assert.equal(codex.title, 'EB 入图 · 1202user_sharek | recomate_operators');

  // shell terminal notification matched via labels.where fallback
  const shell = enrichNotificationProps(
    { title: 'herdr_mods / 2', body: 'Command finished' },
    ctx,
  );
  assert.equal(shell.title, 'herdr_mods · scripts');

  // Captured from Herdr 0.1.18: event is title, source is body.
  for (const title of ['An agent finished', 'An agent needs you']) {
    const raw = { title, body: 'herdr_mods / 1', level: 'info', icon: 'agent.svg',
      overlay: 'o-test', action: { name: 'agent.focus', args: { terminal: 't2m' } } };
    const resolved = enrichNotificationProps(raw, ctx);
    assert.deepEqual(resolved, { ...raw, body: 'herdr_mods · UI Adjustments And Tab Naming' });
    assert.equal(formatNotification(resolved).title, title);
    assert.equal(formatNotification(resolved).message, resolved.body);
  }
  const content = { title: '工作完成', body: '测试通过，共 12 项。',
    action: { name: 'agent.focus', args: { terminal: 't2m' } } };
  assert.strictEqual(enrichNotificationProps(content, ctx), content);
  assert.deepEqual(enrichNotificationProps({ ...content, body: 'herdr_mods / 1\n测试通过，共 12 项。' }, ctx),
    { ...content, body: 'herdr_mods · UI Adjustments And Tab Naming\n测试通过，共 12 项。' });
  // Never rewrite source-like substrings inside actual notification content.
  const quote = { ...content, body: '日志包含 herdr_mods / 1，请检查。' };
  assert.strictEqual(enrichNotificationProps(quote, ctx), quote);
  // Actual PaneInfo uses id, not pane. Custom/numeric tab names never override cwd.
  const shellCtx = { ...ctx, panes: ctx.panes.map(({pane, ...rest}) => ({id: pane, ...rest})),
    spaces: ctx.spaces.map(space => ({ ...space, tabs: space.tabs.map(tab => ({...tab, named: true})) })) };
  const shellRaw = { title: 'Command finished', body: 'herdr_mods / 2',
    action: { name: 'pane.focus', args: { pane: 'pn2' } } };
  assert.deepEqual(enrichNotificationProps(shellRaw, shellCtx), { ...shellRaw, body: 'herdr_mods · scripts' });
  assert.equal(enrichNotificationProps({ ...shellRaw, action: { name: 'tab.select', args: {id: 'tb2'} } }, shellCtx).body,
    'herdr_mods · scripts');
  assert.equal(enrichNotificationProps({ title: 'Command finished', body: 'herdr_mods / 2' }, shellCtx).body,
    'herdr_mods · scripts');
  const ambiguous = { ...ctx, terminals: [...ctx.terminals, { address: 'another/t1', labels: {where: 'herdr_mods / 2'} }] };
  const noAction = {title: 'Finished', body: 'herdr_mods / 2'};
  assert.strictEqual(enrichNotificationProps(noAction, ambiguous), noAction);
  // Source fields can be in title for other producers; body must remain unchanged.
  const titleOnly = { title: '工作完成', action: content.action };
  assert.strictEqual(enrichNotificationProps(titleOnly, ctx), titleOnly);

  // unrelated notification stays untouched
  const plain = enrichNotificationProps({ title: 'Copied', body: 'Saved to clipboard' }, ctx);
  assert.equal(plain.title, 'Copied');
});


test('notification session names deduplicate only the matching source suffix and cap Unicode characters', () => {
  assert.equal(notificationSessionName('排查 agy | herdr_mods', 'herdr_mods'), '排查 agy');
  assert.equal(notificationSessionName('排查 agy | other', 'herdr_mods'), '排查 agy | other');
  assert.equal(notificationSessionName('设计 A | B', ''), '设计 A | B');
  assert.equal(notificationSessionName('文'.repeat(40), 'repo'), '文'.repeat(40));
  assert.equal(notificationSessionName('文'.repeat(41), 'repo'), '文'.repeat(39) + '…');
  assert.equal(notificationSessionName('🚀'.repeat(41) + ' | repo', 'repo'), '🚀'.repeat(39) + '…');
});
