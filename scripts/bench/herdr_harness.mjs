/**
 * Instrumented GPUI + Herdr runtime harness for deterministic CPU, FFI, timer,
 * redraw, element-allocation, and native-handle-leak benchmarking in Node.js.
 */
import { registerHooks } from 'node:module';
import { performance } from 'node:perf_hooks';
import { readFile, writeFile, rename, unlink, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';

const GLOBAL_KEY = Symbol.for('herdr.bench.runtime.v1');

const NOOP_CHAIN = function () { return this; };
const NOOP_STYLE = new Proxy({}, { get: () => NOOP_CHAIN });
const PROTO_FALLBACK = new Proxy({}, {
  get(_target, prop) {
    if (typeof prop === 'symbol') return undefined;
    if (prop === 'then') return undefined;
    return NOOP_CHAIN;
  },
});

class MockElement {
  constructor(tag, runtime) {
    this._tag = tag;
    this._rt = runtime;
    this._id = null;
    this._children = null;
    runtime.metrics.elementsCreated++;
  }
  id(v) { this._id = v; return this; }
  child(c) {
    if (c !== null && c !== undefined && c !== false) {
      if (!this._children) this._children = [];
      this._children.push(c);
    }
    return this;
  }
  children(list) {
    if (Array.isArray(list)) {
      if (!this._children) this._children = [];
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (c !== null && c !== undefined && c !== false) this._children.push(c);
      }
    }
    return this;
  }
  when(cond, fn) {
    if (cond && typeof fn === 'function') fn(this);
    return this;
  }
  hover(fn) {
    if (typeof fn === 'function') fn(NOOP_STYLE);
    return this;
  }
  active(fn) {
    if (typeof fn === 'function') fn(NOOP_STYLE);
    return this;
  }
  on_click(fn) { this._rt._recordHandler('on_click', this._id, fn); return this; }
  on_mouse_down(btn, fn) {
    const cb = typeof btn === 'function' ? btn : fn;
    this._rt._recordHandler('on_mouse_down', this._id, cb);
    return this;
  }
  on_mouse_up(btn, fn) {
    const cb = typeof btn === 'function' ? btn : fn;
    this._rt._recordHandler('on_mouse_up', this._id, cb);
    return this;
  }
  on_mouse_move(fn) { this._rt._recordHandler('on_mouse_move', this._id, fn); return this; }
  on_mouse_down_out(fn) { this._rt._recordHandler('on_mouse_down_out', this._id, fn); return this; }
  on_window_mouse_move(fn) { this._rt._recordHandler('on_window_mouse_move', this._id, fn); return this; }
  on_window_mouse_up(btn, fn) {
    const cb = typeof btn === 'function' ? btn : fn;
    this._rt._recordHandler('on_window_mouse_up', this._id, cb);
    return this;
  }
  on_hover(fn) { this._rt._recordHandler('on_hover', this._id, fn); return this; }
  on_key_down(fn) { this._rt._recordHandler('on_key_down', this._id, fn); return this; }
  on_scroll_wheel(fn) { this._rt._recordHandler('on_scroll_wheel', this._id, fn); return this; }
  on_size_change(fn) { this._rt._recordHandler('on_size_change', this._id, fn); return this; }
  on_item_click(fn) { this._rt._recordHandler('on_item_click', this._id, fn); return this; }
  on_action(name, fn) { this._rt._recordHandler(`on_action:${name}`, this._id, fn); return this; }
  drag_paths() { this._rt.metrics.dragPathsCalls++; return this; }
  // Hot style methods on prototype to bypass Proxy trap overhead
  size_full() { return this; }
  flex_1() { return this; }
  flex_row() { return this; }
  flex_col() { return this; }
  flex_wrap() { return this; }
  items_center() { return this; }
  items_start() { return this; }
  items_end() { return this; }
  justify_between() { return this; }
  justify_center() { return this; }
  justify_end() { return this; }
  justify_start() { return this; }
  shrink_0() { return this; }
  grow() { return this; }
  w() { return this; }
  h() { return this; }
  min_w() { return this; }
  max_w() { return this; }
  min_h() { return this; }
  max_h() { return this; }
  p() { return this; }
  px() { return this; }
  py() { return this; }
  pt() { return this; }
  pb() { return this; }
  pl() { return this; }
  pr() { return this; }
  m() { return this; }
  mx() { return this; }
  my() { return this; }
  mt() { return this; }
  mb() { return this; }
  ml() { return this; }
  mr() { return this; }
  gap() { return this; }
  bg() { return this; }
  text_color() { return this; }
  text_size() { return this; }
  font_semibold() { return this; }
  font_medium() { return this; }
  font_bold() { return this; }
  font_family() { return this; }
  line_height() { return this; }
  truncate() { return this; }
  whitespace_nowrap() { return this; }
  rounded() { return this; }
  border() { return this; }
  border_1() { return this; }
  border_color() { return this; }
  opacity() { return this; }
  cursor_pointer() { return this; }
  overflow_hidden() { return this; }
  overflow_x_hidden() { return this; }
  overflow_y_scrollbar() { return this; }
  overflow_y_scroll() { return this; }
  overflow_x_scroll() { return this; }
  relative() { return this; }
  absolute() { return this; }
  top() { return this; }
  right() { return this; }
  bottom() { return this; }
  left() { return this; }
  track_focus() { return this; }
  track_scroll() { return this; }
  key_context() { return this; }
  tooltip() { return this; }
}
Object.setPrototypeOf(MockElement.prototype, PROTO_FALLBACK);

