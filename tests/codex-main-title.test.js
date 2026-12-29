import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  CODEX_SIDE_TITLE_PY,
  agentMachine,
  agentProcessStamp,
  cleanCodexTitle,
  createCodexMainTitleResolver,
  isCodexAgent,
  parseCodexTitleParts,
  replaceCodexTitleSegment,
} from '../mods/session-agents/codex-main-title.js';
import { sessionLabel } from '../mods/session-agents/names.js';
import { HerdrBenchRuntime, installModuleHooks, setActiveRuntime } from '../scripts/bench/herdr_harness.mjs';

installModuleHooks();

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

let stagedRoot = null;
let manifest = null;

function ensureStaged() {
  if (manifest) return manifest;
  stagedRoot = mkdtempSync(path.join(tmpdir(), 'herdr-codex-main-title-'));
  const raw = execFileSync(
    'python3',
    [
      '-c',
      `import json, sys; from pathlib import Path; sys.path.insert(0, ${JSON.stringify(path.join(REPO_ROOT, 'scripts/bench'))}); `
      + `from stage_bundles import stage_all_mods; print(json.dumps(stage_all_mods(Path(${JSON.stringify(stagedRoot)}))))`,
    ],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  manifest = JSON.parse(raw);
  return manifest;
}

async function importMod(name) {
  const m = ensureStaged();
  const entry = m[name]?.entry;
  if (!entry) return null;
  return import(`${pathToFileURL(entry).href}?cmt=${Date.now()}-${Math.random().toString(16).slice(2)}`);
}

function collectStrings(node, out = []) {
  if (node == null) return out;
  if (typeof node === 'string') {
    out.push(node);
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectStrings(item, out);
    return out;
  }
  if (typeof node === 'object') {
    if (Array.isArray(node._children)) collectStrings(node._children, out);
    if (Array.isArray(node.children)) collectStrings(node.children, out);
  }
  return out;
}

test.after(() => {
  if (stagedRoot) rmSync(stagedRoot, { recursive: true, force: true });
});

test('pure helpers parse, clean Braille spinners, and replace Codex title segments', () => {
  assert.equal(cleanCodexTitle('⠸ 检查缓存失效原因 | demo_repo'), '检查缓存失效原因 | demo_repo');
  assert.equal(cleanCodexTitle('[ . ] 实现文件搜索 | project'), '实现文件搜索 | project');
  assert.equal(cleanCodexTitle('⏳ 等待确认 | repo'), '等待确认 | repo');

  const parsed = parseCodexTitleParts('⠇ 检查缓存失效原因 | demo_repo');
  assert.equal(parsed.cleaned, '检查缓存失效原因 | demo_repo');
  assert.deepEqual(parsed.segments, ['检查缓存失效原因', 'demo_repo']);
  assert.deepEqual(parsed.candidates, [
    '检查缓存失效原因',
    'demo_repo',
    '检查缓存失效原因 | demo_repo',
  ]);
  assert.equal(
    replaceCodexTitleSegment(parsed, '检查缓存失效原因', '重构构建流水线'),
    '重构构建流水线 | demo_repo',
  );

  // Reversed [tui].terminal_title order: ["current-dir", "thread-title"]
  const reversed = parseCodexTitleParts('demo_repo | 检查缓存失效原因');
  assert.equal(
    replaceCodexTitleSegment(reversed, '检查缓存失效原因', '重构构建流水线'),
    'demo_repo | 重构构建流水线',
  );

  // Single-segment title (no project suffix)
  const single = parseCodexTitleParts('检查缓存失效原因');
  assert.equal(
    replaceCodexTitleSegment(single, '检查缓存失效原因', '重构构建流水线'),
    '重构构建流水线',
  );

  assert.equal(isCodexAgent({ app: 'codex' }), true);
  assert.equal(isCodexAgent({ program: { key: 'codex' } }), true);
  assert.equal(isCodexAgent({ app: 'antigravity' }), false);
  assert.equal(agentMachine({ address: 'remote-box/t3k' }), 'remote-box');
  assert.equal(agentMachine({ address: 't3k' }), null);
  assert.equal(agentProcessStamp({ app: 'codex' }, { created_ms: 100, foreground: { pid: 42 } }), '100:codex:42');
});

test('CODEX_SIDE_TITLE_PY resolves exact, truncated, nested, cwd-disambiguated side threads and protects active main threads', () => {
  const codexHome = mkdtempSync(path.join(tmpdir(), 'herdr-codex-sqlite-'));
  try {
    // Seed state_5.sqlite and state_6.sqlite (should pick highest version state_6.sqlite)
    const seedPy = `
import os, sqlite3, sys
home = sys.argv[1]
# Older empty db that must not be chosen over state_6.sqlite
con5 = sqlite3.connect(os.path.join(home, "state_5.sqlite"))
con5.execute("CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, cwd TEXT, archived INTEGER, updated_at INTEGER, attached_thread_parent_id TEXT)")
con5.commit()
con5.close()

con = sqlite3.connect(os.path.join(home, "state_6.sqlite"))
con.execute("""
CREATE TABLE threads (
  id TEXT PRIMARY KEY,
  name TEXT,
  title TEXT,
  cwd TEXT,
  archived INTEGER,
  updated_at INTEGER,
  attached_thread_parent_id TEXT
)
""")
rows = [
  ("main-1", "重构构建流水线", "first prompt 1", "/workspace/demo_repo", 0, 1000, None),
  ("side-1", "检查缓存失效原因", "side prompt 1", "/workspace/demo_repo", 0, 1100, "main-1"),
  ("main-2", "主干任务-迁移配置加载器至新版格式", "first prompt 2", "/workspace/other_repo", 0, 900, None),
  ("side-2", "检查测试集群节点版本更新以及全量回滚验证细节排查记录", "side prompt 2", "/workspace/other_repo", 0, 1200, "main-2"),
  # Nested side chat -> should walk to root main-1
  ("side-nested", "追问嵌套问题", "nested prompt", "/workspace/demo_repo", 0, 1300, "side-1"),
  # Same side name in two different cwds
  ("main-a", "Repo A 主任务", "prompt a", "/repo/a", 0, 800, None),
  ("side-a", "排查构建失败原因", "prompt side a", "/repo/a", 0, 1000, "main-a"),
  ("main-b", "Repo B 主任务", "prompt b", "/repo/b", 0, 800, None),
  ("side-b", "排查构建失败原因", "prompt side b", "/repo/b", 0, 1500, "main-b"),
  # Active main thread sharing name with an old side thread -> must NOT override main thread in same cwd
  ("main-shared", "独立主会话同名任务", "prompt shared", "/repo/shared", 0, 2000, None),
  ("side-old", "独立主会话同名任务", "prompt old side", "/repo/shared", 1, 500, "main-a"),
  # Parent without name falls back to first line of title
  ("main-noname", None, "第一行主任务标题\\n第二行说明", "/repo/noname", 0, 700, None),
  ("side-noname", "侧边小问题", "side prompt", "/repo/noname", 0, 750, "main-noname"),
]
con.executemany("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)", rows)
con.commit()
con.close()
`;
    execFileSync('python3', ['-c', seedPy, codexHome], { encoding: 'utf8' });

    const payload = {
      queries: [
        { key: 'q-exact', cwd: '/workspace/demo_repo', candidates: ['检查缓存失效原因', 'demo_repo'] },
        { key: 'q-trunc', cwd: '/workspace/other_repo', candidates: ['检查测试集群节点版本更新以及全量...', 'other_repo'] },
        { key: 'q-nested', cwd: '/workspace/demo_repo', candidates: ['追问嵌套问题'] },
        { key: 'q-cwd-a', cwd: '/repo/a', candidates: ['排查构建失败原因'] },
        { key: 'q-cwd-b', cwd: '/repo/b', candidates: ['排查构建失败原因'] },
        { key: 'q-main-direct', cwd: '/workspace/demo_repo', candidates: ['重构构建流水线'] },
        { key: 'q-main-protected', cwd: '/repo/shared', candidates: ['独立主会话同名任务'] },
        { key: 'q-parent-title-fallback', cwd: '/repo/noname', candidates: ['侧边小问题'] },
      ],
    };

    const stdout = execFileSync(
      'python3',
      ['-c', CODEX_SIDE_TITLE_PY, JSON.stringify(payload)],
      { encoding: 'utf8', env: { ...process.env, CODEX_HOME: codexHome } },
    );
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.results['q-exact']?.parentName, '重构构建流水线');
    assert.equal(parsed.results['q-exact']?.matched, '检查缓存失效原因');
    assert.equal(parsed.results['q-trunc']?.parentName, '主干任务-迁移配置加载器至新版格式');
    assert.equal(parsed.results['q-nested']?.parentName, '重构构建流水线');
    assert.equal(parsed.results['q-cwd-a']?.parentName, 'Repo A 主任务');
    assert.equal(parsed.results['q-cwd-b']?.parentName, 'Repo B 主任务');
    assert.equal(parsed.results['q-main-direct'], null);
    assert.equal(parsed.results['q-main-protected'], null);
    assert.equal(parsed.results['q-parent-title-fallback']?.parentName, '第一行主任务标题');

    // Missing CODEX_HOME returns empty results cleanly
    const missingOut = execFileSync(
      'python3',
      ['-c', CODEX_SIDE_TITLE_PY, JSON.stringify(payload)],
      { encoding: 'utf8', env: { ...process.env, CODEX_HOME: path.join(codexHome, 'does-not-exist') } },
    );
    assert.deepEqual(JSON.parse(missingOut), { results: {} });
  } finally {
    rmSync(codexHome, { recursive: true, force: true });
  }
});

