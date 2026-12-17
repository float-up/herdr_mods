/**
 * Deterministic Node (--expose-gc) CPU, FFI, Timer, Redraw & Memory/Leak
 * benchmark suite executing the real Herdr mod bundles against herdr_harness.mjs.
 */
import { installModuleHooks, HerdrBenchRuntime, setActiveRuntime, createWorkspaceFixture, forceGc, heapUsedMb, statsMs, timeSamples } from './herdr_harness.mjs';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

installModuleHooks();

const manifestPath = process.argv[2];
if (!manifestPath) {
  console.error('Usage: node --expose-gc scripts/bench/mod_bench.mjs <manifest.json> [filter]');
  process.exit(2);
}
const filterArg = (process.argv[3] || '').toLowerCase();

import { readFileSync } from 'node:fs';
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

const modCache = new Map();
async function loadMod(name) {
  if (!manifest[name]) return null;
  if (modCache.has(name)) return modCache.get(name);
  const loaded = await import(pathToFileURL(manifest[name].entry).href);
  modCache.set(name, loaded);
  return loaded;
}

async function loadSubmodule(modName, relFile) {
  if (!manifest[modName]) return null;
  const full = path.join(manifest[modName].dir, relFile);
  return await import(pathToFileURL(full).href);
}

function makeSandboxTemp(prefix) {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSyntheticSourceFile(lines = 2500) {
  const out = [];
  for (let i = 0; i < lines; i++) {
    out.push(`export function handler_${i}(alpha, beta, config) { const value = alpha + beta * ${i}; return value ? "item_${i}_token" : null; }`);
  }
  return out.join('\n') + '\n';
}

function makeSyntheticPorcelainBlame(lines = 2500) {
  const out = [];
  for (let i = 1; i <= lines; i++) {
    const sha = String((i % 25) + 1).padStart(40, 'a');
    out.push(`${sha} ${i} ${i} 1`);
    if (i <= 25) {
      out.push(`author Dev User ${i}`);
      out.push(`author-mail <dev${i}@example.com>`);
      out.push(`author-time ${1750000000 + i * 3600}`);
      out.push(`author-tz +0800`);
      out.push(`committer Dev User ${i}`);
      out.push(`committer-mail <dev${i}@example.com>`);
      out.push(`committer-time ${1750000000 + i * 3600}`);
      out.push(`committer-tz +0800`);
      out.push(`summary feat(editor): update handler ${i} (#${1000 + i})`);
      out.push(`filename src/sample.js`);
    }
    out.push(`\texport function handler_${i - 1}(alpha, beta, config) { const value = alpha + beta * ${i - 1}; return value ? "item_${i - 1}_token" : null; }`);
  }
  return out.join('\n') + '\n';
}

function makeSyntheticDiff(hunks = 80, linesPerHunk = 60) {
  const out = ['diff --git a/src/large.js b/src/large.js', 'index 1111111..2222222 100644', '--- a/src/large.js', '+++ b/src/large.js'];
  for (let h = 0; h < hunks; h++) {
    const start = h * linesPerHunk + 1;
    out.push(`@@ -${start},${linesPerHunk} +${start},${linesPerHunk} @@ function section_${h}()`);
    for (let l = 0; l < linesPerHunk; l++) {
      const prefix = l % 5 === 0 ? '-' : (l % 5 === 1 ? '+' : ' ');
      out.push(`${prefix}\tconst entry_${h}_${l} = computeValue(input_${l}, options_${h}); // trailing comment ${l}`);
    }
  }
  return out.join('\n') + '\n';
}

function makeRuntime(tempBase) {
  const rt = new HerdrBenchRuntime({
    appHomeDir: path.join(tempBase, 'herdr-home'),
    homeDir: path.join(tempBase, 'user-home'),
  });
  mkdirSync(rt.appHomeDir, { recursive: true });
  mkdirSync(rt.homeDir, { recursive: true });
  setActiveRuntime(rt);
  return rt;
}

function mountView(rt, Cls, propsObj, tag) {
  rt.state.props = propsObj || {};
  const cx = rt.createContext(tag);
  const view = new Cls();
  view.init?.(propsObj || {}, cx);
  return { view, cx, propsObj: propsObj || {}, tag };
}

function renderMounted(rt, entry) {
  rt.state.props = entry.propsObj;
  return rt.renderView(entry.view, entry.cx, entry.tag);
}

const scenarios = [];
function register(id, title, fn) {
  scenarios.push({ id, title, fn });
}

// ============================================================================
// S1: Always-mounted layout chrome + done-inbox render fanout
// ============================================================================
register('S1_always_mounted_render_fanout', 'Always-mounted layout render CPU, elements & FFI fanout (200 frames)', async () => {
  const tmp = makeSandboxTemp('herdr-s1-');
  try {
    const rt = makeRuntime(tmp);
    createWorkspaceFixture(rt, { remoteMachines: 4, spacesPerMachine: 3, tabsPerSpace: 3, stickyDoneAgents: 1 });
    rt.execHandler = async () => ({ code: 0, stdout: '', stderr: '' });
    rt.hcHandler = async () => ({ code: 0, stdout: '[]', stderr: '' });

    const modsToMount = [
      ['git-tabs', {}, 'git-tabs'],
      ['remote-status', {}, 'remote-status'],
      ['compact-spaces', {}, 'compact-spaces'],
      ['session-agents', {}, 'session-agents'],
      ['sidebar-chrome', {}, 'sidebar-chrome-brand'],
      ['sidebar-chrome', { footer: true }, 'sidebar-chrome-footer'],
      ['done-inbox', {}, 'done-inbox'],
    ];
    const mounted = [];
    for (const [name, propsObj, tag] of modsToMount) {
      const m = await loadMod(name);
      if (m?.default) mounted.push(mountView(rt, m.default, propsObj, tag));
    }
    await rt.flushMicrotasks(12);
    // Warmup 5 frames
    for (let i = 0; i < 5; i++) {
      for (const entry of mounted) renderMounted(rt, entry);
    }

    forceGc();
    const heapBefore = heapUsedMb();
    rt.resetMetrics();
    const frames = 200;
    const timing = timeSamples(frames, () => {
      for (const entry of mounted) renderMounted(rt, entry);
    });
    const heapAfter = heapUsedMb();

    // Per-mod breakdown over 50 frames
    const perMod = {};
    for (const entry of mounted) {
      rt.resetMetrics();
      const t = timeSamples(50, () => renderMounted(rt, entry));
      perMod[entry.tag] = {
        mean_ms: t.mean_ms,
        ffi_per_frame: Number((rt.totalFfiCalls() / 50).toFixed(1)),
        elements_per_frame: Math.round(rt.metrics.elementsCreated / 50),
        terminals_per_frame: Number(((rt.metrics.ffi.terminals || 0) / 50).toFixed(2)),
        spaces_per_frame: Number(((rt.metrics.ffi.spaces || 0) / 50).toFixed(2)),
        shared_per_frame: Number(((rt.metrics.ffi.shared || 0) / 50).toFixed(2)),
        updates_per_frame: Number(((rt.metrics.ffi.updates || 0) / 50).toFixed(2)),
        setAgentOrder_per_frame: Number(((rt.metrics.ffi.setAgentOrder || 0) / 50).toFixed(2)),
      };
    }

    // Re-measure aggregate cleanly for main numbers
    rt.resetMetrics();
    const aggTiming = timeSamples(frames, () => {
      for (const entry of mounted) renderMounted(rt, entry);
    });

    rt.clearTimersAndWatches();
    return {
      mounted_mods: mounted.map((m) => m.tag),
      frames,
      frame_ms_mean: aggTiming.mean_ms,
      frame_ms_p95: aggTiming.p95_ms,
      elements_per_frame: Math.round(rt.metrics.elementsCreated / frames),
      ffi_calls_per_frame: Number((rt.totalFfiCalls() / frames).toFixed(1)),
      spaces_ffi_per_frame: Number(((rt.metrics.ffi.spaces || 0) / frames).toFixed(1)),
      terminals_ffi_per_frame: Number(((rt.metrics.ffi.terminals || 0) / frames).toFixed(1)),
      shared_ffi_per_frame: Number(((rt.metrics.ffi.shared || 0) / frames).toFixed(1)),
      updates_ffi_per_frame: Number(((rt.metrics.ffi.updates || 0) / frames).toFixed(1)),
      setAgentOrder_per_frame: Number(((rt.metrics.ffi.setAgentOrder || 0) / frames).toFixed(1)),
      setShared_in_render: rt.metrics.setSharedCount,
      localStorage_reads_per_frame: Number((rt.metrics.localStorageReads / frames).toFixed(1)),
      heap_delta_mb: Number((heapAfter - heapBefore).toFixed(3)),
      per_mod: perMod,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// S2: 60s virtual-clock idle timers, redraws, exec/hc & inactive editor polls
// ============================================================================
register('S2_idle_60s_timers_and_execs', '60s virtual-clock background timers, redraws & execs (focused vs hidden)', async () => {
  const tmp = makeSandboxTemp('herdr-s2-');
  try {
    async function simulateMode(modeName, windowState) {
      const rt = makeRuntime(path.join(tmp, modeName));
      const { spaces, panes, activeSpace, activeTab } = createWorkspaceFixture(rt, {
        remoteMachines: 3, spacesPerMachine: 3, tabsPerSpace: 3, stickyDoneAgents: 1,
      });
      // Create a local file for local editor panes
      const localFile = path.join(rt.homeDir, 'workspace/repo-0/src.js');
      mkdirSync(path.dirname(localFile), { recursive: true });
      writeFileSync(localFile, makeSyntheticSourceFile(120), 'utf8');

      // Add 4 code-search-files panes: 1 in active SSH tab, 3 in inactive tabs (2 local + 1 SSH)
      const editorTargets = [
        { space: activeSpace, tab: activeTab, file: `${activeSpace.folder}/a.js`, focused: false },
        { space: spaces[0], tab: spaces[0].tabs[0], file: localFile, focused: false },
        { space: spaces[1], tab: spaces[1].tabs[0], file: localFile, focused: false },
        { space: spaces[4], tab: spaces[4].tabs[0], file: `${spaces[4].folder}/b.js`, focused: false },
      ];
      const editorPaneEntries = editorTargets.map((t, i) => {
        const paneId = `p-ed-${i}`;
        panes.push({
          pane: paneId, terminal: null, mod: 'code-search-files', tab: t.tab.id,
          title: 'Files', name: null, cwd: t.space.folder, branch: 'main',
          status: null, app: null, program: null, focused: t.focused, zoomed: false, movable: true,
        });
        return { paneId, target: { root: t.space.folder, on: t.space.machine, space: t.space.id, tab: t.tab.id }, file: t.file, openTree: true };
      });

      rt.execHandler = async (cmd, args) => {
        if (cmd === 'sh' && args[1]?.includes('herdr-metrics')) {
          return { code: 0, stdout: 'CPU_CG2 500000 100000 100000\nMEM_CG2 2147483648 8589934592 500000000\nDISK 100000000 40000000\n', stderr: '' };
        }
        if (cmd === 'sh') {
          return { code: 0, stdout: 'STAT\t1024\t1760000000\t123\t456\tHEAD\taaaa\n', stderr: '' };
        }
        if (cmd === 'git') {
          return { code: 0, stdout: 'main\n', stderr: '' };
        }
        return { code: 0, stdout: '', stderr: '' };
      };
      rt.hcHandler = async (args) => {
        if (args[0] === 'machine') return { code: 0, stdout: JSON.stringify([{ name: 'remote-host-01', connected: true }]), stderr: '' };
        return { code: 0, stdout: '[]', stderr: '' };
      };
      rt.readFileHandler = async (p) => {
        if (p.endsWith('.js')) return makeSyntheticSourceFile(120);
        if (p.endsWith('HEAD')) return 'ref: refs/heads/main\n';
        return null;
      };

      const mounted = [];
      for (const [name, propsObj, tag] of [
        ['git-tabs', {}, 'git-tabs'],
        ['remote-status', {}, 'remote-status'],
        ['compact-spaces', {}, 'compact-spaces'],
        ['session-agents', {}, 'session-agents'],
        ['done-inbox', {}, 'done-inbox'],
      ]) {
        const m = await loadMod(name);
        if (m?.default) mounted.push(mountView(rt, m.default, propsObj, tag));
      }
      const EditorMod = await loadMod('code-search-files');
      if (EditorMod?.default) {
        for (let i = 0; i < editorPaneEntries.length; i++) {
          const ep = editorPaneEntries[i];
          mounted.push(mountView(rt, EditorMod.default, { pane: ep.paneId, target: ep.target, file: ep.file, openTree: ep.openTree }, `editor-${i}`));
        }
      }

      // Let initial loads settle for 2s under visible window
      for (const e of mounted) renderMounted(rt, e);
      await rt.advanceTime(2000);

      // Switch into target window state and measure clean 60s steady-state
      rt.state.window = { ...rt.state.window, ...windowState };
      for (const e of mounted) renderMounted(rt, e);
      await rt.flushMicrotasks(8);
      rt.resetMetrics();

      await rt.advanceTime(60_000);
      const snapshot = {
        timer_fires_per_min: rt.metrics.timerFires,
        active_timers: rt.activeTimerCount(),
        active_watches: rt.activeWatchCount(),
        notify_redraws_per_min: rt.metrics.notifyCount,
        notify_by_owner: { ...rt.metrics.notifyByOwner },
        exec_calls_per_min: rt.metrics.execCalls,
        exec_remote_per_min: rt.metrics.execRemoteCalls,
        exec_local_per_min: rt.metrics.execLocalCalls,
        exec_by_cmd: { ...rt.metrics.execByCmd },
        hc_calls_per_min: rt.metrics.hcCalls,
        readTextFile_per_min: rt.metrics.readTextFileCalls,
        readTextFile_kib_per_min: Number((rt.metrics.readTextFileBytes / 1024).toFixed(1)),
        setShared_per_min: rt.metrics.setSharedCount,
        ffi_calls_per_min: rt.totalFfiCalls(),
        panes_ffi_per_min: rt.metrics.ffi.panes || 0,
        spaces_ffi_per_min: rt.metrics.ffi.spaces || 0,
        terminals_ffi_per_min: rt.metrics.ffi.terminals || 0,
      };
      rt.clearTimersAndWatches();
      return snapshot;
    }

    const focused_ssh = await simulateMode('focused', { visible: true, active: true });
    const unfocused = await simulateMode('unfocused', { visible: true, active: false });
    const hidden = await simulateMode('hidden', { visible: false, active: false });
    return { focused_ssh, unfocused, hidden };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// S3: Pointer hover & window mouse-move 120Hz FFI storm
// ============================================================================
register('S3_pointer_hover_120hz', '120Hz pointer move & hover FFI/redraw storm (compact-spaces, git-tabs, session-agents)', async () => {
  const tmp = makeSandboxTemp('herdr-s3-');
  try {
    const rt = makeRuntime(tmp);
    createWorkspaceFixture(rt, { remoteMachines: 4, spacesPerMachine: 4, tabsPerSpace: 3 });

    const SpacesMod = await loadMod('compact-spaces');
    const TabsMod = await loadMod('git-tabs');
    const AgentsMod = await loadMod('session-agents');

    const spEntry = SpacesMod?.default ? mountView(rt, SpacesMod.default, {}, 'compact-spaces') : null;
    const tbEntry = TabsMod?.default ? mountView(rt, TabsMod.default, {}, 'git-tabs') : null;
    const agEntry = AgentsMod?.default ? mountView(rt, AgentsMod.default, {}, 'session-agents') : null;

    if (spEntry) renderMounted(rt, spEntry);
    if (tbEntry) renderMounted(rt, tbEntry);
    if (agEntry) renderMounted(rt, agEntry);
    await rt.flushMicrotasks(8);

    const rowMoves = rt.getHandlers('on_mouse_move', 'compact-spaces');
    const winMoves = rt.getHandlers('on_window_mouse_move', 'git-tabs');
    const agHovers = rt.getHandlers('on_hover', 'session-agents');

    rt.resetMetrics();
    const t0 = performance.now();
    // 1 second of 120Hz pointer movement (not dragging!)
    for (let i = 0; i < 120; i++) {
      if (rowMoves.length) {
        const h = rowMoves[i % rowMoves.length];
        h.fn({ position: { x: 100, y: 100 + (i % 300) }, pressed_button: null }, spEntry.cx);
      }
      for (const wm of winMoves) {
        wm.fn({ position: { x: 500 + i, y: 400 }, pressed_button: null }, tbEntry.cx);
      }
    }
    // 20 hover transitions between agent rows A -> B (enter B then leave A)
    let hoverPairs = 0;
    if (agHovers.length >= 2) {
      for (let i = 0; i < 20; i++) {
        const cur = agHovers[i % agHovers.length];
        const next = agHovers[(i + 1) % agHovers.length];
        next.fn(true, agEntry.cx);
        cur.fn(false, agEntry.cx);
        hoverPairs++;
      }
    }
    const elapsedMs = performance.now() - t0;

    rt.clearTimersAndWatches();
    return {
      elapsed_ms: Number(elapsedMs.toFixed(3)),
      row_mouse_move_handlers: rowMoves.length,
      win_mouse_move_handlers: winMoves.length,
      total_ffi_calls: rt.totalFfiCalls(),
      spaces_ffi_calls: rt.metrics.ffi.spaces || 0,
      checking_ffi_calls: rt.metrics.ffi.checking || 0,
      agent_hover_transitions: hoverPairs,
      agent_hover_notify_calls: rt.metrics.notifyByOwner['session-agents'] || 0,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// S4: Copy-toast large clipboard + notification burst & setShared storm
// ============================================================================
register('S4_copy_toast_and_notifications', '1 MiB clipboard copy-toast spike + 20 copy toasts + 10 bg notifications', async () => {
  const tmp = makeSandboxTemp('herdr-s4-');
  try {
    const rt = makeRuntime(tmp);
    createWorkspaceFixture(rt, { remoteMachines: 4, spacesPerMachine: 3, tabsPerSpace: 3 });

    // Part A: formatCopyToast + copy-toast-watcher on 1 MiB clipboard payload
    const copyModel = await loadSubmodule('git-tabs', 'copy-toast-model.js');
    const copyWatcherMod = await loadSubmodule('git-tabs', 'copy-toast-watcher.js');
    const oneMbLines = Array.from({ length: 16384 }, (_, i) => `log line ${i}: payload data alpha beta gamma delta 0123456789`).join('\n');
    const payloadBytes = Buffer.byteLength(oneMbLines);

    forceGc();
    const heapFmt0 = heapUsedMb();
    const fmtTiming = timeSamples(10, () => copyModel.formatCopyToast(oneMbLines));
    const heapFmt1 = heapUsedMb();

    rt.clipboard = 'initial';
    const watcher = copyWatcherMod.createCopyToastWatcher({
      checking: () => false,
      window: () => rt.state.window,
      focused: () => rt.state.focused,
      notify: () => { rt.metrics.toastNotifies++; return 't1'; },
      now: () => rt.nowMs,
    });
    const wCx = rt.createContext('copy-watcher');
    rt.resetMetrics();
    // Simulate 10 normal clicks outside tab bar + 1 drag copy of 1 MiB
    for (let i = 0; i < 10; i++) {
      watcher.onMouseDownOut({ button: 'left', click_count: 1, position: { x: 400, y: 400 } }, wCx);
      watcher.onWindowMouseUp({ button: 'left', position: { x: 400, y: 400 } }, wCx);
    }
    watcher.onMouseDownOut({ button: 'left', click_count: 1, position: { x: 400, y: 400 } }, wCx);
    watcher.onWindowMouseMove({ position: { x: 520, y: 420 }, pressed_button: 'left' }, wCx);
    rt.clipboard = oneMbLines;
    watcher.onWindowMouseUp({ button: 'left', position: { x: 520, y: 420 } }, wCx);
    const clickClipboardReads = rt.metrics.clipboardReads;

    // Part B: 20 foreground "已复制" copy toasts (5 redraws each) while done-inbox has items
    const ToastMod = await loadMod('system-toast');
    const InboxMod = await loadMod('done-inbox');
    const inbox = mountView(rt, InboxMod.default, {}, 'done-inbox');
    renderMounted(rt, inbox);

    rt.resetMetrics();
    const tCopy0 = performance.now();
    for (let i = 0; i < 20; i++) {
      const toast = mountView(rt, ToastMod.default, {
        title: '已复制 · 12 字',
        body: `copied text #${i}`,
        level: 'info',
        timeout: 4000,
        overlay: `ov-copy-${i}`,
      }, `toast-copy-${i}`);
      for (let r = 0; r < 5; r++) renderMounted(rt, toast);
      renderMounted(rt, inbox);
    }
    const copyToastMs = performance.now() - tCopy0;
    const copyToastMetrics = {
      elapsed_ms: Number(copyToastMs.toFixed(2)),
      total_ffi_calls: rt.totalFfiCalls(),
      agents_ffi: rt.metrics.ffi.agents || 0,
      terminals_ffi: rt.metrics.ffi.terminals || 0,
      panes_ffi: rt.metrics.ffi.panes || 0,
      spaces_ffi: rt.metrics.ffi.spaces || 0,
      setShared_calls: rt.metrics.setSharedCount,
      timer_after_created: rt.metrics.timerAfterCreated,
    };

    // Part C: 10 background agent-finished notifications with terminal-notifier missing
    rt.state.window = { ...rt.state.window, active: false, visible: false };
    rt.execHandler = async (cmd) => {
      if (cmd.includes('terminal-notifier')) throw new Error('ENOENT');
      return { code: 0, stdout: '', stderr: '' };
    };
    rt.resetMetrics();
    const tBg0 = performance.now();
    for (let i = 0; i < 10; i++) {
      const toast = mountView(rt, ToastMod.default, {
        title: 'Codex finished',
        body: `Completed job ${i}`,
        level: 'success',
        overlay: `ov-bg-${i}`,
        action: { name: 'agent.focus', args: { terminal: `remote-host-01/t${i + 1}` } },
      }, `toast-bg-${i}`);
      renderMounted(rt, toast);
    }
    await rt.flushMicrotasks(20);
    const bgMs = performance.now() - tBg0;
    const bgMetrics = {
      elapsed_ms: Number(bgMs.toFixed(2)),
      total_ffi_calls: rt.totalFfiCalls(),
      exec_spawns: rt.metrics.execCalls,
      setShared_calls: rt.metrics.setSharedCount,
    };

    rt.clearTimersAndWatches();
    return {
      clipboard_payload_kib: Math.round(payloadBytes / 1024),
      formatCopyToast_mean_ms: fmtTiming.mean_ms,
      formatCopyToast_p95_ms: fmtTiming.p95_ms,
      formatCopyToast_heap_delta_mb: Number((heapFmt1 - heapFmt0).toFixed(3)),
      clipboard_reads_for_10_clicks_1_drag: clickClipboardReads,
      copy_toasts_20x5_renders: copyToastMetrics,
      bg_notifications_10: bgMetrics,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// S5: Editor multi-tab EditorState retention, eager blame, 16 drafts & watchFolder re-arm
// ============================================================================
register('S5_editor_multitab_memory_and_drafts', 'Editor multi-tab EditorState, eager blame, 16x512KB drafts & watchFolder close bug', async () => {
  const tmp = makeSandboxTemp('herdr-s5-');
  try {
    const rt = makeRuntime(tmp);
    const { spaces, panes } = createWorkspaceFixture(rt, { remoteMachines: 1, spacesPerMachine: 2, tabsPerSpace: 3 });

    // Pre-populate 16 realistic draft files (~512 KiB each = ~8 MiB total on disk)
    const draftsDir = path.join(rt.appHomeDir, 'data/code-editor');
    const entriesDir = path.join(draftsDir, 'entries');
    mkdirSync(entriesDir, { recursive: true });
    const draftBlob = makeSyntheticSourceFile(2000); // ~240 KiB draft + ~240 KiB saved = ~480 KiB JSON
    const manifestEntries = {};
    for (let i = 0; i < 16; i++) {
      const fn = `draft-${i}.json`;
      writeFileSync(path.join(entriesDir, fn), JSON.stringify({ draftText: draftBlob + `// edit ${i}`, savedText: draftBlob }), 'utf8');
      manifestEntries[`local::/fake/file_${i}.js`] = { file: fn, updatedAt: rt.nowMs - i * 1000 };
    }
    writeFileSync(path.join(draftsDir, 'drafts.json'), JSON.stringify({ version: 2, entries: manifestEntries }), 'utf8');

    // Create 10 real local files (~240 KiB / 2,000 lines each)
    const repoDir = path.join(rt.homeDir, 'workspace/repo-0');
    mkdirSync(repoDir, { recursive: true });
    const filePaths = [];
    for (let i = 0; i < 10; i++) {
      const fp = path.join(repoDir, `file_${i}.js`);
      writeFileSync(fp, makeSyntheticSourceFile(2000), 'utf8');
      filePaths.push(fp);
    }

    const blameOut = makeSyntheticPorcelainBlame(2000);
    rt.execHandler = async (cmd, args) => {
      if (cmd === 'git' && args.includes('blame')) return { code: 0, stdout: blameOut, stderr: '' };
      if (cmd === 'git' && args.includes('log')) return { code: 0, stdout: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\tDev\t1750000000\tfeat: init (#42)\n', stderr: '' };
      if (cmd === 'git' && args.includes('get-url')) return { code: 0, stdout: 'https://github.com/org/repo.git\n', stderr: '' };
      if (cmd === 'git' && args.includes('--git-dir')) return { code: 0, stdout: '.git\n.git\n', stderr: '' };
      if (cmd === 'git' && args.includes('--show-toplevel')) return { code: 0, stdout: repoDir + '\n', stderr: '' };
      if (cmd === 'git' && args.includes('status')) return { code: 0, stdout: '', stderr: '' };
      if (cmd === 'sh') return { code: 0, stdout: filePaths.map((p) => `F\t${path.basename(p)}`).join('\n') + '\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    };

    const EditorMod = await loadMod('code-search-files');
    forceGc();
    const heapStart = heapUsedMb();
    rt.resetMetrics();

    // Mount 3 editor panes, each opening 8 files (simulating 3 open tabs)
    const mountedPanes = [];
    const tOpen0 = performance.now();
    for (let p = 0; p < 3; p++) {
      const paneId = `p-mem-${p}`;
      const sp = spaces[0];
      const tb = sp.tabs[p];
      panes.push({ pane: paneId, terminal: null, mod: 'code-search-files', tab: tb.id, title: 'Files', focused: p === 0, zoomed: false });
      const entry = mountView(rt, EditorMod.default, {
        pane: paneId,
        target: { root: repoDir, on: null, space: sp.id, tab: tb.id },
        file: filePaths[0],
        openTree: true,
      }, `editor-mem-${p}`);
      renderMounted(rt, entry);
      for (let w = 0; w < 20; w++) {
        await new Promise((r) => setTimeout(r, 10));
        await rt.flushMicrotasks(8);
        if ((entry.view.buffers?.length || 0) > 0 && entry.view.buffers.every((b) => !b.loading)) break;
      }
      // Open 7 more files inside the same pane
      for (let f = 1; f < 8; f++) {
        entry.view.openBuffer({ path: filePaths[f], cwd: repoDir, on: null, space: sp.id, focus: true }, entry.cx);
        for (let w = 0; w < 15; w++) {
          await new Promise((r) => setTimeout(r, 8));
          await rt.flushMicrotasks(8);
          if (entry.view.buffers.every((b) => !b.loading)) break;
        }
      }
      mountedPanes.push(entry);
    }
    // Wait for eager git blame + draft store reads to finish
    for (let w = 0; w < 25; w++) {
      await new Promise((r) => setTimeout(r, 15));
      await rt.advanceTime(50);
    }
    const openAllMs = performance.now() - tOpen0;

    forceGc();
    const heapAfterOpen = heapUsedMb();
    const liveEditorStatesOpen = rt.metrics.handles.EditorState.created - rt.metrics.handles.EditorState.released;
    const totalBuffers = mountedPanes.reduce((n, e) => n + (e.view.buffers?.length || 0), 0);
    const buffersWithBlameRows = mountedPanes.reduce((n, e) => n + (e.view.buffers || []).filter((b) => (b.blameRows?.length || 0) > 0).length, 0);
    const gitBlameExecs = rt.metrics.execByCmd.git || 0;
    const diskBytesReadOnOpen = rt.metrics.readTextFileBytes;
    const watchesBeforeClose = rt.activeWatchCount();

    // Test clean buffer close disk write amplification
    const writesBeforeCleanClose = rt.metrics.writeTextFileCalls;
    mountedPanes[0].view.handleCommand('close-panel', mountedPanes[0].cx);
    await rt.advanceTime(1200);
    const writesAfterCleanClose = rt.metrics.writeTextFileCalls - writesBeforeCleanClose;

    // Close ALL 3 panes and check watchFolder re-arm bug + FocusHandle leaks!
    const watchesCreatedBeforeClose = rt.metrics.watchCreated;
    for (const entry of mountedPanes) {
      await entry.view.close(entry.cx);
    }
    await rt.flushMicrotasks(12);
    const watchesAfterClose = rt.activeWatchCount();
    const watchesReArmedDuringClose = rt.metrics.watchCreated - watchesCreatedBeforeClose;
    const handlesAfterClose = rt.leakedHandles();

    rt.clearTimersAndWatches();
    return {
      panes_opened: 3,
      total_buffers_opened: totalBuffers,
      open_all_ms: Number(openAllMs.toFixed(1)),
      retained_heap_delta_mb: Number((heapAfterOpen - heapStart).toFixed(2)),
      live_EditorState_retained_while_open: liveEditorStatesOpen,
      buffers_with_eager_blameRows_despite_blameMode_off: buffersWithBlameRows,
      git_subprocesses_during_open: gitBlameExecs,
      disk_mib_read_during_open: Number((diskBytesReadOnOpen / (1024 * 1024)).toFixed(2)),
      disk_writes_on_clean_buffer_close: writesAfterCleanClose,
      watches_before_close: watchesBeforeClose,
      watches_after_close_leak: watchesAfterClose,
      watches_rearmed_on_close_bug: watchesReArmedDuringClose,
      leaked_handles_after_close: handlesAfterClose.byKind,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// S6: Explorer tree 2,000-node render, In-file Find worst cases & Remote Save encoding
// ============================================================================
register('S6_explorer_find_and_save_hotpaths', 'Explorer 2k-row render, in-file Find (500KB + whole-word), remote save (1 MiB)', async () => {
  const tmp = makeSandboxTemp('herdr-s6-');
  try {
    const rt = makeRuntime(tmp);
    createWorkspaceFixture(rt, { remoteMachines: 1, spacesPerMachine: 1, tabsPerSpace: 1 });
    const EditorMod = await loadMod('code-search-files');
    const findMod = await loadSubmodule('code-search-files', 'find.js');
    const saveMod = await loadSubmodule('code-search-files', 'file-save.js');

    // A: Explorer 2,000 entries across 20 expanded folders
    const entry = mountView(rt, EditorMod.default, { pane: 'p-exp', target: { root: '/repo', on: null, space: 'sp-0-0', tab: 'tb-1' }, openTree: true }, 'editor-exp');
    const treeEntries = new Map();
    const treeFolders = new Set();
    const rootChildren = [];
    for (let d = 0; d < 20; d++) {
      const dir = `dir_${d}`;
      rootChildren.push({ name: dir, dir: true, path: dir });
      treeFolders.add(dir);
      const kids = [];
      for (let f = 0; f < 99; f++) {
        kids.push({ name: `file_${f}.ts`, dir: false, path: `${dir}/file_${f}.ts` });
      }
      treeEntries.set(dir, kids);
    }
    treeEntries.set('', rootChildren);
    entry.view.root = '/repo';
    entry.view.treeOpen = true;
    entry.view.treeEntries = treeEntries;
    entry.view.treeFolders = treeFolders;
    entry.view.treeMarks = new Map([['dir_0/file_0.ts', 'M'], ['dir_0', 'M']]);

    rt.resetMetrics();
    const explorerTiming = timeSamples(30, () => renderMounted(rt, entry));
    const explorerElementsPerFrame = Math.round(rt.metrics.elementsCreated / 30);

    // B: In-file find on ~500 KiB file
    const bigText = makeSyntheticSourceFile(4200); // ~525 KiB
    const literalTiming = timeSamples(20, () => findMod.findMatches(bigText, 'handler_10', { caseSensitive: false, wholeWord: false, regex: false }));
    const wholeWordRejectTiming = timeSamples(10, () => findMod.findMatches(bigText, 'a', { caseSensitive: false, wholeWord: true, regex: false }));

    // C: Remote file save encoding (1 MiB UTF-8 mix)
    const oneMbText = ('export const 消息 = "hello world 0123456789 abcdefghij";\n').repeat(16500);
    forceGc();
    const saveHeap0 = heapUsedMb();
    const saveTiming = timeSamples(5, () => {
      const bytes = saveMod.utf8Bytes(oneMbText);
      const hash = saveMod.sha256Hex(bytes);
      const b64 = saveMod.bytesToBase64(bytes);
      return hash.length + b64.length;
    });
    const saveHeap1 = heapUsedMb();

    await entry.view.close(entry.cx);
    rt.clearTimersAndWatches();
    return {
      explorer_2k_render_ms_mean: explorerTiming.mean_ms,
      explorer_2k_render_ms_p95: explorerTiming.p95_ms,
      explorer_2k_elements_per_frame: explorerElementsPerFrame,
      find_500kb_literal_ms_mean: literalTiming.mean_ms,
      find_500kb_wholeword_1char_ms_mean: wholeWordRejectTiming.mean_ms,
      remote_save_1mb_encode_ms_mean: saveTiming.mean_ms,
      remote_save_1mb_heap_delta_mb: Number((saveHeap1 - saveHeap0).toFixed(2)),
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// S7: GitChanges diff parsing, untracked preview, refresh subprocesses & handle leaks
// ============================================================================
register('S7_git_changes_diff_and_refresh', 'GitChanges 4MB diff + 1MB untracked parse, refresh spawns & handle leaks', async () => {
  const tmp = makeSandboxTemp('herdr-s7-');
  try {
    const rt = makeRuntime(tmp);
    createWorkspaceFixture(rt, { remoteMachines: 1, spacesPerMachine: 1, tabsPerSpace: 2 });
    const ChangesMod = await loadMod('git-changes');
    const changesModel = await loadSubmodule('git-changes', 'model.js');

    const diffText = makeSyntheticDiff(100, 60); // ~6,000 diff lines
    const untrackedText = Array.from({ length: 25000 }, (_, i) => `line_${i}: const x = ${i}; // untracked content`).join('\n') + '\n';

    const diffTiming = timeSamples(15, () => changesModel.parseDiffRows(diffText));
    const untrackedTiming = timeSamples(15, () => changesModel.buildUntrackedDiffRows(untrackedText));

    rt.execHandler = async (cmd, args) => {
      if (args.includes('--show-toplevel')) return { code: 0, stdout: '/repo\n', stderr: '' };
      if (args.includes('--abbrev-ref')) return { code: 0, stdout: 'feat/perf\n', stderr: '' };
      if (args.includes('status')) return { code: 0, stdout: ' M src/a.js\0 M src/b.js\0', stderr: '' };
      if (args.includes('merge-base')) return { code: 0, stdout: '1111111111111111111111111111111111111111\n', stderr: '' };
      if (args.includes('rev-list')) return { code: 0, stdout: '3\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    };

    rt.resetMetrics();
    const gcView = mountView(rt, ChangesMod.default, { target: { root: '/repo', on: null, space: 'sp-0-0', tab: 'tb-1' }, scope: 'working' }, 'git-changes');
    await rt.flushMicrotasks(24);
    const refreshGitSpawns = rt.metrics.execByCmd.git || 0;
    const renderCallsBefore = rt.totalFfiCalls();
    rt.resetMetrics();
    const renderTiming = timeSamples(50, () => renderMounted(rt, gcView));
    const themeFfiPerRender = Number(((rt.metrics.ffi.theme || 0) / 50).toFixed(1));
    const settingsFfiPerRender = Number(((rt.metrics.ffi.settings || 0) / 50).toFixed(1));

    // Check close() existence & handle leak across 20 cycles
    rt.resetMetrics();
    for (let i = 0; i < 20; i++) {
      const v = mountView(rt, ChangesMod.default, { target: { root: '/repo', on: null, space: 'sp-0-0', tab: 'tb-1' } }, `gc-${i}`);
      await v.view.close?.(v.cx);
    }
    await rt.flushMicrotasks(12);
    const leaks = rt.leakedHandles();

    rt.clearTimersAndWatches();
    return {
      parseDiffRows_6k_ms_mean: diffTiming.mean_ms,
      buildUntrackedDiffRows_25k_ms_mean: untrackedTiming.mean_ms,
      working_scope_refresh_git_spawns: refreshGitSpawns,
      render_ms_mean: renderTiming.mean_ms,
      render_theme_ffi_per_frame: themeFfiPerRender,
      render_settings_ffi_per_frame: settingsFfiPerRender,
      has_close_method: typeof ChangesMod.default.prototype.close === 'function',
      leaked_handles_after_20_cycles: leaks.total,
      leaked_by_kind: leaks.byKind,
      init_ffi_calls: renderCallsBefore,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// S8: Smart Picker FFI amplification, filter typing & 60Hz scroll wheel
// ============================================================================
register('S8_smart_picker_ffi_and_scroll', 'Smart Picker 10-char filter + 60 scroll ticks FFI & CPU', async () => {
  const tmp = makeSandboxTemp('herdr-s8-');
  try {
    const PickerMod = await loadMod('smart-picker');
    if (!PickerMod?.default) return { skipped: true, reason: 'smart-picker upstream not installed' };
    const rt = makeRuntime(tmp);
    createWorkspaceFixture(rt, { remoteMachines: 4, spacesPerMachine: 4, tabsPerSpace: 3 });
    rt.hcHandler = async () => ({ code: 0, stdout: '[]', stderr: '' });

    const entry = mountView(rt, PickerMod.default, { overlay: 'ov-picker' }, 'smart-picker');
    renderMounted(rt, entry);
    await rt.flushMicrotasks(12);

    rt.resetMetrics();
    const t0 = performance.now();
    // Type 10 chars into filter input
    for (let i = 1; i <= 10; i++) {
      entry.view.input.set_value('repo-1-0'.slice(0, i));
      entry.view.input._emit('change', {}, entry.cx);
      renderMounted(rt, entry);
    }
    // Reset filter and fire 60 scroll wheel ticks (1s trackpad scroll)
    entry.view.input.set_value('');
    entry.view.input._emit('change', {}, entry.cx);
    renderMounted(rt, entry);

    const wheelHandlers = rt.getHandlers('on_scroll_wheel', 'smart-picker');
    for (let i = 0; i < 60; i++) {
      if (wheelHandlers.length) {
        wheelHandlers[0].fn({ delta: { y: -12 } }, entry.cx);
      }
      renderMounted(rt, entry);
    }
    const elapsedMs = performance.now() - t0;

    rt.clearTimersAndWatches();
    return {
      elapsed_ms: Number(elapsedMs.toFixed(2)),
      total_ffi_calls: rt.totalFfiCalls(),
      spaces_ffi_calls: rt.metrics.ffi.spaces || 0,
      shared_ffi_calls: rt.metrics.ffi.shared || 0,
      setShared_calls: rt.metrics.setSharedCount,
      terminals_ffi_calls: rt.metrics.ffi.terminals || 0,
      panes_ffi_calls: rt.metrics.ffi.panes || 0,
      agents_ffi_calls: rt.metrics.ffi.agents || 0,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// S9: Code Search streaming regroup, 300 arrow select()s, literalParts & recentFiles
// ============================================================================
register('S9_code_search_ui_and_recent', 'CodeSearch 2k stream regroup, 300 arrow selects, literalParts & recentFiles', async () => {
  const tmp = makeSandboxTemp('herdr-s9-');
  try {
    const rt = makeRuntime(tmp);
    createWorkspaceFixture(rt, { remoteMachines: 1, spacesPerMachine: 2, tabsPerSpace: 2 });
    const SearchMod = await loadMod('code-search');
    const modelMod = await loadSubmodule('code-search', 'model.js');
    const recentMod = await loadSubmodule('code-search', 'recent-files.js');

    const rows2k = Array.from({ length: 2000 }, (_, i) => ({
      path: `./src/pkg_${i % 120}/file_${i % 250}.cc`,
      line: (i % 500) + 1,
      column: 12,
      text: `  const element_${i} = evaluate_expression(engine_context, value_${i}) + "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";`,
    }));

    // 1. Streaming regroup across 13 batches of 160
    const tStream0 = performance.now();
    const acc = [];
    let grouped = null;
    for (let i = 0; i < rows2k.length; i += 160) {
      acc.push(...rows2k.slice(i, i + 160));
      grouped = modelMod.groupResults(acc, new Set());
    }
    const streamRegroupMs = performance.now() - tStream0;

    // 2. 300 arrow select() calls on real CodeSearch instance
    const entry = mountView(rt, SearchMod.default, { overlay: 'ov-search', target: { root: '/repo', on: null } }, 'code-search');
    entry.view.rows = rows2k;
    entry.view.grouped = grouped;
    entry.view.selected = 0;
    const tSel0 = performance.now();
    for (let i = 0; i < 300; i++) {
      entry.view.select(i, entry.cx);
    }
    const select300Ms = performance.now() - tSel0;

    // 3. 60 frames x 30 visible rows of literalParts on 650-char line with 1-char query "e"
    const longLine = 'const element = evaluate(engine, event, extra_feature_text); '.repeat(11);
    const tLit0 = performance.now();
    let totalParts = 0;
    for (let f = 0; f < 60; f++) {
      for (let r = 0; r < 30; r++) {
        totalParts += modelMod.literalParts(longLine, 'e', false).length;
      }
    }
    const literalPartsMs = performance.now() - tLit0;

    // 4. 500 rememberRecentFile calls on 200-entry list
    let recentList = rt.sharedStore.get('file-search.recent-files.v1') || [];
    const tRec0 = performance.now();
    for (let i = 0; i < 500; i++) {
      recentList = recentMod.rememberRecentFile(recentList, {
        on: null, space: 'sp-0-0', root: '/repo', path: `/repo/src/f_${i % 20}.js`,
      });
    }
    const recentMs = performance.now() - tRec0;

    // 5. Render theme() FFI fanout per CodeSearch.render()
    rt.resetMetrics();
    renderMounted(rt, entry);
    const renderThemeFfi = rt.metrics.ffi.theme || 0;

    await entry.view.close(entry.cx);
    rt.clearTimersAndWatches();
    return {
      stream_13_batches_regroup_ms: Number(streamRegroupMs.toFixed(2)),
      select_300_arrows_ms: Number(select300Ms.toFixed(2)),
      literalParts_60x30_ms: Number(literalPartsMs.toFixed(2)),
      literalParts_avg_spans_per_row: Number((totalParts / (60 * 30)).toFixed(1)),
      rememberRecentFile_500_ms: Number(recentMs.toFixed(2)),
      code_search_render_theme_ffi: renderThemeFfi,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// S10: Sticky Notes 300-note cold open + 50 typing keystrokes
// ============================================================================
register('S10_sticky_notes_300_open_and_typing', 'StickyNotes 300-note cold open & 50 editor keystrokes CPU/elements', async () => {
  const tmp = makeSandboxTemp('herdr-s10-');
  try {
    const rt = makeRuntime(tmp);
    const { spaces } = createWorkspaceFixture(rt, { remoteMachines: 1, spacesPerMachine: 3, tabsPerSpace: 1 });
    const activeSpace = spaces.find((s) => s.active) || spaces[0];

    const notesDir = path.join(rt.homeDir, 'Documents/herdr_sticky_notes');
    const stateDir = path.join(rt.appHomeDir, 'data/sticky-notes');
    mkdirSync(notesDir, { recursive: true });
    mkdirSync(stateDir, { recursive: true });

    const indexEntries = [];
    for (let i = 0; i < 300; i++) {
      const sp = i < 60 ? activeSpace : spaces[(i % (spaces.length - 1)) + 1] || activeSpace;
      const fp = path.join(notesDir, `note_${i}.txt`);
      const body = i === 0
        ? (`Title of large sticky note #0\n` + 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. 中文测试行。\n'.repeat(450))
        : (`Note #${i} summary line\nBody line 1 for note ${i}\nBody line 2 with details\n`.repeat(i % 5 === 0 ? 20 : 2));
      writeFileSync(fp, body, 'utf8');
      indexEntries.push({
        id: `n-${i}`,
        path: fp,
        created: rt.nowMs - i * 10_000,
        updated: rt.nowMs - i * 1000,
        color: i % 6,
        space: sp.id,
        spaceName: sp.name,
      });
    }
    writeFileSync(path.join(stateDir, 'index.json'), JSON.stringify(indexEntries), 'utf8');

    const NotesMod = await loadMod('sticky-notes');
    rt.resetMetrics();
    const tOpen0 = performance.now();
    const entry = mountView(rt, NotesMod.default, { overlay: 'ov-notes' }, 'sticky-notes');
    await rt.flushMicrotasks(40);
    // Allow async disk reads to resolve
    for (let w = 0; w < 20 && entry.view.loading; w++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const loadMs = performance.now() - tOpen0;
    const openMetrics = {
      load_ms: Number(loadMs.toFixed(2)),
      readTextFile_calls: rt.metrics.readTextFileCalls,
      readTextFile_max_concurrency: rt.metrics.readTextFileMaxConcurrency,
      readTextFile_mib: Number((rt.metrics.readTextFileBytes / (1024 * 1024)).toFixed(2)),
      mkdir_exec_spawns: rt.metrics.execByCmd.mkdir || 0,
      notes_loaded_in_memory: entry.view.notes.length,
    };

    // Show all 300 notes & open note #0 (~32 KB) in editor, then type 50 chars
    entry.view.showOtherSpaces = true;
    entry.view.openEditor(entry.view.notes[0], entry.cx);
    renderMounted(rt, entry);

    forceGc();
    const heapBeforeTyping = heapUsedMb();
    rt.resetMetrics();
    const typingTiming = timeSamples(50, (i) => {
      const cur = entry.view.editor.value();
      entry.view.editor.set_value(cur + 'a');
      entry.view.editor._emit('change', {}, entry.cx);
      renderMounted(rt, entry);
    });
    const heapAfterTyping = heapUsedMb();

    await entry.view.close(entry.cx);
    rt.clearTimersAndWatches();
    return {
      cold_open: openMetrics,
      typing_50_keystrokes_ms_mean: typingTiming.mean_ms,
      typing_50_keystrokes_ms_p95: typingTiming.p95_ms,
      elements_per_keystroke: Math.round(rt.metrics.elementsCreated / 50),
      spaces_ffi_per_keystroke: Number(((rt.metrics.ffi.spaces || 0) / 50).toFixed(1)),
      theme_ffi_per_keystroke: Number(((rt.metrics.ffi.theme || 0) / 50).toFixed(1)),
      typing_heap_delta_mb: Number((heapAfterTyping - heapBeforeTyping).toFixed(2)),
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// S11: ScratchClose & ScratchTerminal hot-path FFI
// ============================================================================
register('S11_scratch_hotpath_ffi', '100 normal shell Cmd+W (scratch-close) & 100 titlebar renders (scratch-terminal)', async () => {
  const tmp = makeSandboxTemp('herdr-s11-');
  try {
    const rt = makeRuntime(tmp);
    const { spaces, panes } = createWorkspaceFixture(rt, { remoteMachines: 4, spacesPerMachine: 3, tabsPerSpace: 3 });
    // Focus a normal shell tab (pane !== null, non-agent)
    const shellPane = panes.find((p) => p.program?.shell);
    const shellSpace = spaces.find((s) => s.tabs.some((t) => t.id === shellPane.tab));
    rt.state.focused = {
      space: shellSpace.id, tab: shellPane.tab, pane: shellPane.pane,
      terminal: shellPane.terminal, shown: null, agent: null, cwd: shellPane.cwd, selection: null,
    };

    const ScratchCloseMod = await loadMod('scratch-close');
    const ScratchTermMod = await loadMod('scratch-terminal');

    rt.resetMetrics();
    for (let i = 0; i < 100; i++) {
      mountView(rt, ScratchCloseMod.default, { overlay: `ov-sc-${i}` }, `sc-${i}`);
    }
    const closeMetrics = {
      terminals_ffi_per_cmd_w: Number(((rt.metrics.ffi.terminals || 0) / 100).toFixed(2)),
      spaces_ffi_per_cmd_w: Number(((rt.metrics.ffi.spaces || 0) / 100).toFixed(2)),
      panes_ffi_per_cmd_w: Number(((rt.metrics.ffi.panes || 0) / 100).toFixed(2)),
      agents_ffi_per_cmd_w: Number(((rt.metrics.ffi.agents || 0) / 100).toFixed(2)),
    };

    // ScratchTerminal titlebar renders while focused
    rt.state.focused = {
      space: shellSpace.id, tab: shellPane.tab, pane: null,
      terminal: shellPane.terminal, shown: null, agent: null, cwd: shellPane.cwd, selection: null,
    };
    const tbEntry = mountView(rt, ScratchTermMod.default, {
      mode: 'titlebar', overlay: 'ov-st', terminal: shellPane.terminal, cwd: shellPane.cwd,
    }, 'scratch-titlebar');
    rt.resetMetrics();
    for (let i = 0; i < 100; i++) renderMounted(rt, tbEntry);
    const titlebarTerminalsFfi = Number(((rt.metrics.ffi.terminals || 0) / 100).toFixed(2));

    rt.clearTimersAndWatches();
    return {
      scratch_close_normal_shell_tab: closeMetrics,
      scratch_titlebar_terminals_ffi_per_render: titlebarTerminalsFfi,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// S12: Native GPUI Handle & Global Keymap Leak Soak across all Overlay/Pane Mods
// ============================================================================
register('S12_native_handle_and_keymap_leak_soak', '30 open/close cycles per mod: native GPUI handle leaks & global bind_keys bloat', async () => {
  const tmp = makeSandboxTemp('herdr-s12-');
  try {
    const CYCLES = 30;
    const targets = [
      { name: 'code-search', props: () => ({ overlay: 'ov', target: { root: '/repo', on: null } }) },
      { name: 'file-search', props: () => ({ overlay: 'ov', target: { root: '/repo', on: null } }) },
      { name: 'code-search-files', props: (i) => ({ pane: `p-soak-${i}`, target: { root: '/repo', on: null, space: 'sp-0-0', tab: 'tb-1' }, openTree: false }) },
      { name: 'git-changes', props: () => ({ target: { root: '/repo', on: null, space: 'sp-0-0', tab: 'tb-1' } }) },
      { name: 'sticky-notes', props: () => ({ overlay: 'ov' }) },
      { name: 'smart-picker', props: () => ({ overlay: 'ov' }) },
      { name: 'scratch-close', props: () => ({ overlay: 'ov', mode: 'confirm', tabId: 'tb-1', tabName: 'feat-0', agentCount: 1 }) },
      { name: 'remote-download', props: () => ({ overlay: 'ov', machine: null, request: { items: [{ path: '/tmp/a.txt', name: 'a.txt', kind: 'file', size: 10 }] } }) },
      { name: 'mods-updater', props: () => ({ overlay: 'ov' }) },
      { name: 'compact-spaces', label: 'machine-alias-dialog', props: () => ({ renameMachineDialog: true, overlay: 'ov', machine: 'remote-host-01' }) },
    ];

    const perMod = {};
    let totalLeakedHandles = 0;
    let totalBindKeysEntries = 0;

    for (const target of targets) {
      const reportKey = target.label || target.name;
      const m = await loadMod(target.name);
      if (!m?.default) {
        perMod[reportKey] = { skipped: true };
        continue;
      }
      const rt = makeRuntime(path.join(tmp, reportKey));
      createWorkspaceFixture(rt, { remoteMachines: 2, spacesPerMachine: 1, tabsPerSpace: 1 });
      rt.execHandler = async () => ({ code: 0, stdout: '', stderr: '' });
      rt.hcHandler = async () => ({ code: 0, stdout: '[]', stderr: '' });
      rt.readFileHandler = async () => null;

      forceGc();
      const heap0 = heapUsedMb();
      rt.resetMetrics();

      for (let i = 0; i < CYCLES; i++) {
        const entry = mountView(rt, m.default, target.props(i), `${target.name}-${i}`);
        renderMounted(rt, entry);
        await rt.flushMicrotasks(4);
        if (typeof entry.view.close === 'function') {
          await entry.view.close(entry.cx);
        }
        await rt.flushMicrotasks(4);
      }
      forceGc();
      const heap1 = heapUsedMb();
      const leaks = rt.leakedHandles();
      const activeTimers = rt.activeTimerCount();
      const activeWatches = rt.activeWatchCount();
      totalLeakedHandles += leaks.total;
      totalBindKeysEntries += rt.metrics.bindKeysEntriesTotal;

      const leakedSummary = {};
      for (const [k, v] of Object.entries(leaks.byKind)) {
        if (v.created > 0) leakedSummary[k] = `${v.leaked}/${v.created}`;
      }
      perMod[reportKey] = {
        cycles: CYCLES,
        leaked_handles_total: leaks.total,
        leaked_by_kind: leakedSummary,
        active_timers_left: activeTimers,
        active_watches_left: activeWatches,
        global_bind_keys_accumulated: rt.metrics.bindKeysEntriesTotal,
        heap_delta_mb: Number((heap1 - heap0).toFixed(3)),
      };
      rt.clearTimersAndWatches();
    }

    return {
      cycles_per_mod: CYCLES,
      total_leaked_handles: totalLeakedHandles,
      total_global_bind_keys_accumulated: totalBindKeysEntries,
      per_mod: perMod,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// S13: Multi-SSH scale (10 remote machines x 30 spaces + 1 blackhole + 80ms RTT)
// ============================================================================
register('S13_multi_ssh_scale_and_blackhole', '10 SSH machines x 30 spaces + 1 blackhole timeout machine + 80ms RTT', async () => {
  const RTT_MS = 80;
  const HEALTHY_MACHINES = 10;
  const SPACES_PER_HEALTHY = 3; // 30 healthy remote spaces
  const BLACKHOLE_MACHINE = 'ssh-blackhole';
  const BLACKHOLE_SPACES = 6; // Enough to saturate global AT_ONCE=6 if not isolated
  const OFFLINE_MACHINE = 'ssh-offline';
  const OFFLINE_SPACES = 2;

  // --- Sub-test A: compact-spaces under 10 healthy + 1 blackhole + 1 offline ---
  let spacesMetrics;
  {
    const rt = new HerdrBenchRuntime();
    setActiveRuntime(rt);

    const spacesList = [];
    const panesList = [];
    const machinesState = [{ name: null, layout: 'ready' }];
    const hcMachines = [];

    const addMachineSpaces = (machineName, count, layoutState, hcState, activeFirst = false) => {
      machinesState.push({ name: machineName, layout: layoutState });
      hcMachines.push({ name: machineName, state: hcState, temporary: false });
      for (let j = 0; j < count; j++) {
        const spId = `${machineName}/sp-${j}`;
        const tabId = `${machineName}/tab-${j}`;
        const paneId = `${machineName}/pane-${j}`;
        const cwd = `/srv/work/${machineName}/repo-${j}`;
        spacesList.push({
          id: spId,
          index: spacesList.length + 1,
          name: `repo-${j}`,
          named: false,
          folder: cwd,
          machine: machineName,
          branch: 'main',
          active: activeFirst && j === 0,
          status: null,
          tabs: [{ id: tabId, index: 1, name: 'zsh', named: false, active: true, status: null, panes: 1, zoomed: false, settled: false }],
        });
        panesList.push({
          pane: paneId,
          terminal: `${machineName}/t-${j}`,
          tab: tabId,
          title: 'zsh',
          name: null,
          cwd,
          branch: 'main',
          status: null,
          app: null,
          program: { key: 'shell', name: 'zsh', icon: null, tint: true, tile: null, color: null, shell: true, agent: false },
          focused: activeFirst && j === 0,
          zoomed: false,
          movable: false,
          program_background: null,
        });
      }
    };

    // Place blackhole & offline machines BEFORE healthy machines to stress HoL blocking
    addMachineSpaces(BLACKHOLE_MACHINE, BLACKHOLE_SPACES, 'ready', 'connected', false);
    addMachineSpaces(OFFLINE_MACHINE, OFFLINE_SPACES, 'unavailable', 'unreachable', false);
    for (let m = 1; m <= HEALTHY_MACHINES; m++) {
      addMachineSpaces(`ssh-${m}`, SPACES_PER_HEALTHY, 'ready', 'connected', m === 1);
    }

    rt.state.spaces = spacesList;
    rt.state.machines = machinesState;
    rt.state.panes = panesList;
    rt.state.layout = { id: 'root', type: 'row', children: [{ id: 'sidebar', size: { px: 240 }, children: [{ id: 'spaces', size: { px: 240 } }] }] };
    rt.state.window = { ...rt.state.window, visible: true, active: true };

    const healthyResolved = new Set();
    let healthyAllResolvedAt = null;
    let blackholeExecs = 0;
    let offlineExecs = 0;
    let healthyExecs = 0;
    const tStart = rt.nowMs;

    rt.hcHandler = async (args) => {
      if (args[0] === 'machine' && args[1] === 'ls') {
        return { code: 0, stdout: JSON.stringify({ machines: hcMachines }), stderr: '' };
      }
      return { code: 0, stdout: '{}', stderr: '' };
    };

    rt.execHandler = async (cmd, args, opts = {}) => {
      const on = opts?.on ?? null;
      const timeout = opts?.timeout ?? 30_000; // Herdr default exec timeout is 30,000ms
      if (on === BLACKHOLE_MACHINE) {
        blackholeExecs++;
        await rt.virtualDelay(timeout);
        throw new Error(`exec timed out after ${timeout}ms`);
      }
      if (on === OFFLINE_MACHINE) {
        offlineExecs++;
        await rt.virtualDelay(Math.min(timeout, 2000));
        throw new Error('machine unavailable');
      }
      if (on) {
        healthyExecs++;
        await rt.virtualDelay(RTT_MS);
        const cwd = opts?.cwd || '/srv/work/repo';
        healthyResolved.add(`${on}\0${cwd}`);
        if (healthyAllResolvedAt === null && healthyResolved.size >= HEALTHY_MACHINES * SPACES_PER_HEALTHY) {
          healthyAllResolvedAt = rt.nowMs - tStart;
        }
        if (cmd === 'git' && args[0] === 'rev-parse') {
          if (args.includes('--symbolic-full-name')) {
            return { code: 0, stdout: `${cwd}\n${cwd}/.git\nrefs/heads/main\n`, stderr: '' };
          }
          if (args.includes('--git-common-dir')) {
            return { code: 0, stdout: `${cwd}/.git\n`, stderr: '' };
          }
          return { code: 0, stdout: `${cwd}\n`, stderr: '' };
        }
        if (cmd === 'git' && args[0] === 'symbolic-ref') {
          return { code: 0, stdout: 'refs/heads/main\n', stderr: '' };
        }
      }
      return { code: 0, stdout: '', stderr: '' };
    };

    const spacesMod = await loadMod('compact-spaces');
    const mounted = mountView(rt, spacesMod.default, {}, 'compact-spaces-s13');
    renderMounted(rt, mounted);

    // Run 3 minutes (180s) of virtual active window time
    await rt.advanceTime(180_000, { maxSteps: 50_000 });
    const totalRemoteGitExecs3m = healthyExecs + blackholeExecs + offlineExecs;
    const hcMachineLs3m = rt.metrics.hcCalls;
    mounted.view.close?.(mounted.cx);
    rt.clearTimersAndWatches();

    spacesMetrics = {
      healthy_spaces_total: HEALTHY_MACHINES * SPACES_PER_HEALTHY,
      healthy_spaces_resolved: healthyResolved.size,
      healthy_all_resolved_ms: healthyAllResolvedAt ?? 180_000,
      remote_git_execs_3min: totalRemoteGitExecs3m,
      healthy_git_execs_3min: healthyExecs,
      blackhole_git_execs_3min: blackholeExecs,
      offline_git_execs_3min: offlineExecs,
      hc_machine_ls_3min: hcMachineLs3m,
    };
  }

  // --- Sub-test B: code-search-files opening 3 remote files in same repo over 80ms RTT ---
  let editorMetrics;
  {
    const rt = new HerdrBenchRuntime();
    setActiveRuntime(rt);
    globalThis[Symbol.for('herdr.filesGitRemote.v2')]?.clear?.();
    globalThis[Symbol.for('herdr.filesGitDir.v1')]?.clear?.();
    globalThis[Symbol.for('herdr.filesGitReview.v1')]?.clear?.();
    globalThis[Symbol.for('herdr.codeEditor.claimedPanes.v2')]?.clear?.();
    globalThis[Symbol.for('herdr.codeEditor.tabSessions.v1')]?.clear?.();
    globalThis[Symbol.for('herdr.codeEditor.spaceSessions.v1')]?.clear?.();

    rt.state.spaces = [{ id: 'ssh-1/sp-0', name: 'repo', folder: '/srv/repo', machine: 'ssh-1', active: true, tabs: [{ id: 'ssh-1/tab-0', active: true }] }];
    rt.state.panes = [{ pane: 'ssh-1/pane-ed', mod: 'code-search-files', tab: 'ssh-1/tab-0', focused: true, zoomed: false }];
    rt.state.focused = { space: 'ssh-1/sp-0', tab: 'ssh-1/tab-0', pane: 'ssh-1/pane-ed', terminal: null, cwd: '/srv/repo' };

    const sampleContent = Array.from({ length: 120 }, (_, i) => `export const line_${i} = ${i};`).join('\n') + '\n';
    const fullPorcelain = Array.from({ length: 120 }, (_, i) =>
      `${'a'.repeat(40)} ${i + 1} ${i + 1} 1\nauthor Alice\nauthor-time 1760000000\nsummary feat: update handler (!4321)\nfilename f.js\n\texport const line_${i} = ${i};\n`
    ).join('');
    const singlePorcelain = `${'a'.repeat(40)} 1 1 1\nauthor Alice\nauthor-time 1760000000\nsummary feat: update handler\nfilename f.js\n\texport const line_0 = 0;\n`;

    let totalRemoteExecs = 0;
    let eagerFullBlameExecs = 0;
    let singleBlameExecs = 0;
    let ancestryPathExecs = 0;
    let repoMetaExecs = 0;

    rt.readFileHandler = async (filePath, opts) => {
      if (opts?.on === 'ssh-1') {
        await rt.virtualDelay(RTT_MS);
        return sampleContent;
      }
      return null;
    };

    rt.execHandler = async (cmd, args, opts = {}) => {
      if (!opts?.on) return { code: 0, stdout: '', stderr: '' };
      totalRemoteExecs++;
      await rt.virtualDelay(RTT_MS);
      if (cmd === 'sh') {
        return { code: 0, stdout: 'OK 1760000000 1760000000 3200 1001\nGIT ref:refs/heads/main:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n', stderr: '' };
      }
      if (cmd === 'git') {
        if (args.includes('blame')) {
          if (args.includes('-L')) {
            singleBlameExecs++;
            return { code: 0, stdout: singlePorcelain, stderr: '' };
          }
          eagerFullBlameExecs++;
          return { code: 0, stdout: fullPorcelain, stderr: '' };
        }
        if (args.includes('--ancestry-path')) {
          ancestryPathExecs++;
          return { code: 0, stdout: 'Merge branch feat into main\nSee merge request org/repo!4321\x1e', stderr: '' };
        }
        if (args.includes('show')) {
          // Commit body already includes MR reference so ancestry-path should be skippable
          return { code: 0, stdout: 'feat: update handler\n\nMerge request !4321\n', stderr: '' };
        }
        if (args.includes('remote')) {
          repoMetaExecs++;
          return { code: 0, stdout: 'git@example.com:org/repo.git\n', stderr: '' };
        }
        if (args.includes('rev-parse')) {
          repoMetaExecs++;
          return { code: 0, stdout: '/srv/repo/.git\n/srv/repo/.git\n', stderr: '' };
        }
        if (args.includes('log')) {
          // Subject has no MR number -> triggers scheduleReviewLookup (where git show DOES have !4321)
          return { code: 0, stdout: `${'b'.repeat(40)}\x1fAlice\x1f2 hours ago\x1ffeat: update handler\n`, stderr: '' };
        }
      }
      return { code: 0, stdout: '', stderr: '' };
    };

    const editorMod = await loadMod('code-search-files');
    const files = ['/srv/repo/src/a.js', '/srv/repo/src/sub/b.js', '/srv/repo/src/deep/c.js'];
    const mounted = mountView(rt, editorMod.default, {
      pane: 'ssh-1/pane-ed',
      initialRequest: { id: 'req-1', path: files[0], cwd: '/srv/repo', on: 'ssh-1', space: 'ssh-1/sp-0', tab: 'ssh-1/tab-0', showTree: false },
    }, 'editor-s13');
    await rt.advanceTime(600);
    mounted.view.openBuffer({ id: 'req-2', path: files[1], cwd: '/srv/repo', on: 'ssh-1', space: 'ssh-1/sp-0', tab: 'ssh-1/tab-0' }, mounted.cx);
    await rt.advanceTime(600);
    mounted.view.openBuffer({ id: 'req-3', path: files[2], cwd: '/srv/repo', on: 'ssh-1', space: 'ssh-1/sp-0', tab: 'ssh-1/tab-0' }, mounted.cx);
    await rt.advanceTime(600);

    await mounted.view.close?.(mounted.cx);
    rt.clearTimersAndWatches();

    editorMetrics = {
      files_opened: files.length,
      total_remote_execs: totalRemoteExecs,
      eager_full_blame_execs: eagerFullBlameExecs,
      single_line_blame_execs: singleBlameExecs,
      ancestry_path_execs: ancestryPathExecs,
      repo_meta_execs: repoMetaExecs,
    };
  }

  // --- Sub-test C: git-changes browsing 6 changed files x 3 passes over 80ms RTT ---
  let gitChangesMetrics;
  {
    const rt = new HerdrBenchRuntime();
    setActiveRuntime(rt);
    rt.state.spaces = [{ id: 'ssh-1/sp-0', name: 'repo', folder: '/srv/repo', machine: 'ssh-1', active: true, tabs: [{ id: 'ssh-1/tab-gc', active: true }] }];
    rt.state.panes = [{ pane: 'ssh-1/pane-gc', mod: 'git-changes', tab: 'ssh-1/tab-gc', focused: true, zoomed: false }];
    rt.state.focused = { space: 'ssh-1/sp-0', tab: 'ssh-1/tab-gc', pane: 'ssh-1/pane-gc', terminal: null, cwd: '/srv/repo' };

    const changedPaths = Array.from({ length: 6 }, (_, i) => `src/file_${i}.js`);
    let diffAndLogExecs = 0;

    rt.execHandler = async (cmd, args, opts = {}) => {
      if (opts?.on) await rt.virtualDelay(RTT_MS);
      if (cmd !== 'git') return { code: 0, stdout: '', stderr: '' };
      if (args.includes('rev-parse')) return { code: 0, stdout: '/srv/repo\n', stderr: '' };
      if (args.includes('branch')) return { code: 0, stdout: 'feat/ssh\n', stderr: '' };
      if (args.includes('status')) {
        return { code: 0, stdout: changedPaths.map(p => ` M ${p}\0`).join(''), stderr: '' };
      }
      if (args.includes('--numstat')) {
        return { code: 0, stdout: changedPaths.map(p => `5\t2\t${p}\0`).join(''), stderr: '' };
      }
      if (args.includes('diff')) {
        diffAndLogExecs++;
        return { code: 0, stdout: 'diff --git a/x b/x\n@@ -1,2 +1,3 @@\n context\n-old\n+new\n', stderr: '' };
      }
      if (args.includes('log')) {
        diffAndLogExecs++;
        return { code: 0, stdout: 'abc1234\x1fAlice\x1f1h ago\x1ffix\n', stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    };

    const gcMod = await loadMod('git-changes');
    const mounted = mountView(rt, gcMod.default, {
      target: { root: '/srv/repo', on: 'ssh-1', space: 'ssh-1/sp-0', tab: 'ssh-1/tab-gc' },
    }, 'gc-s13');
    await rt.advanceTime(600);
    const browseStartExecs = diffAndLogExecs;
    const files = mounted.view.grouped.files;
    // Browse all 6 files x 3 passes (18 selections)
    for (let pass = 0; pass < 3; pass++) {
      for (const f of files) {
        mounted.view.selectFile(f, mounted.cx);
        await rt.advanceTime(120);
      }
    }
    const browseExecs = diffAndLogExecs - browseStartExecs;
    mounted.view.close?.(mounted.cx);
    rt.clearTimersAndWatches();

    gitChangesMetrics = {
      selections: files.length * 3,
      diff_and_log_remote_execs: browseExecs,
    };
  }

  // --- Sub-test D: remote-status rapid switching across 6 SSH machines ---
  let remoteStatusMetrics;
  {
    const rt = new HerdrBenchRuntime();
    setActiveRuntime(rt);
    const probeOutput = 'CPU 1000 4000\nMEM 1024 4096\nDISK 100 500\n';
    let rapidSwitchExecs = 0;
    rt.execHandler = async (cmd, args, opts = {}) => {
      if (opts?.on) {
        rapidSwitchExecs++;
        await rt.virtualDelay(RTT_MS);
        return { code: 0, stdout: probeOutput, stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    };
    const makeSpace = (idx) => ({
      id: `ssh-${idx}/sp`,
      name: `sp-${idx}`,
      folder: '/srv/work',
      machine: `ssh-${idx}`,
      active: true,
      tabs: [{ id: `ssh-${idx}/tab`, active: true }],
    });
    rt.state.window = { ...rt.state.window, visible: true, active: true };
    rt.state.spaces = [makeSpace(1)];
    rt.state.focused = { space: 'ssh-1/sp', tab: 'ssh-1/tab', pane: null, terminal: null, cwd: '/srv/work' };

    const statusMod = await loadMod('remote-status');
    const mounted = mountView(rt, statusMod.default, {}, 'remote-status-s13');
    renderMounted(rt, mounted);
    await rt.advanceTime(300);
    rapidSwitchExecs = 0;

    // Rapidly step through ssh-2..ssh-6 (40ms each), then settle on ssh-6 for 400ms
    for (let m = 2; m <= 6; m++) {
      const sp = makeSpace(m);
      rt.state.spaces = [sp];
      rt.state.focused = { space: sp.id, tab: sp.tabs[0].id, pane: null, terminal: null, cwd: '/srv/work' };
      renderMounted(rt, mounted);
      await rt.advanceTime(40);
    }
    await rt.advanceTime(400);
    mounted.view.close?.(mounted.cx);
    rt.clearTimersAndWatches();

    remoteStatusMetrics = {
      rapid_switch_probe_execs: rapidSwitchExecs,
    };
  }

  return {
    topology: {
      healthy_remote_machines: HEALTHY_MACHINES,
      healthy_remote_spaces: HEALTHY_MACHINES * SPACES_PER_HEALTHY,
      blackhole_machines: 1,
      blackhole_spaces: BLACKHOLE_SPACES,
      offline_machines: 1,
      simulated_rtt_ms: RTT_MS,
    },
    spaces_blackhole_hol: spacesMetrics,
    editor_remote_open: editorMetrics,
    git_changes_remote_browsing: gitChangesMetrics,
    remote_status_rapid_switch: remoteStatusMetrics,
  };
});

// ============================================================================
// Execute selected scenarios
// ============================================================================
const results = {};
const errors = {};
const suiteStart = performance.now();

for (const sc of scenarios) {
  if (filterArg && !sc.id.toLowerCase().includes(filterArg) && !sc.title.toLowerCase().includes(filterArg)) {
    continue;
  }
  const t0 = performance.now();
  try {
    const data = await sc.fn();
    results[sc.id] = { title: sc.title, wall_ms: Number((performance.now() - t0).toFixed(1)), metrics: data };
  } catch (err) {
    errors[sc.id] = { message: String(err?.message || err), stack: String(err?.stack || '') };
  }
}

console.log(JSON.stringify({
  node_version: process.version,
  gc_exposed: typeof globalThis.gc === 'function',
  total_wall_ms: Number((performance.now() - suiteStart).toFixed(1)),
  scenarios: results,
  errors,
}, null, 2));

if (Object.keys(errors).length > 0) {
  process.exitCode = 1;
}