function makeTextState(kind, rt, opts = {}) {
  let value = String(opts?.value ?? opts?.default_value ?? '');
  let range = { start: 0, end: 0 };
  let released = false;
  let focused = false;
  const listeners = new Map();
  rt._trackHandleCreate(kind);

  const state = {
    _kind: kind,
    _emit(event, payload = {}, cx = rt.createContext(kind)) {
      const list = listeners.get(event);
      if (!list) return;
      for (const fn of list) fn(payload, cx);
    },
    value() {
      rt._countFfi(`${kind}.value`);
      return value;
    },
    set_value(next) {
      rt._countFfi(`${kind}.set_value`);
      value = typeof next === 'string' ? next : String(next?.text ?? '');
    },
    content() { return { text: value, tokens: [] }; },
    tokens() { return []; },
    selected_range() {
      rt._countFfi(`${kind}.selected_range`);
      return { ...range };
    },
    set_selected_range(next) {
      range = { start: Number(next?.start ?? 0), end: Number(next?.end ?? 0) };
    },
    replace(text) {
      value = value.slice(0, range.start) + String(text) + value.slice(range.end);
      const pos = range.start + String(text).length;
      range = { start: pos, end: pos };
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
      return true;
    },
    focus() { focused = true; },
    blur() { focused = false; },
    is_focused() { return focused; },
    set_soft_wrap() {},
    set_tab_size() {},
    set_rows() {},
    set_loading() {},
    set_masked() {},
    set_min() {},
    set_max() {},
    set_step() {},
    release() {
      if (released) return false;
      released = true;
      listeners.clear();
      value = '';
      rt._trackHandleRelease(kind);
      return true;
    },
  };
  return state;
}

function makeScrollHandle(kind, rt) {
  let released = false;
  let off = { x: 0, y: 0 };
  let lastScrollItem = -1;
  rt._trackHandleCreate(kind);
  return {
    offset() { return { ...off }; },
    content_size() { return { width: 800, height: 2400 }; },
    viewport_size() { return { width: 800, height: 600 }; },
    set_offset(pt) { if (pt) off = { x: pt.x ?? 0, y: pt.y ?? 0 }; },
    scroll_to_item(idx) { lastScrollItem = Number(idx); },
    last_scroll_item() { return lastScrollItem; },
    scroll_to_top() { off = { x: 0, y: 0 }; },
    scroll_to_bottom() {},
    release() {
      if (released) return false;
      released = true;
      rt._trackHandleRelease(kind);
      return true;
    },
  };
}

function makeFocusHandle(rt) {
  let released = false;
  let focused = false;
  rt._trackHandleCreate('FocusHandle');
  return {
    focus() { focused = true; },
    is_focused() { return focused; },
    release() {
      if (released) return false;
      released = true;
      rt._trackHandleRelease('FocusHandle');
      return true;
    },
  };
}

export class HerdrBenchRuntime {
  constructor(opts = {}) {
    this.appHomeDir = opts.appHomeDir || '/tmp/herdr-bench-home';
    this.homeDir = opts.homeDir || '/tmp/herdr-bench-user';
    this.nowMs = 1_760_000_000_000;
    this._timerId = 0;
    this._timers = new Map();
    this._pendingTasks = [];
    this._watches = new Set();
    this._currentRenderTag = null;
    this._currentCx = null;
    this.handlers = new Map();
    this.sharedStore = new Map();
    this.localStorageMap = new Map();
    this.clipboard = '';
    this.isChecking = false;
    this.state = {
      window: {
        platform: 'macos',
        titlebar: 'none',
        buttons: false,
        maximized: false,
        fullscreen: false,
        active: true,
        visible: true,
      },
      props: {},
      spaces: [],
      machines: [],
      agents: [],
      terminals: [],
      panes: [],
      focused: null,
      layout: { id: 'root', type: 'row', children: [] },
      layoutOptions: { pane_gaps: '8', sidebar_button: 'rail', space_marks: 'dot', helpers: 'shown' },
      theme: {
        background: '#1a1d24', surface: '#1f232c', canvas: '#161920', chrome: '#181b22',
        popover: '#222732', raised: '#282e3b', hover: '#2c3342', selected: '#323a4c',
        border: '#2f3645', input: '#3a4254', foreground: '#edf0f7', muted: '#9aa4b8',
        dim: '#6e778b', accent: '#4c8dff', accent_foreground: '#ffffff',
        solid: '#edf0f7', solid_foreground: '#1a1d24', selection: '#2c4673',
        working: '#4c8dff', blocked: '#f59e0b', done: '#22c55e', idle: '#6e778b',
        unknown: '#6e778b',
        ansi0: '#1a1d24', ansi1: '#f87171', ansi2: '#4ade80', ansi3: '#facc15',
        ansi4: '#60a5fa', ansi5: '#c084fc', ansi6: '#22d3ee', ansi7: '#e2e8f0',
        ansi8: '#64748b', ansi9: '#fca5a5', ansi10: '#86efac', ansi11: '#fde047',
        ansi12: '#93c5fd', ansi13: '#d8b4fe', ansi14: '#67e8f9', ansi15: '#ffffff',
      },
      settings: {
        zoom: 1.0,
        dark: true,
        font_family: 'JetBrains Mono',
        font_size: 12,
        ui_font_size: 13,
      },
      keys: [],
      updates: {
        app: { version: '0.1.23', available: null, ready: null, updates: true, downloading: false, error: null },
        notes: Array.from({ length: 40 }, (_, i) => ({
          version: `0.1.${i}`,
          date: '2026-12-01',
          spotlight: false,
          items: Array.from({ length: 5 }, (_, j) => ({
            headline: `Release note headline ${i}.${j} describing feature enhancements and polish`,
            detail: 'Detailed release note body text matching real ~/.config/herdr-app/update-notes-cache.md (~38 KiB payload). '.repeat(2),
            fixed: j % 2 === 0,
            media: [],
          })),
        })),
        core: { version: '0.1.23', managed: null, ready: null, updating: false, error: null },
        mode: 'notify',
        off_because: null,
        checked: 1_760_000_000,
        check_failed: false,
        checks: true,
        checking: false,
      },
    };
    this.execHandler = async () => ({ code: 0, stdout: '', stderr: '' });
    this.hcHandler = async () => ({ code: 0, stdout: '[]', stderr: '' });
    this.readFileHandler = null;
    this.writeFileHandler = null;
    this.resetMetrics();
  }