test('createCodexMainTitleResolver holds confirmed main title without flicker, handles /rename and process restarts, and avoids steady-state execs', async () => {
  let now = 1_000_000;
  const execCalls = [];
  const pendingPromises = [];
  let notifyCount = 0;

  const makeCx = () => ({
    spawn: (fn) => {
      const p = Promise.resolve().then(() => fn({ notify: () => { notifyCount += 1; } }));
      pendingPromises.push(p);
    },
  });

  // Simulated remote DB map: sideName -> parentName
  const sideToParent = new Map([
    ['检查缓存失效原因', { parentId: 'main-1', parentName: '重构构建流水线' }],
  ]);

  const resolver = createCodexMainTitleResolver({
    nowFn: () => now,
    retryBackoffMs: 60_000,
    sideRefreshMs: 30_000,
    execFn: async (cmd, args, opts) => {
      execCalls.push({ cmd, args, opts });
      const payload = JSON.parse(args[2]);
      const results = {};
      for (const q of payload.queries) {
        let hit = null;
        for (const cand of q.candidates) {
          if (sideToParent.has(cand)) {
            const info = sideToParent.get(cand);
            hit = { matched: cand, parentId: info.parentId, parentName: info.parentName };
            break;
          }
        }
        results[q.key] = hit;
      }
      return { code: 0, stdout: JSON.stringify({ results }), stderr: '' };
    },
  });

  const agent = { address: 'ssh-a/t3k', app: 'codex', program: { key: 'codex', name: 'Codex' } };
  const termMain = { address: 'ssh-a/t3k', created_ms: 100, foreground: { pid: 500, cwd: '/repo' }, title: '重构构建流水线 | repo' };

  // 1. Initial render on main session: shows main title and verifies once in background
  assert.equal(sessionLabel(agent, termMain, '1', null, resolver), '重构构建流水线 | repo');
  resolver.flush(makeCx(), { allowExec: true, liveAddresses: new Set(['ssh-a/t3k']) });
  await Promise.all(pendingPromises.splice(0));
  assert.equal(execCalls.length, 1);
  // Confirmed main without holding another title => no unnecessary redraw
  assert.equal(notifyCount, 0);

  // 2. Subsequent render confirms mainByAgent and runs 0 execs (including spinner frames)
  assert.equal(sessionLabel(agent, termMain, '1', null, resolver), '重构构建流水线 | repo');
  assert.equal(
    sessionLabel(agent, { ...termMain, title: '⠸ 重构构建流水线 | repo' }, '1', null, resolver),
    '重构构建流水线 | repo',
  );
  resolver.flush(makeCx(), { allowExec: true, liveAddresses: new Set(['ssh-a/t3k']) });
  assert.equal(execCalls.length, 1);

  // 3. User focuses /btw side pane: title switches to side session name.
  //    Even BEFORE async exec resolves, resolver holds main title (zero flicker!).
  const termSide = { ...termMain, title: '⠇ 检查缓存失效原因 | repo' };
  assert.equal(sessionLabel(agent, termSide, '1', null, resolver), '重构构建流水线 | repo');
  resolver.flush(makeCx(), { allowExec: true, liveAddresses: new Set(['ssh-a/t3k']) });
  await Promise.all(pendingPromises.splice(0));
  assert.equal(execCalls.length, 2);
  assert.equal(notifyCount, 1);

  // After resolution, still shows main title and subsequent spinner frames trigger 0 execs
  assert.equal(sessionLabel(agent, { ...termSide, title: '检查缓存失效原因 | repo' }, '1', null, resolver), '重构构建流水线 | repo');
  resolver.flush(makeCx(), { allowExec: true, liveAddresses: new Set(['ssh-a/t3k']) });
  assert.equal(execCalls.length, 2);

  // 4. User switches back to main pane and runs /rename -> new main title!
  now += 5_000;
  sideToParent.set('检查缓存失效原因', { parentId: 'main-1', parentName: '重命名后的主任务' });
  const termRenamed = { ...termMain, title: '重命名后的主任务 | repo' };
  // Briefly holds old main while verifying new title is not a side session
  assert.equal(sessionLabel(agent, termRenamed, '1', null, resolver), '重构构建流水线 | repo');
  resolver.flush(makeCx(), { allowExec: true, liveAddresses: new Set(['ssh-a/t3k']) });
  await Promise.all(pendingPromises.splice(0));
  assert.equal(execCalls.length, 3);
  assert.equal(notifyCount, 2);
  // Now shows the renamed main title and records updated mainByAgent timestamp
  assert.equal(sessionLabel(agent, termRenamed, '1', null, resolver), '重命名后的主任务 | repo');

  // 5. User switches back to the ALREADY-CACHED side pane -> immediately shows renamed main title and refreshes cache
  now += 1_000;
  assert.equal(sessionLabel(agent, termSide, '1', null, resolver), '重命名后的主任务 | repo');
  resolver.flush(makeCx(), { allowExec: true, liveAddresses: new Set(['ssh-a/t3k']) });
  await Promise.all(pendingPromises.splice(0));
  assert.equal(execCalls.length, 4);
  assert.equal(sessionLabel(agent, termSide, '1', null, resolver), '重命名后的主任务 | repo');

  // 6. Restarted Codex process (new pid) does not hold previous process's main title
  const termRestarted = { ...termMain, foreground: { pid: 999, cwd: '/repo' }, title: '全新会话标题 | repo' };
  assert.equal(sessionLabel(agent, termRestarted, '1', null, resolver), '全新会话标题 | repo');
  resolver.flush(makeCx(), { allowExec: true, liveAddresses: new Set(['ssh-a/t3k']) });
  await Promise.all(pendingPromises.splice(0));
  assert.equal(sessionLabel(agent, termRestarted, '1', null, resolver), '全新会话标题 | repo');
});

