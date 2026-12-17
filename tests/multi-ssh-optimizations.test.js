import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HerdrBenchRuntime, installModuleHooks, setActiveRuntime } from '../scripts/bench/herdr_harness.mjs';

installModuleHooks();

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

let stagedRoot = null;
let manifest = null;

function ensureStaged() {
  if (manifest) return manifest;
  stagedRoot = mkdtempSync(path.join(tmpdir(), 'herdr-multi-ssh-test-'));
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
  return import(`${pathToFileURL(entry).href}?t=${Date.now()}-${Math.random().toString(16).slice(2)}`);
}

test.after(() => {
  if (stagedRoot) rmSync(stagedRoot, { recursive: true, force: true });
});

test('compact-spaces isolates blackhole SSH machine, skips offline machines, and clears backoff on reconnect', async () => {
  const mod = await importMod('compact-spaces');
  if (!mod) return; // Upstream spaces mod unavailable on CI without Herdr installed

  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);

  const spacesList = [];
  const panesList = [];
  const addHost = (host, count, activeFirst = false) => {
    for (let i = 0; i < count; i++) {
      const spId = `${host}/sp-${i}`;
      const tabId = `${host}/t-${i}`;
      const cwd = `/srv/${host}/repo-${i}`;
      spacesList.push({
        id: spId,
        index: spacesList.length + 1,
        name: `repo-${i}`,
        folder: cwd,
        machine: host,
        branch: 'main',
        active: activeFirst && i === 0,
        status: null,
        tabs: [{ id: tabId, index: 1, name: 'zsh', active: true, status: null, panes: 1 }],
      });
      panesList.push({
        pane: `${host}/p-${i}`,
        terminal: `${host}/term-${i}`,
        tab: tabId,
        cwd,
        branch: 'main',
        program: { key: 'shell', shell: true, agent: false },
        focused: activeFirst && i === 0,
      });
    }
  };
  addHost('ssh-blackhole', 6, false);
  addHost('ssh-offline', 2, false);
  addHost('ssh-ok-1', 2, true);
  addHost('ssh-ok-2', 2, false);

  rt.state.spaces = spacesList;
  rt.state.panes = panesList;
  rt.state.machines = [
    { name: null, layout: 'ready' },
    { name: 'ssh-blackhole', layout: 'ready' },
    { name: 'ssh-offline', layout: 'unavailable' },
    { name: 'ssh-ok-1', layout: 'ready' },
    { name: 'ssh-ok-2', layout: 'ready' },
  ];
  rt.state.layout = { id: 'root', type: 'row', children: [{ id: 'sidebar', size: { px: 240 }, children: [{ id: 'spaces', size: { px: 200 } }] }] };
  rt.hcHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({
      machines: [
        { name: 'ssh-blackhole', state: 'connected', temporary: false },
        { name: 'ssh-offline', state: 'unreachable', temporary: false },
        { name: 'ssh-ok-1', state: 'connected', temporary: false },
        { name: 'ssh-ok-2', state: 'connected', temporary: false },
      ],
    }),
    stderr: '',
  });

  const healthyResolved = new Set();
  let offlineExecs = 0;
  let blackholeExecs = 0;
  let blackholeTimeoutSeen = null;
  let resolvedAllHealthyAt = null;
  const startMs = rt.nowMs;

  rt.execHandler = async (cmd, args, opts = {}) => {
    const on = opts?.on;
    if (on === 'ssh-offline') {
      offlineExecs++;
      throw new Error('offline');
    }
    if (on === 'ssh-blackhole') {
      blackholeExecs++;
      blackholeTimeoutSeen = opts?.timeout ?? 30_000;
      await rt.virtualDelay(blackholeTimeoutSeen);
      throw new Error('timed out');
    }
    if (on) {
      await rt.virtualDelay(80);
      healthyResolved.add(`${on}:${opts.cwd}`);
      if (healthyResolved.size === 4 && resolvedAllHealthyAt === null) {
        resolvedAllHealthyAt = rt.nowMs - startMs;
      }
      return { code: 0, stdout: `${opts.cwd}\n${opts.cwd}/.git\nrefs/heads/main\n`, stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  const view = new mod.default();
  const cx = rt.createContext('compact-spaces');
  view.init({}, cx);
  rt.renderView(view, cx, 'compact-spaces');

  // After 1s, all 4 healthy spaces must already have resolved despite blackhole placed first
  await rt.advanceTime(1000);
  assert.equal(healthyResolved.size, 4);
  assert.ok(resolvedAllHealthyAt !== null && resolvedAllHealthyAt < 1000, `expected <1000ms, got ${resolvedAllHealthyAt}`);
  assert.equal(offlineExecs, 0);
  assert.equal(blackholeTimeoutSeen, 5000);

  // Advance through blackhole 5s timeout + 30s backoff: remaining queued blackhole keys are dropped and not hammered
  await rt.advanceTime(35_000);
  assert.equal(blackholeExecs, 2); // Only the initial per-machine cap of 2 ran; remaining 4 were dropped into backoff

  // Simulate ssh-offline coming back online: backoff cleared & spaces refreshed immediately
  rt.state.machines = rt.state.machines.map(m => (m.name === 'ssh-offline' ? { ...m, layout: 'ready' } : m));
  rt.execHandler = async (cmd, args, opts = {}) => {
    if (opts?.on === 'ssh-offline') {
      offlineExecs++;
      await rt.virtualDelay(50);
      return { code: 0, stdout: `${opts.cwd}\n${opts.cwd}/.git\nrefs/heads/main\n`, stderr: '' };
    }
    return { code: 0, stdout: `${opts.cwd}\n${opts.cwd}/.git\nrefs/heads/main\n`, stderr: '' };
  };
  await rt.advanceTime(2500);
  assert.equal(offlineExecs, 2);

  view.close(cx);
  rt.clearTimersAndWatches();
});

test('code-search-files uses on-demand blame for remote files, upgrades on enterBlameMode, short-circuits MR lookup, and reuses repo caches', async () => {
  const mod = await importMod('code-search-files');
  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  globalThis[Symbol.for('herdr.filesGitRemote.v2')]?.clear?.();
  globalThis[Symbol.for('herdr.filesGitDir.v1')]?.clear?.();
  globalThis[Symbol.for('herdr.filesGitReview.v1')]?.clear?.();
  globalThis[Symbol.for('herdr.codeEditor.claimedPanes.v2')]?.clear?.();

  rt.state.spaces = [{ id: 'ssh-1/sp', name: 'repo', folder: '/srv/repo', machine: 'ssh-1', active: true, tabs: [{ id: 'ssh-1/tab', active: true }] }];
  rt.state.panes = [{ pane: 'ssh-1/pane', mod: 'code-search-files', tab: 'ssh-1/tab', focused: true, zoomed: false }];
  rt.state.focused = { space: 'ssh-1/sp', tab: 'ssh-1/tab', pane: 'ssh-1/pane', terminal: null, cwd: '/srv/repo' };

  const content = 'const a = 1;\nconst b = 2;\n';
  const sha1 = '1'.repeat(40);
  const sha2 = '2'.repeat(40);
  let fullBlames = 0;
  let singleBlames = 0;
  let remoteUrlCalls = 0;
  let revParseCalls = 0;
  let ancestryCalls = 0;

  rt.readFileHandler = async (_p, opts) => (opts?.on === 'ssh-1' ? content : null);
  rt.execHandler = async (cmd, args, opts = {}) => {
    if (!opts?.on) return { code: 0, stdout: '', stderr: '' };
    if (cmd === 'sh') return { code: 0, stdout: 'OK 1 1 20 100\n', stderr: '' };
    if (cmd === 'git') {
      if (args.includes('blame')) {
        if (args.includes('-L')) {
          singleBlames++;
          const sha = args.includes('b.js') ? sha2 : sha1;
          return { code: 0, stdout: `${sha} 1 1 1\nauthor Dev\nauthor-time 1760000000\nsummary change\nfilename x\n\tconst a = 1;\n`, stderr: '' };
        }
        fullBlames++;
        return { code: 0, stdout: `${sha1} 1 1 2\nauthor Dev\nauthor-time 1760000000\nsummary change\nfilename x\n\tconst a = 1;\n${sha1} 2 2\n\tconst b = 2;\n`, stderr: '' };
      }
      if (args.includes('remote')) {
        remoteUrlCalls++;
        return { code: 0, stdout: 'git@example.com:org/repo.git\n', stderr: '' };
      }
      if (args.includes('rev-parse')) {
        revParseCalls++;
        return { code: 0, stdout: '/srv/repo/.git\n/srv/repo/.git\n', stderr: '' };
      }
      if (args.includes('show')) {
        // sha1 body contains MR ref -> should short-circuit ancestry-path
        // sha2 body has NO MR ref -> should fall back to ancestry-path
        if (args.includes(sha1)) return { code: 0, stdout: 'change\n\nMerge request !77\n', stderr: '' };
        return { code: 0, stdout: 'plain commit message\n', stderr: '' };
      }
      if (args.includes('--ancestry-path')) {
        ancestryCalls++;
        return { code: 0, stdout: 'Merge branch x\nSee merge request org/repo!88\x1e', stderr: '' };
      }
      if (args.includes('log')) {
        const sha = args.includes('b.js') ? sha2 : sha1;
        return { code: 0, stdout: `${sha}\x1fDev\x1f1h ago\x1fchange\n`, stderr: '' };
      }
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  const view = new mod.default();
  const cx = rt.createContext('editor');
  rt.state.props = {
    pane: 'ssh-1/pane',
    initialRequest: { id: 'r1', path: '/srv/repo/src/a.js', cwd: '/srv/repo', on: 'ssh-1', space: 'ssh-1/sp', tab: 'ssh-1/tab', showTree: false },
  };
  view.init(rt.state.props, cx);
  await rt.advanceTime(400);

  // Remote file #1: single-line blame ran, full-file blame did NOT run, MR short-circuited ancestry-path
  assert.equal(fullBlames, 0);
  assert.equal(singleBlames, 1);
  assert.equal(remoteUrlCalls, 1);
  assert.equal(revParseCalls, 1);
  assert.equal(ancestryCalls, 0);
  assert.equal(view.activeBuffer().activeReview?.number, '77');

  // Opening file #2 in nested subdir of same repo reuses repo-root REMOTE_CACHE & GIT_DIR_CACHE,
  // and sha2 (no MR in commit body) properly falls back to --ancestry-path
  view.openBuffer({ id: 'r2', path: '/srv/repo/src/nested/b.js', cwd: '/srv/repo', on: 'ssh-1', space: 'ssh-1/sp', tab: 'ssh-1/tab' }, cx);
  await rt.advanceTime(400);
  assert.equal(fullBlames, 0);
  assert.equal(singleBlames, 2);
  assert.equal(remoteUrlCalls, 1);
  assert.equal(revParseCalls, 1);
  assert.equal(ancestryCalls, 1);
  assert.equal(view.activeBuffer().activeReview?.number, '88');

  // Entering Blame mode upgrades single-line remote buffer to full-file blame immediately
  view.enterBlameMode(cx);
  await rt.advanceTime(200);
  assert.equal(fullBlames, 1);
  assert.equal(view.activeBuffer().blameFallbackSingle, false);

  await view.close(cx);
  rt.clearTimersAndWatches();
});

test('git-changes caches Diff and Commit within a refresh cycle and invalidates on refresh()', async () => {
  const mod = await importMod('git-changes');
  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  rt.state.spaces = [{ id: 'ssh-1/sp', name: 'repo', folder: '/srv/repo', machine: 'ssh-1', active: true, tabs: [{ id: 'ssh-1/t', active: true }] }];
  rt.state.panes = [{ pane: 'ssh-1/p', mod: 'git-changes', tab: 'ssh-1/t', focused: true }];
  rt.state.focused = { space: 'ssh-1/sp', tab: 'ssh-1/t', pane: 'ssh-1/p', cwd: '/srv/repo' };

  let diffExecs = 0;
  let logExecs = 0;
  rt.execHandler = async (cmd, args) => {
    if (cmd !== 'git') return { code: 0, stdout: '', stderr: '' };
    if (args.includes('rev-parse')) return { code: 0, stdout: '/srv/repo\n', stderr: '' };
    if (args.includes('branch')) return { code: 0, stdout: 'main\n', stderr: '' };
    if (args.includes('status')) return { code: 0, stdout: ' M a.js\0 M b.js\0', stderr: '' };
    if (args.includes('--numstat')) return { code: 0, stdout: '1\t1\ta.js\x001\t1\tb.js\x00', stderr: '' };
    if (args.includes('diff')) {
      diffExecs++;
      return { code: 0, stdout: 'diff --git a/a b/a\n@@ -1,1 +1,1 @@\n-old\n+new\n', stderr: '' };
    }
    if (args.includes('log')) {
      logExecs++;
      return { code: 0, stdout: 'abc1234\x1fDev\x1f1h ago\x1ffix\n', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  const view = new mod.default();
  const cx = rt.createContext('gc');
  rt.state.props = { target: { root: '/srv/repo', on: 'ssh-1', space: 'ssh-1/sp', tab: 'ssh-1/t' } };
  view.init(rt.state.props, cx);
  await rt.advanceTime(200);

  // Initial refresh auto-selects file[0] (a.js)
  assert.equal(diffExecs, 1);
  assert.equal(logExecs, 1);

  const [fileA, fileB] = view.grouped.files;
  view.selectFile(fileB, cx);
  await rt.advanceTime(100);
  assert.equal(diffExecs, 2);
  assert.equal(logExecs, 2);

  // Switching back to fileA and fileB must hit cache (0 additional remote execs)
  view.selectFile(fileA, cx);
  await rt.advanceTime(100);
  view.selectFile(fileB, cx);
  await rt.advanceTime(100);
  assert.equal(diffExecs, 2);
  assert.equal(logExecs, 2);

  // Calling refresh() invalidates cache and re-fetches
  view.refresh(cx);
  await rt.advanceTime(200);
  assert.equal(diffExecs, 3);
  assert.equal(logExecs, 3);

  view.close();
  rt.clearTimersAndWatches();
});

test('remote-status debounces rapid pass-through switches, reuses fresh snapshots, and adapts on slow hosts', async () => {
  const mod = await importMod('remote-status');
  if (!mod) return;

  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  const probed = [];
  let probeDelay = 50;
  rt.execHandler = async (_cmd, _args, opts = {}) => {
    if (opts?.on) {
      probed.push(opts.on);
      await rt.virtualDelay(probeDelay);
      return { code: 0, stdout: 'up=100.0\ncg=2\nc2_us=1000\nc2_max=400000 100000\nm2_cur=1024\nm2_max=4096\nncpu=4\n', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const mkSpace = (m) => ({ id: `${m}/sp`, name: m, folder: '/w', machine: m, active: true, tabs: [{ id: `${m}/t`, active: true }] });
  rt.state.window = { ...rt.state.window, visible: true, active: true };
  rt.state.spaces = [mkSpace('ssh-1')];
  rt.state.focused = { space: 'ssh-1/sp', tab: 'ssh-1/t', pane: null, terminal: null, cwd: '/w' };

  const view = new mod.default();
  const cx = rt.createContext('remote-status');
  view.init({}, cx);
  rt.renderView(view, cx, 'remote-status');
  await rt.advanceTime(200);
  assert.deepEqual(probed, ['ssh-1']);
  probed.length = 0;

  // Rapidly step across ssh-2, ssh-3, ssh-4 (40ms each) and settle on ssh-4
  for (const m of ['ssh-2', 'ssh-3', 'ssh-4']) {
    rt.state.spaces = [mkSpace(m)];
    rt.state.focused = { space: `${m}/sp`, tab: `${m}/t`, pane: null, terminal: null, cwd: '/w' };
    rt.renderView(view, cx, 'remote-status');
    await rt.advanceTime(40);
  }
  await rt.advanceTime(250);
  assert.deepEqual(probed, ['ssh-4']);

  // Switching back to ssh-1 within 5s reuses its fresh cached snapshot without immediate re-probe
  probed.length = 0;
  rt.state.spaces = [mkSpace('ssh-1')];
  rt.state.focused = { space: 'ssh-1/sp', tab: 'ssh-1/t', pane: null, terminal: null, cwd: '/w' };
  rt.renderView(view, cx, 'remote-status');
  await rt.advanceTime(300);
  assert.deepEqual(probed, []);

  // Slow host (>600ms probe) widens nextPollAt adaptively
  probeDelay = 1200;
  view.metrics.refreshNow(cx);
  await rt.advanceTime(1300);
  const st = view.metrics.cache.get('ssh-1');
  assert.ok(st.nextPollAt - st.snapshot.updatedAt >= 3600, `expected adaptive backoff >= 3600ms, got ${st.nextPollAt - st.snapshot.updatedAt}`);

  view.close();
  rt.clearTimersAndWatches();
});

test('session-agents persists folded group ids across reloads via localStorage', async () => {
  const mod = await importMod('session-agents');
  if (!mod) return;

  const rt = new HerdrBenchRuntime();
  setActiveRuntime(rt);
  rt.localStorageMap.set('agents.folded', JSON.stringify(['sp-ssh-1/sp-0', 'sp-ssh-2/sp-1']));

  const view = new mod.default();
  const cx = rt.createContext('agents');
  view.init({}, cx);
  assert.equal(view.folded.has('sp-ssh-1/sp-0'), true);
  assert.equal(view.folded.has('sp-ssh-2/sp-1'), true);

  view.close();
  rt.clearTimersAndWatches();
});