  resetMetrics() {
    this.metrics = {
      ffi: Object.create(null),
      elementsCreated: 0,
      dragPathsCalls: 0,
      notifyCount: 0,
      notifyByOwner: Object.create(null),
      setSharedCount: 0,
      setSharedByKey: Object.create(null),
      bindKeysCalls: 0,
      bindKeysEntriesTotal: 0,
      timerEveryCreated: 0,
      timerAfterCreated: 0,
      timerCancelled: 0,
      timerFires: 0,
      sleepCalls: 0,
      execCalls: 0,
      execRemoteCalls: 0,
      execLocalCalls: 0,
      execByCmd: Object.create(null),
      hcCalls: 0,
      readTextFileCalls: 0,
      readTextFileBytes: 0,
      readTextFileInFlight: 0,
      readTextFileMaxConcurrency: 0,
      writeTextFileCalls: 0,
      writeTextFileBytes: 0,
      clipboardReads: 0,
      localStorageReads: 0,
      localStorageWrites: 0,
      runCalls: 0,
      runByCmd: Object.create(null),
      overlayOpens: 0,
      overlayCloses: 0,
      toastNotifies: 0,
      setThemeCalls: 0,
      watchCreated: 0,
      watchCancelled: 0,
      handles: {
        EditorState: { created: 0, released: 0 },
        InputState: { created: 0, released: 0 },
        TextareaState: { created: 0, released: 0 },
        ScrollHandle: { created: 0, released: 0 },
        VirtualListScrollHandle: { created: 0, released: 0 },
        FocusHandle: { created: 0, released: 0 },
      },
    };
  }

  clearTimersAndWatches() {
    this._timers.clear();
    for (const w of Array.from(this._watches)) w.cancel();
    this._watches.clear();
    this.handlers.clear();
  }

  activeTimerCount() {
    return this._timers.size;
  }

  activeWatchCount() {
    return this._watches.size;
  }

  leakedHandles() {
    const out = {};
    let total = 0;
    for (const [k, v] of Object.entries(this.metrics.handles)) {
      const leaked = v.created - v.released;
      out[k] = { created: v.created, released: v.released, leaked };
      total += leaked;
    }
    return { total, byKind: out };
  }

  totalFfiCalls() {
    let total = 0;
    for (const v of Object.values(this.metrics.ffi)) total += v;
    return total;
  }

  _countFfi(name) {
    this.metrics.ffi[name] = (this.metrics.ffi[name] || 0) + 1;
  }

  _trackHandleCreate(kind) {
    if (!this.metrics.handles[kind]) this.metrics.handles[kind] = { created: 0, released: 0 };
    this.metrics.handles[kind].created++;
  }

  _trackHandleRelease(kind) {
    if (!this.metrics.handles[kind]) this.metrics.handles[kind] = { created: 0, released: 0 };
    this.metrics.handles[kind].released++;
  }

  _recordHandler(eventType, id, fn) {
    if (typeof fn !== 'function') return;
    const key = this._currentRenderTag ? `${this._currentRenderTag}:${eventType}` : eventType;
    if (!this.handlers.has(key)) this.handlers.set(key, []);
    this.handlers.get(key).push({ id, fn });
  }

  clearHandlers(tag = null) {
    if (!tag) {
      this.handlers.clear();
      return;
    }
    const prefix = `${tag}:`;
    for (const k of Array.from(this.handlers.keys())) {
      if (k.startsWith(prefix)) this.handlers.delete(k);
    }
  }

  getHandlers(eventType, tag = null) {
    const key = tag ? `${tag}:${eventType}` : eventType;
    return this.handlers.get(key) || [];
  }

  renderView(view, cx, tag = null) {
    this._currentRenderTag = tag;
    this._currentCx = cx;
    this.clearHandlers(tag);
    try {
      return view.render(cx);
    } finally {
      this._currentRenderTag = null;
      this._currentCx = null;
    }
  }