test('createCodexMainTitleResolver backs off on exec errors and respects allowExec=false and dispose()', async () => {
  let now = 2_000_000;
  let calls = 0;
  let notifies = 0;
  const pending = [];
  const makeCx = () => ({
    spawn: (fn) => {
      pending.push(Promise.resolve().then(() => fn({ notify: () => { notifies += 1; } })));
    },
  });

  const resolver = createCodexMainTitleResolver({
    nowFn: () => now,
    retryBackoffMs: 60_000,
    execFn: async () => {
      calls += 1;
      return { code: 1, stdout: '', stderr: 'ssh unreachable' };
    },
  });

  const agent = { address: 'offline/t1', app: 'codex', program: { key: 'codex', name: 'Codex' } };
  const term = { address: 'offline/t1', created_ms: 1, foreground: { pid: 10 }, title: '一些标题 | dir' };

  // allowExec: false runs zero execs
  resolver.resolveTitle(agent, term, term.title);
  resolver.flush(makeCx(), { allowExec: false });
  assert.equal(calls, 0);

  // First failing exec enters backoff
  resolver.resolveTitle(agent, term, term.title);
  resolver.flush(makeCx(), { allowExec: true });
  await Promise.all(pending.splice(0));
  assert.equal(calls, 1);

  // Within backoff window -> 0 additional execs
  now += 10_000;
  resolver.resolveTitle(agent, { ...term, title: '另一标题 | dir' }, '另一标题 | dir');
  resolver.flush(makeCx(), { allowExec: true });
  assert.equal(calls, 1);

  // After backoff expires -> retries once; dispose prevents notify
  now += 60_000;
  resolver.resolveTitle(agent, { ...term, title: '另一标题 | dir' }, '另一标题 | dir');
  resolver.flush(makeCx(), { allowExec: true });
  resolver.dispose();
  await Promise.all(pending.splice(0));
  assert.equal(calls, 2);
  assert.equal(notifies, 0);
});

