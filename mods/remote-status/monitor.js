import { div } from 'gpui-kit';
import { h_flex } from 'gpui-base';
import { spaces, panes, focused, exec, window, checking } from 'herdr';
import {
  POLL_INTERVAL_MS, COLD_FOLLOWUP_MS, BACKOFF_INTERVAL_MS, EXEC_TIMEOUT_MS,
  PROBE_SCRIPT, shouldPollRemote, parseProbeOutput, computeCpuPercent, formatMetricsSummary,
} from './metrics.js';

function alpha(hex, aa) {
  return typeof hex === 'string' && hex.length === 7 ? hex + aa : hex;
}

function dimColor(hex, factor = 0.72) {
  if (typeof hex !== 'string' || !hex.startsWith('#')) return hex;
  if (hex.length === 7) return hex + Math.round(255 * factor).toString(16).padStart(2, '0');
  if (hex.length === 9) {
    const a = parseInt(hex.slice(7, 9), 16);
    if (Number.isFinite(a)) return hex.slice(0, 7) + Math.round(a * factor).toString(16).padStart(2, '0');
  }
  return hex;
}

function levelColor(level, t) {
  if (level === 'crit') return alpha(t.ansi1, 'e0');
  if (level === 'warn') return alpha(t.blocked ?? t.ansi3, 'd8');
  return alpha(t.foreground, 'b8');
}

function activeRemoteTarget(space, win) {
  const f = focused();
  if (!shouldPollRemote(space, f, win)) return null;
  let cwd = f?.cwd || '';
  if (!cwd) {
    const allPanes = panes();
    const pane = f?.pane ? allPanes.find(p => p.pane === f.pane) : null;
    if (pane?.cwd) {
      cwd = pane.cwd;
    } else {
      const tabIds = new Set((space.tabs ?? []).map(tab => tab.id));
      const fallback = allPanes.find(p => tabIds.has(p.tab) && p.cwd);
      cwd = fallback?.cwd || space.folder || '';
    }
  }
  return {
    machine: space.machine,
    cwd,
  };
}

function summaryRenderKey(summary) {
  if (!summary) return '';
  const itemsKey = (summary.items || [])
    .map(i => `${i.label}:${i.text}:${i.suffix ?? ''}:${i.level ?? ''}`)
    .join('|');
  return `${itemsKey}\0${summary.tooltip ?? ''}`;
}

export class RemoteMetricsMonitor {
  constructor(cx) {
    this.cache = new Map();
    this.activeMachine = null;
    this.wasInactive = false;
    this.pollTimer = null;
    this.followupTimer = null;
    this.switchTimer = null;
    if (!checking() && cx) {
      this.sync(spaces().find(s => s.active), cx);
    }
  }

  getState(machine) {
    let state = this.cache.get(machine);
    if (!state) {
      state = {
        prevSample: null,
        snapshot: null,
        summary: null,
        renderKey: '',
        diskPollAt: 0,
        failures: 0,
        nextPollAt: 0,
        inFlight: false,
      };
      if (this.cache.size >= 64) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(machine, state);
    }
    return state;
  }

  stopPolling() {
    this.pollTimer?.cancel();
    this.pollTimer = null;
    this.followupTimer?.cancel();
    this.followupTimer = null;
    this.switchTimer?.cancel();
    this.switchTimer = null;
  }

  ensurePolling(cx) {
    if (this.pollTimer || checking()) return;
    this.pollTimer = cx.timer.every(POLL_INTERVAL_MS, cx => this.tick(cx));
  }

  sync(space, cx) {
    if (checking()) return;
    const w = window();
    if (!space?.active || !space?.machine || w?.visible === false) {
      this.activeMachine = null;
      this.wasInactive = false;
      this.stopPolling();
      return;
    }
    // Keep the lightweight timer armed while an SSH space is visible so returning
    // OS focus (`window().active` false -> true) resumes polling even without a re-render.
    const wasStopped = !this.pollTimer;
    const switched = space.machine !== this.activeMachine;
    this.activeMachine = space.machine;
    if (wasStopped) this.ensurePolling(cx);
    if ((wasStopped || switched) && activeRemoteTarget(space, w)) {
      const state = this.getState(space.machine);
      const now = Date.now();
      const fresh = Boolean(state.snapshot?.updatedAt && !state.snapshot?.error && now - state.snapshot.updatedAt < 5000);
      this.switchTimer?.cancel();
      this.switchTimer = null;
      if (wasStopped && !fresh) {
        state.nextPollAt = 0;
        this.tick(cx, true);
      } else if (switched && !fresh) {
        const targetMachine = space.machine;
        this.switchTimer = cx.timer.after(150, (nextCx) => {
          this.switchTimer = null;
          if (this.activeMachine !== targetMachine) return;
          this.getState(targetMachine).nextPollAt = 0;
          this.tick(nextCx, true);
        });
      }
    }
  }

  refreshNow(cx) {
    const w = window();
    if (w?.visible === false || w?.active === false) return;
    const space = spaces().find(s => s.active);
    if (!activeRemoteTarget(space, w)) return;
    const state = this.getState(space.machine);
    state.nextPollAt = 0;
    state.diskPollAt = 0;
    this.ensurePolling(cx);
    this.tick(cx, true);
  }