  createContext(owner = 'view') {
    const rt = this;
    const cx = {
      _owner: owner,
      notify() {
        rt.metrics.notifyCount++;
        rt.metrics.notifyByOwner[owner] = (rt.metrics.notifyByOwner[owner] || 0) + 1;
      },
      bind_keys(bindings) {
        rt.metrics.bindKeysCalls++;
        const n = Array.isArray(bindings) ? bindings.length : 0;
        rt.metrics.bindKeysEntriesTotal += n;
        return n;
      },
      stop_propagation() {},
      propagate() {},
      phase() { return 'bubble'; },
      theme() {
        rt._countFfi('cx.theme');
        return {
          appearance: rt.state.settings.dark ? 'dark' : 'light',
          is_dark: Boolean(rt.state.settings.dark),
          colors: { ...rt.state.theme },
          spacing: { md: 8 },
          radius: { md: 6 },
        };
      },
      open_url() {},
      read_from_clipboard() {
        rt.metrics.clipboardReads++;
        rt._countFfi('cx.read_from_clipboard');
        return rt.clipboard;
      },
      write_to_clipboard(text) {
        rt.clipboard = String(text ?? '');
      },
      focus_handle() {
        return makeFocusHandle(rt);
      },
      new(Cls, props) {
        const inst = new Cls();
        inst.init?.(props ?? {}, cx);
        return {
          _inst: inst,
          set_props(next) { inst.update?.(next, cx); },
          release() { return true; },
        };
      },
      spawn(fn) {
        let done = false;
        let cancelled = false;
        const promise = Promise.resolve().then(async () => {
          if (cancelled) return;
          try {
            return await fn(cx);
          } finally {
            done = true;
          }
        });
        promise.catch(() => {});
        rt._pendingTasks.push(promise);
        return {
          cancel() { cancelled = true; },
          is_done() { return done; },
          then: promise.then.bind(promise),
          catch: promise.catch.bind(promise),
        };
      },
      sleep(ms = 0) {
        rt.metrics.sleepCalls++;
        return new Promise((resolve) => {
          const id = ++rt._timerId;
          rt._timers.set(id, {
            id,
            kind: 'sleep',
            owner,
            interval: 0,
            due: rt.nowMs + Math.max(0, Number(ms) || 0),
            fn: () => resolve(),
          });
        });
      },
      timer: {
        after(ms, fn) {
          rt.metrics.timerAfterCreated++;
          const id = ++rt._timerId;
          const entry = {
            id,
            kind: 'after',
            owner,
            interval: 0,
            due: rt.nowMs + Math.max(0, Number(ms) || 0),
            fn,
            cx,
            cancelled: false,
          };
          rt._timers.set(id, entry);
          return {
            cancel() {
              if (!entry.cancelled) {
                entry.cancelled = true;
                if (rt._timers.delete(id)) rt.metrics.timerCancelled++;
              }
            },
          };
        },
        every(ms, fn) {
          rt.metrics.timerEveryCreated++;
          const id = ++rt._timerId;
          const interval = Math.max(1, Number(ms) || 1);
          const entry = {
            id,
            kind: 'every',
            owner,
            interval,
            due: rt.nowMs + interval,
            fn,
            cx,
            cancelled: false,
          };
          rt._timers.set(id, entry);
          return {
            cancel() {
              if (!entry.cancelled) {
                entry.cancelled = true;
                if (rt._timers.delete(id)) rt.metrics.timerCancelled++;
              }
            },
          };
        },
      },
    };
    return cx;
  }

  async flushMicrotasks(rounds = 8) {
    for (let i = 0; i < rounds; i++) {
      await Promise.resolve();
    }
  }

  virtualDelay(ms = 0) {
    return new Promise((resolve) => {
      const id = ++this._timerId;
      this._timers.set(id, {
        id,
        kind: 'sleep',
        owner: 'network-sim',
        interval: 0,
        due: this.nowMs + Math.max(0, Number(ms) || 0),
        fn: () => resolve(),
      });
    });
  }

  async advanceTime(deltaMs, { maxSteps = 20000 } = {}) {
    await this.flushMicrotasks(6);
    const target = this.nowMs + deltaMs;
    let steps = 0;
    while (steps < maxSteps) {
      let next = null;
      for (const entry of this._timers.values()) {
        if (entry.due <= target && (!next || entry.due < next.due || (entry.due === next.due && entry.id < next.id))) {
          next = entry;
        }
      }
      if (!next) break;
      steps++;
      this.nowMs = next.due;
      if (next.kind === 'every') {
        next.due = this.nowMs + next.interval;
      } else {
        this._timers.delete(next.id);
      }
      this.metrics.timerFires++;
      try {
        if (next.kind === 'sleep') {
          next.fn();
        } else {
          next.fn(next.cx);
        }
      } catch {
        // Ignore mock timer callback errors during teardown tests
      }
      await this.flushMicrotasks(4);
    }
    this.nowMs = target;
    await this.flushMicrotasks(6);
  }

  watchFolder(dir) {
    this._countFfi('watchFolder');
    this.metrics.watchCreated++;
    let resolveFn;
    let settled = false;
    const p = new Promise((resolve) => { resolveFn = resolve; });
    const handle = {
      dir,
      trigger(paths) {
        if (settled) return;
        settled = true;
        this._rt._watches.delete(handle);
        resolveFn(paths);
      },
      cancel() {
        if (settled) return;
        settled = true;
        handle._rt._watches.delete(handle);
        handle._rt.metrics.watchCancelled++;
        resolveFn([]);
      },
      _rt: this,
    };
    this._watches.add(handle);
    p.cancel = () => handle.cancel();
    p._trigger = (paths) => handle.trigger(paths);
    return p;
  }

  triggerAllWatches(paths) {
    for (const w of Array.from(this._watches)) w.trigger(paths);
  }