test('staged session-agents and sheet-side-aliases replace Codex btw side-session titles with main session names', async () => {
  for (const [modName, propsObj] of [
    ['session-agents', {}],
    ['sheet-side-aliases', { part: 'agents' }],
  ]) {
    const mod = await importMod(modName);
    if (!mod?.default) continue;

    const tmp = mkdtempSync(path.join(tmpdir(), `herdr-${modName}-side-`));
    try {
      const rt = new HerdrBenchRuntime(tmp);
      setActiveRuntime(rt);
      rt.state.window = { platform: 'macos', titlebar: 'none', buttons: false, maximized: false, fullscreen: false, active: true, visible: true };
      rt.state.props = propsObj;
      rt.state.spaces = [
        {
          id: 'ssh-1/sp1',
          index: 1,
          name: 'Demo Space',
          named: true,
          folder: '/workspace/demo_repo',
          machine: 'ssh-1',
          branch: 'master',
          active: true,
          status: 'idle',
          tabs: [{ id: 'ssh-1/tb1', index: 1, name: '1', named: false, active: true, status: 'idle', panes: 1, zoomed: false }],
        },
      ];
      rt.state.panes = [
        {
          pane: 'ssh-1/p1',
          terminal: 'ssh-1/t3k',
          tab: 'ssh-1/tb1',
          title: '⠸ 检查缓存失效原因 | demo_repo',
          name: null,
          cwd: '/workspace/demo_repo',
          branch: 'master',
          status: 'working',
          app: 'codex',
          program: { key: 'codex', name: 'Codex', icon: 'icons/codex.svg', tint: false, shell: false, agent: true },
          focused: true,
          zoomed: false,
          movable: false,
        },
      ];
      rt.state.agents = [
        {
          address: 'ssh-1/t3k',
          pane: 'ssh-1/p1',
          space: 'ssh-1/sp1',
          space_name: 'Demo Space',
          tab: 'ssh-1/tb1',
          tab_index: 1,
          tab_name: '1',
          status: 'working',
          since: Date.now() - 120_000,
          app: 'codex',
          program: { key: 'codex', name: 'Codex', icon: 'icons/codex.svg', tint: false, shell: false, agent: true },
          title: '⠸ 检查缓存失效原因 | demo_repo',
          pane_name: null,
          seq: 10,
          pinned: false,
          focused: true,
        },
      ];
      rt.state.terminals = [
        {
          address: 'ssh-1/t3k',
          state: 'live',
          created_ms: 1000,
          cwd: '/workspace/demo_repo',
          foreground: { name: 'codex', pid: 4242, cwd: '/workspace/demo_repo' },
          title: '⠸ 检查缓存失效原因 | demo_repo',
          report: { app: 'codex', state: 'working' },
          program: { key: 'codex', name: 'Codex', icon: 'icons/codex.svg', tint: false, shell: false, agent: true },
          labels: {},
        },
      ];
      rt.sharedStore.set('agents.sort', 'grouped');

      let execCount = 0;
      rt.execHandler = async (_cmd, args, opts) => {
        execCount += 1;
        assert.equal(opts.on, 'ssh-1');
        const payload = JSON.parse(args[2]);
        const results = {};
        for (const q of payload.queries) {
          results[q.key] = q.candidates.includes('检查缓存失效原因')
            ? { matched: '检查缓存失效原因', parentId: 'main-1', parentName: '重构构建流水线' }
            : null;
        }
        return { code: 0, stdout: JSON.stringify({ results }), stderr: '' };
      };

      const view = new mod.default();
      const cx = rt.createContext(modName);
      view.init?.(propsObj, cx);
      rt.renderView(view, cx, modName);
      await rt.flushMicrotasks(12);
      assert.equal(execCount, 1);

      const tree = rt.renderView(view, cx, modName);
      const texts = collectStrings(tree);
      assert.equal(
        texts.some((s) => s.includes('重构构建流水线')),
        true,
        `${modName} should display parent main session name, got: ${JSON.stringify(texts)}`,
      );
      assert.equal(
        texts.some((s) => s.includes('检查缓存失效原因')),
        false,
        `${modName} must not display side session name`,
      );

      // Subsequent renders trigger zero additional execs
      rt.renderView(view, cx, modName);
      await rt.flushMicrotasks(8);
      assert.equal(execCount, 1);

      view.close?.(cx);
      rt.clearTimersAndWatches();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
});