  tick(cx, force = false) {
    if (checking()) return;
    const w = window();
    if (w?.visible === false) {
      this.activeMachine = null;
      this.wasInactive = false;
      this.stopPolling();
      return;
    }
    if (w?.active === false) {
      this.wasInactive = true;
      return;
    }
    const space = spaces().find(s => s.active);
    if (!space?.active || !space?.machine) {
      this.activeMachine = null;
      this.wasInactive = false;
      this.stopPolling();
      return;
    }
    const target = activeRemoteTarget(space, w);
    if (!target) {
      this.wasInactive = true;
      return;
    }
    const resumed = this.wasInactive;
    this.wasInactive = false;
    this.activeMachine = target.machine;
    const state = this.getState(target.machine);
    if (state.inFlight) return;
    const now = Date.now();
    if (!force && !resumed && now < state.nextPollAt) return;

    state.inFlight = true;
    const { machine, cwd } = target;
    const startedAt = now;
    const wantDisk = force || !state.snapshot?.disk || now >= state.diskPollAt;
    cx.spawn(async cx => {
      let shouldNotify = false;
      try {
        const res = await exec('sh', ['-c', PROBE_SCRIPT, 'herdr-metrics', cwd, wantDisk ? '1' : '0'], {
          on: machine,
          timeout: EXEC_TIMEOUT_MS,
        });
        if (res.code !== 0) throw new Error(res.stderr?.trim() || `exit ${res.code}`);
        const doneAt = Date.now();
        const duration = Math.max(0, doneAt - startedAt);
        const sample = parseProbeOutput(res.stdout, doneAt);
        const hadPrev = Boolean(state.prevSample);
        const cpuPct = computeCpuPercent(state.prevSample, sample);
        state.prevSample = sample;
        state.failures = 0;
        const adaptiveInterval = duration > 600
          ? Math.min(BACKOFF_INTERVAL_MS, Math.max(POLL_INTERVAL_MS - 150, duration * 3))
          : POLL_INTERVAL_MS - 150;
        state.nextPollAt = doneAt + adaptiveInterval;
        if (wantDisk && sample.disk) state.diskPollAt = doneAt + 30_000;
        state.snapshot = {
          cpu: sample.cpu,
          mem: sample.mem,
          disk: sample.disk ?? state.snapshot?.disk ?? null,
          cpuPct: cpuPct ?? state.snapshot?.cpuPct ?? null,
          updatedAt: doneAt,
          error: null,
        };
        if (!hadPrev && sample.cpu && this.activeMachine === machine && this.pollTimer) {
          this.followupTimer?.cancel();
          this.followupTimer = cx.timer.after(COLD_FOLLOWUP_MS, cx => {
            if (this.activeMachine === machine) this.tick(cx, true);
          });
        }
      } catch (err) {
        state.failures++;
        state.nextPollAt = Date.now() + (state.failures >= 2 ? BACKOFF_INTERVAL_MS : POLL_INTERVAL_MS);
        state.snapshot = {
          ...(state.snapshot ?? {}),
          error: `采集失败（${state.failures >= 2 ? '已降频至 10s 重试' : '稍后重试'}）：${String(err).slice(0, 80)}`,
        };
      } finally {
        state.inFlight = false;
        const nextSummary = formatMetricsSummary(state.snapshot, machine);
        const nextKey = summaryRenderKey(nextSummary);
        state.summary = nextSummary;
        if (nextKey !== state.renderKey) {
          state.renderKey = nextKey;
          shouldNotify = true;
        }
        if (shouldNotify) cx.notify();
      }
    });
  }

  snapshotFor(machine) {
    if (!machine) return null;
    return this.cache.get(machine)?.snapshot ?? null;
  }

  summaryFor(machine) {
    if (!machine) return null;
    const state = this.cache.get(machine);
    if (!state) return formatMetricsSummary(null, machine);
    if (!state.summary) {
      state.summary = formatMetricsSummary(state.snapshot, machine);
      state.renderKey = summaryRenderKey(state.summary);
    }
    return state.summary;
  }
}

export function renderRemoteMetrics(monitor, space, t, cx) {
  const machine = space?.machine;
  if (!machine || !monitor) return null;
  const { items, tooltip } = monitor.summaryFor(machine);
  return h_flex().id('remote-metrics').gap(12).px(4).h(20).items_center().rounded(4)
    .text_size(11.5).cursor_pointer().hover(s => s.bg(t.hover))
    .tooltip(tooltip)
    .on_click((_e, cx) => monitor.refreshNow(cx))
    .children(items.map(item => h_flex().gap(4).items_center()
      .child(div().text_size(11).text_color(t.muted).child(item.label))
      .child(div().text_color(item.text === '—' ? t.muted : levelColor(item.level, t))
        .child(item.text))
      .when(Boolean(item.suffix), d => d.child(
        div().text_color(dimColor(t.muted, 0.72)).child(item.suffix),
      ))));
}