  async readTextFile(filePath, options = {}) {
    this._countFfi('readTextFile');
    this.metrics.readTextFileCalls++;
    this.metrics.readTextFileInFlight++;
    if (this.metrics.readTextFileInFlight > this.metrics.readTextFileMaxConcurrency) {
      this.metrics.readTextFileMaxConcurrency = this.metrics.readTextFileInFlight;
    }
    try {
      if (this.readFileHandler) {
        const res = await this.readFileHandler(filePath, options);
        if (typeof res === 'string') this.metrics.readTextFileBytes += Buffer.byteLength(res);
        return res;
      }
      try {
        const text = await readFile(filePath, 'utf8');
        this.metrics.readTextFileBytes += Buffer.byteLength(text);
        return text;
      } catch (err) {
        if (err && err.code === 'ENOENT') return null;
        throw err;
      }
    } finally {
      this.metrics.readTextFileInFlight--;
    }
  }

  async writeTextFile(filePath, text, expected) {
    this._countFfi('writeTextFile');
    this.metrics.writeTextFileCalls++;
    this.metrics.writeTextFileBytes += Buffer.byteLength(String(text ?? ''));
    if (this.writeFileHandler) {
      return await this.writeFileHandler(filePath, text, expected);
    }
    let current = null;
    try {
      current = await readFile(filePath, 'utf8');
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
    if (expected !== current) {
      throw new Error(`CAS mismatch for ${filePath}`);
    }
    await mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, filePath);
    return null;
  }

  installGlobalLocalStorage() {
    const rt = this;
    globalThis.localStorage = {
      getItem(k) {
        rt.metrics.localStorageReads++;
        return rt.localStorageMap.has(String(k)) ? rt.localStorageMap.get(String(k)) : null;
      },
      setItem(k, v) {
        rt.metrics.localStorageWrites++;
        rt.localStorageMap.set(String(k), String(v));
      },
      removeItem(k) {
        rt.metrics.localStorageWrites++;
        rt.localStorageMap.delete(String(k));
      },
      clear() {
        rt.localStorageMap.clear();
      },
    };
  }
}

let hooksRegistered = false;
const REAL_DATE_NOW = Date.now.bind(Date);
let dateNowPatched = false;

export function setActiveRuntime(rt) {
  globalThis[GLOBAL_KEY] = rt;
  rt.installGlobalLocalStorage();
  if (!dateNowPatched) {
    dateNowPatched = true;
    Date.now = () => {
      const active = globalThis[GLOBAL_KEY];
      return active ? active.nowMs : REAL_DATE_NOW();
    };
  }
}

export function getActiveRuntime() {
  return globalThis[GLOBAL_KEY];
}

export function installModuleHooks() {
  if (hooksRegistered) return;
  hooksRegistered = true;

  const gpuiKitSource = `
    const K = Symbol.for('herdr.bench.runtime.v1');
    const rt = () => globalThis[K];
    export class View {}
    export const div = () => rt()._makeElement('div');
    export const svg = () => rt()._makeElement('svg');
    export const image = () => rt()._makeElement('image');
  `;

  const gpuiBaseSource = `
    const K = Symbol.for('herdr.bench.runtime.v1');
    const rt = () => globalThis[K];
    export const v_flex = () => rt()._makeElement('v_flex');
    export const h_flex = () => rt()._makeElement('h_flex');
    export const Scrollbar = {
      vertical: () => rt()._makeElement('Scrollbar.vertical'),
      horizontal: () => rt()._makeElement('Scrollbar.horizontal'),
    };
    export const ScrollHandle = { new: () => rt()._makeScrollHandle('ScrollHandle') };
    export const VirtualListScrollHandle = { new: () => rt()._makeScrollHandle('VirtualListScrollHandle') };
    export const InputState = { new: (opts) => rt()._makeTextState('InputState', opts) };
    export const TextareaState = { new: (opts) => rt()._makeTextState('TextareaState', opts) };
    export const EditorState = { new: (opts) => rt()._makeTextState('EditorState', opts) };
    export const Input = { new: () => rt()._makeElement('Input') };
    export const Textarea = { new: () => rt()._makeElement('Textarea') };
    export const Editor = { new: () => rt()._makeElement('Editor') };
    export const Button = { new: () => rt()._makeElement('Button') };
    export const Checkbox = { new: () => rt()._makeElement('Checkbox') };
    export const Switch = { new: () => rt()._makeElement('Switch') };
    export const TextView = { markdown: () => rt()._makeElement('TextView') };
    export const set_theme = (next) => { rt().metrics.setThemeCalls++; rt()._countFfi('set_theme'); return null; };
    export const v_virtual_list = (id, count, sizes, getKey, renderRange) => {
      const r = rt();
      const el = r._makeElement('v_virtual_list').id(id);
      const visible = Math.min(Number(count) || 0, 28);
      if (visible > 0 && typeof renderRange === 'function') {
        for (let i = 0; i < visible; i++) {
          if (typeof getKey === 'function') getKey(i);
        }
        const items = renderRange({ start: 0, end: visible }, r._currentCx || r.createContext('vlist'));
        el.children(items);
      }
      return el;
    };
    export const h_virtual_list = v_virtual_list;
  `;

  const herdrSource = `
    const K = Symbol.for('herdr.bench.runtime.v1');
    const rt = () => globalThis[K];
    const clone = (v) => (v === null || v === undefined ? v : structuredClone(v));
    export const spaces = () => { const r = rt(); r._countFfi('spaces'); return clone(r.state.spaces); };
    export const machines = () => { const r = rt(); r._countFfi('machines'); return clone(r.state.machines); };
    export const agents = () => { const r = rt(); r._countFfi('agents'); return clone(r.state.agents); };
    export const terminals = () => { const r = rt(); r._countFfi('terminals'); return clone(r.state.terminals); };
    export const panes = () => { const r = rt(); r._countFfi('panes'); return clone(r.state.panes); };
    export const focused = () => { const r = rt(); r._countFfi('focused'); return clone(r.state.focused); };
    export const layout = () => { const r = rt(); r._countFfi('layout'); return clone(r.state.layout); };
    export const layoutOptions = () => { const r = rt(); r._countFfi('layoutOptions'); return clone(r.state.layoutOptions); };
    export const layouts = () => { const r = rt(); r._countFfi('layouts'); return ['main', 'main-code-search']; };
    export const theme = () => { const r = rt(); r._countFfi('theme'); return { ...r.state.theme }; };
    export const themes = () => { const r = rt(); r._countFfi('themes'); return []; };
    export const settings = () => { const r = rt(); r._countFfi('settings'); return clone(r.state.settings); };
    export const keys = () => { const r = rt(); r._countFfi('keys'); return clone(r.state.keys); };
    export const updates = () => { const r = rt(); r._countFfi('updates'); return clone(r.state.updates); };
    export const window = () => { const r = rt(); r._countFfi('window'); return r.state.window ? { ...r.state.window } : null; };
    export const props = () => { const r = rt(); r._countFfi('props'); return r.state.props; };
    export const home = () => { const r = rt(); r._countFfi('home'); return r.homeDir; };
    export const appHome = () => { const r = rt(); r._countFfi('appHome'); return r.appHomeDir; };
    export const checking = () => { const r = rt(); r._countFfi('checking'); return r.isChecking; };
    export const placement = () => { const r = rt(); r._countFfi('placement'); return { edge: 'right', align: 'end', vertical: true, hovered: false, dragging: false }; };
    export const setAgentOrder = (addrs) => { const r = rt(); r._countFfi('setAgentOrder'); r.state.agentOrder = Array.isArray(addrs) ? [...addrs] : []; return null; };
    export const setWindowTitle = () => { const r = rt(); r._countFfi('setWindowTitle'); return null; };
    export const setBadge = () => { const r = rt(); r._countFfi('setBadge'); return null; };
    export const playSound = () => null;
    export const shared = (key) => {
      const r = rt();
      r._countFfi('shared');
      return r.sharedStore.has(key) ? clone(r.sharedStore.get(key)) : null;
    };
    export const setShared = (key, value) => {
      const r = rt();
      r._countFfi('setShared');
      r.metrics.setSharedCount++;
      r.metrics.setSharedByKey[key] = (r.metrics.setSharedByKey[key] || 0) + 1;
      if (value === null || value === undefined) r.sharedStore.delete(key);
      else r.sharedStore.set(key, clone(value));
      return null;
    };
    export const run = (name, args) => {
      const r = rt();
      r._countFfi('run');
      r.metrics.runCalls++;
      r.metrics.runByCmd[name] = (r.metrics.runByCmd[name] || 0) + 1;
      return null;
    };
    export const notify = (n) => {
      const r = rt();
      r._countFfi('notify');
      r.metrics.toastNotifies++;
      return 'toast-' + r.metrics.toastNotifies;
    };
    export const openOverlay = (spec) => {
      const r = rt();
      r._countFfi('openOverlay');
      r.metrics.overlayOpens++;
      return 'ov-' + r.metrics.overlayOpens;
    };
    export const closeOverlay = (id) => {
      const r = rt();
      r._countFfi('closeOverlay');
      r.metrics.overlayCloses++;
      return null;
    };
    export const exec = async (cmd, args = [], opts = {}) => {
      const r = rt();
      r._countFfi('exec');
      r.metrics.execCalls++;
      if (opts && opts.on) r.metrics.execRemoteCalls++;
      else r.metrics.execLocalCalls++;
      r.metrics.execByCmd[cmd] = (r.metrics.execByCmd[cmd] || 0) + 1;
      return await r.execHandler(cmd, args, opts);
    };
    export const hc = async (args = []) => {
      const r = rt();
      r._countFfi('hc');
      r.metrics.hcCalls++;
      return await r.hcHandler(args);
    };
    export const readTextFile = (p, opts) => rt().readTextFile(p, opts);
    export const writeTextFile = (p, text, expected) => rt().writeTextFile(p, text, expected);
    export const watchFolder = (dir) => rt().watchFolder(dir);
    export const nextCommand = () => new Promise(() => {});
    export const pickFolder = async () => null;
    export const pickFiles = async () => null;
    export const knownAgents = async () => [];
    export const commands = () => [];
    export const fonts = () => ['JetBrains Mono'];
    export const terminalRows = () => null;
    export const telemetry = () => null;
  `;

  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'gpui-kit' || specifier === 'gpui-base' || specifier === 'herdr') {
        return { url: `herdr-mock://${specifier}`, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === 'herdr-mock://gpui-kit') {
        return { format: 'module', source: gpuiKitSource, shortCircuit: true };
      }
      if (url === 'herdr-mock://gpui-base') {
        return { format: 'module', source: gpuiBaseSource, shortCircuit: true };
      }
      if (url === 'herdr-mock://herdr') {
        return { format: 'module', source: herdrSource, shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
}

// Attach internal factory methods onto HerdrBenchRuntime
HerdrBenchRuntime.prototype._makeElement = function (tag) { return new MockElement(tag, this); };
HerdrBenchRuntime.prototype._makeScrollHandle = function (kind) { return makeScrollHandle(kind, this); };
HerdrBenchRuntime.prototype._makeTextState = function (kind, opts) { return makeTextState(kind, this, opts); };

export function createWorkspaceFixture(rt, {
  remoteMachines = 4,
  spacesPerMachine = 3,
  tabsPerSpace = 3,
  stickyDoneAgents = 1,
} = {}) {
  const machines = [{ name: null, layout: 'ready' }];
  const machineList = [null];
  for (let m = 1; m <= remoteMachines; m++) {
    const name = `remote-host-0${m}`;
    machines.push({ name, layout: 'ready' });
    machineList.push(name);
  }

  const spaces = [];
  const panes = [];
  const terminals = [];
  const agents = [];
  const seen = {};
  const items = [];
  const recentFiles = [];
  const aliases = {};

  for (let m = 1; m <= remoteMachines; m++) {
    aliases[`remote-host-0${m}`] = `devbox-${m}`;
  }

  let tabCounter = 0;
  let paneCounter = 0;
  let termCounter = 0;
  let agentCounter = 0;

  for (let mi = 0; mi < machineList.length; mi++) {
    const machine = machineList[mi];
    const prefix = machine ? `${machine}/` : '';
    for (let si = 0; si < spacesPerMachine; si++) {
      const spaceId = `${prefix}sp-${mi}-${si}`;
      const folder = machine ? `/home/dev/repo-${mi}-${si}` : `${rt.homeDir}/workspace/repo-${si}`;
      const tabs = [];
      for (let ti = 0; ti < tabsPerSpace; ti++) {
        tabCounter++;
        const tabId = `${prefix}tb-${tabCounter}`;
        const activeTab = mi === 1 && si === 0 && ti === 0; // active SSH space by default!
        paneCounter++;
        termCounter++;
        const paneId = `${prefix}p-${paneCounter}`;
        const termAddr = `${prefix}t${termCounter}`;
        const isAgent = ti < 2; // 2 agent tabs + 1 shell tab per space
        let status = null;
        if (isAgent) {
          agentCounter++;
          if (agentCounter <= stickyDoneAgents) status = 'done';
          else if (agentCounter % 4 === 0) status = 'working';
          else status = 'idle';
        }
        const program = isAgent
          ? { key: 'codex', name: 'Codex', icon: 'icons/codex.svg', tint: true, tile: null, color: null, shell: false, agent: true }
          : { key: 'zsh', name: 'zsh', icon: 'icons/shell.svg', tint: true, tile: null, color: null, shell: true, agent: false };
        tabs.push({
          id: tabId,
          index: ti + 1,
          name: ti === 0 ? `feat-${si}` : String(ti + 1),
          named: ti === 0,
          active: ti === 0,
          status,
          panes: 1,
          zoomed: false,
          settled: false,
          settled_at: null,
          changed_at: rt.nowMs - (ti + 1) * 60_000,
          working_since: status === 'working' ? rt.nowMs - 45_000 : null,
        });
        panes.push({
          pane: paneId,
          terminal: termAddr,
          tab: tabId,
          title: isAgent ? `Codex: review PR #${agentCounter}` : `zsh — repo-${si}`,
          name: null,
          cwd: folder,
          branch: 'main',
          status,
          app: isAgent ? 'codex' : null,
          program,
          focused: activeTab,
          zoomed: false,
          movable: true,
          scroll: null,
          program_background: null,
        });
        terminals.push({
          address: termAddr,
          argv: isAgent ? ['codex'] : ['zsh'],
          name: termAddr,
          parent: null,
          cwd: folder,
          state: 'running',
          status: status || 'idle',
          title: isAgent ? `Codex: review PR #${agentCounter}` : `zsh`,
          labels: {
            'herdr.space': `sp-${mi}-${si}`,
            'herdr.tab': `tb-${tabCounter}`,
            ...(isAgent ? { 'herdr.session-title': `Task ${agentCounter} title` } : {}),
          },
          program,
          selection: null,
        });
        if (isAgent) {
          const seq = 100 + agentCounter;
          agents.push({
            address: termAddr,
            pane: paneId,
            space: spaceId,
            space_name: `repo-${mi}-${si}`,
            tab: tabId,
            tab_index: ti + 1,
            tab_name: ti === 0 ? `feat-${si}` : String(ti + 1),
            status,
            since: rt.nowMs - 120_000,
            app: 'codex',
            program,
            title: `Codex: review PR #${agentCounter}`,
            pane_name: null,
            seq,
            pinned: agentCounter === 1,
            focused: activeTab,
          });
          if (status === 'done') {
            seen[termAddr] = seq;
          }
          // Add 1 sub-agent terminal for every 3rd agent
          if (agentCounter % 3 === 0) {
            termCounter++;
            const subAddr = `${prefix}t${termCounter}`;
            terminals.push({
              address: subAddr,
              argv: ['codex'],
              name: subAddr,
              parent: termAddr,
              cwd: folder,
              state: 'running',
              status: 'idle',
              title: `Sub-agent ${termCounter}`,
              labels: {},
              program,
              selection: null,
            });
          }
        }
      }
      spaces.push({
        id: spaceId,
        index: spaces.length + 1,
        name: `repo-${mi}-${si}`,
        named: false,
        folder,
        machine,
        branch: 'main',
        active: mi === 1 && si === 0,
        status: tabs.find((t) => t.status)?.status || null,
        tabs,
      });
    }
  }

  for (let i = 0; i < 100; i++) {
    seen[`remote-host-01/t_old_${i}`] = i + 1;
  }
  for (let i = 0; i < 15; i++) {
    items.push({
      id: `item-${i}`,
      address: `remote-host-01/t_done_${i}`,
      seq: i + 1,
      title: `Codex completed task #${i}`,
      summary: `Finished analysis on repo-1-0 module ${i}`,
      space: spaces[3]?.id || spaces[0].id,
      spaceName: 'repo-1-0',
      tab: spaces[3]?.tabs[0]?.id || spaces[0].tabs[0].id,
      tabName: 'feat-0',
      createdAt: rt.nowMs - (i + 1) * 90_000,
      action: { name: 'agent.focus', args: { terminal: `remote-host-01/t_done_${i}` } },
    });
  }
  for (let i = 0; i < 200; i++) {
    const sp = spaces[i % spaces.length];
    recentFiles.push({
      on: sp.machine,
      space: sp.id,
      root: sp.folder,
      path: `${sp.folder}/src/module_${i % 20}/file_${i}.js`,
      openedAt: rt.nowMs - i * 1000,
    });
  }

  const activeSpace = spaces.find((s) => s.active) || spaces[0];
  const activeTab = activeSpace.tabs[0];
  const activePane = panes.find((p) => p.tab === activeTab.id);

  rt.state.machines = machines;
  rt.state.spaces = spaces;
  rt.state.panes = panes;
  rt.state.terminals = terminals;
  rt.state.agents = agents;
  rt.state.focused = {
    space: activeSpace.id,
    tab: activeTab.id,
    pane: activePane.pane,
    terminal: activePane.terminal,
    shown: null,
    agent: null,
    cwd: activeSpace.folder,
    selection: null,
  };
  rt.state.layout = {
    id: 'root',
    type: 'row',
    children: [
      {
        id: 'sidebar',
        type: 'column',
        size: { px: 268 },
        children: [
          { id: 'brand', type: 'block', content: { mod: 'sidebar-chrome' } },
          { id: 'spaces', type: 'block', content: { mod: 'compact-spaces' } },
          { id: 'agents', type: 'block', content: { mod: 'session-agents' } },
          { id: 'sidebar-footer', type: 'block', content: { mod: 'sidebar-chrome', props: { footer: true } } },
        ],
      },
      {
        id: 'work',
        type: 'column',
        children: [
          { id: 'tabs', type: 'block', content: { mod: 'git-tabs' } },
          {
            id: 'work-body',
            type: 'row',
            children: [
              { id: 'main', type: 'block', content: { tab: 'active' } },
              {
                id: 'panel',
                type: 'column',
                hidden: true,
                children: [
                  {
                    id: 'panel-body',
                    type: 'stack',
                    active: 'files',
                    children: [
                      { id: 'files', type: 'block', content: { mod: 'files', props: { bare: true } } },
                      { id: 'changes', type: 'block', content: { mod: 'changes' } },
                    ],
                  },
                ],
              },
            ],
            floating: [{ id: 'done-inbox', content: { mod: 'done-inbox' }, edge: 'right', align: 'end' }],
          },
          { id: 'status', type: 'block', content: { mod: 'remote-status' } },
        ],
      },
    ],
  };

  rt.sharedStore.set('layout', 'main-code-search');
  rt.sharedStore.set('machine.aliases', aliases);
  rt.sharedStore.set('done-inbox.seen', seen);
  rt.sharedStore.set('done-inbox.items', items);
  rt.sharedStore.set('done-inbox.collapsed', false);
  rt.sharedStore.set('file-search.recent-files.v1', recentFiles);
  rt.sharedStore.set('workspace.panels', ['files', 'changes']);
  const SPACE_PALETTE = ['#4c8dff', '#22c55e', '#f59e0b', '#c084fc', '#22d3ee', '#f87171', '#facc15', '#60a5fa'];
  rt.sharedStore.set('space.colors', Object.fromEntries(spaces.map((s, i) => [s.id, SPACE_PALETTE[i % SPACE_PALETTE.length]])));

  return { spaces, panes, terminals, agents, activeSpace, activeTab, activePane };
}

export function forceGc() {
  if (typeof globalThis.gc === 'function') {
    globalThis.gc();
    globalThis.gc();
  }
}

export function heapUsedMb() {
  return Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(3));
}

export function statsMs(samples) {
  if (!samples.length) return { count: 0, mean_ms: 0, p50_ms: 0, p95_ms: 0, max_ms: 0, total_ms: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const pick = (p) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
  return {
    count: samples.length,
    mean_ms: Number((sum / samples.length).toFixed(3)),
    p50_ms: Number(pick(0.5).toFixed(3)),
    p95_ms: Number(pick(0.95).toFixed(3)),
    max_ms: Number(sorted[sorted.length - 1].toFixed(3)),
    total_ms: Number(sum.toFixed(2)),
  };
}

export function timeSamples(iterations, fn) {
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    fn(i);
    samples.push(performance.now() - t0);
  }
  return statsMs(samples);
}
