// Floating temporary terminal (`cmd-shift-\` to open/reopen, `cmd-w` to hide, `✕` to destroy).
// Dual-mode view:
//   1. Launcher (`mode !== 'titlebar'`): frameless placeholder that either re-attaches the
//      floating dialog to an existing live hidden scratch terminal, toggles an open one hidden,
//      or spawns a fresh shell via `hc run` on the current space's machine/cwd.
//   2. Titlebar (`mode === 'titlebar'`): compact draggable header inside the floating window;
//      shows machine/cwd, hides without killing on `cmd-w`/dismiss, and kills only on `✕`.
import { View, div, svg } from 'gpui-kit';
import { h_flex } from 'gpui-base';
import {
  spaces, panes, terminals, focused, hc, run, theme, home,
  openOverlay, closeOverlay, nextCommand, notify, checking, props as modProps,
} from 'herdr';
import {
  resolveScratchOrigin,
  buildHcRunArgs,
  parseRunAddress,
  findLiveScratchTerminal,
  shortenCwd,
} from './model.js';

// Shared across copies in the same JS VM so `scratch-close` (`cmd-w`) can coordinate
// with the floating dialog without accidentally forwarding `tab.close` to the tab underneath.
// `registry` tracks only currently OPEN dialog overlays (`address -> overlayId`);
// `session` tracks the hidden-or-open live scratch terminal (`{ address, machine, cwd }`).
const STATE = globalThis[Symbol.for('herdr.scratchTerminal.v2')] ??= {
  registry: new Map(),
  session: null,
  lastClosedAt: 0,
};
if (!('session' in STATE)) STATE.session = null;
const REGISTRY = STATE.registry;

function alpha(hex, aa) {
  return typeof hex === 'string' && hex.length === 7 ? hex + aa : hex;
}

function isDark(hex) {
  if (typeof hex !== 'string' || hex.length < 7) return true;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 < 140;
}

export default class ScratchTerminal extends View {
  init(initialProps, cx) {
    const p = modProps() ?? initialProps ?? {};
    this.props = p;
    this.mode = p.mode === 'titlebar' ? 'titlebar' : 'launcher';
    this.destroyed = false;
    this.homeDir = home();

    if (checking()) return;

    if (this.mode === 'launcher') {
      const selfOverlay = p.overlay ?? null;
      // Pressing `cmd-shift-\` while the floating dialog is already open tears down the modal
      // dialog first, stamping `lastClosedAt`. Treat that as a clean toggle-hide instead of
      // immediately reopening.
      if (STATE.lastClosedAt > 0 && Date.now() - STATE.lastClosedAt < 200) {
        STATE.lastClosedAt = 0;
        if (selfOverlay) closeOverlay(selfOverlay);
        return;
      }
      if (STATE.launching && Date.now() - STATE.launchingAt < 10_000) {
        if (selfOverlay) closeOverlay(selfOverlay);
        return;
      }
      STATE.launching = true;
      STATE.launchingAt = Date.now();
      const origin = resolveScratchOrigin(spaces(), panes(), focused());
      cx.spawn(async cx => {
        let closedSelf = false;
        const closeSelf = () => {
          if (!closedSelf && selfOverlay) {
            closedSelf = true;
            closeOverlay(selfOverlay);
          }
        };
        try {
          await this.launchOrFocus(origin, closeSelf);
        } catch (err) {
          notify({
            title: '无法打开临时悬浮终端',
            body: String(err?.message ?? err),
            level: 'error',
          });
        } finally {
          STATE.launching = false;
          closeSelf();
        }
      });
      return;
    }

    // Titlebar mode inside the floating `kind: "dialog"` overlay.
    const addr = p.terminal ?? null;
    const winOverlay = p.overlay ?? null;
    if (addr && winOverlay) REGISTRY.set(addr, winOverlay);
    if (addr) {
      STATE.session = {
        address: addr,
        machine: p.machine ?? (addr.includes('/') ? addr.split('/')[0] : null),
        cwd: p.cwd ?? '',
      };
    }
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (/(^|\.)close$/.test(command)) {
          this.hideNow();
          return;
        }
      }
    });
  }

  openScratchDialog({ address, machine, cwd }, closeSelf) {
    // Close the launcher popup BEFORE opening the modal dialog so popup teardown
    // does not steal keyboard focus away from the floating terminal.
    closeSelf();

    // Use `kind: "dialog", modal: true` so Herdr automatically gives keyboard focus
    // to the embedded `{ terminal: address }` block and routes Esc to the shell.
    const overlayId = openOverlay({
      kind: 'dialog',
      modal: true,
      width: 0.54,
      height: 0.48,
      layout: {
        type: 'column',
        children: [
          {
            type: 'block',
            size: { px: 32 },
            content: {
              mod: 'scratch-terminal',
              props: {
                mode: 'titlebar',
                terminal: address,
                machine,
                cwd,
              },
            },
          },
          {
            type: 'block',
            content: { terminal: address },
          },
        ],
      },
    });
    REGISTRY.set(address, overlayId);
    STATE.session = { address, machine, cwd };
  }

  async launchOrFocus(origin, closeSelf) {
    // Fast path: skip full `terminals()` FFI copy when no scratch terminal is tracked.
    if (REGISTRY.size > 0 || STATE.session) {
      const tracked = new Map(REGISTRY);
      if (STATE.session?.address && !tracked.has(STATE.session.address)) {
        tracked.set(STATE.session.address, null);
      }
      const existing = findLiveScratchTerminal(terminals(), tracked);
      if (existing) {
        // Already open on screen: keep it open and dismiss launcher.
        if (REGISTRY.has(existing.address)) {
          closeSelf();
          return;
        }
        // Hidden in background: re-attach dialog to the existing live shell.
        const address = existing.address;
        const machine = STATE.session?.address === address
          ? STATE.session.machine
          : (address.includes('/') ? address.split('/')[0] : null);
        const cwd = existing.cwd || (STATE.session?.address === address ? STATE.session.cwd : '');
        this.openScratchDialog({ address, machine, cwd }, closeSelf);
        return;
      }
      REGISTRY.clear();
      STATE.session = null;
    }

    const { machine, cwd } = origin;
    let res = await hc(buildHcRunArgs({ machine, cwd }));
    if (res.code !== 0 && cwd) {
      // Match Herdr's tab.new behavior: if inherited cwd fails, retry in that machine's home.
      res = await hc(buildHcRunArgs({ machine, cwd: '' }));
    }
    if (res.code !== 0) {
      const detail = (res.stderr || res.stdout || `exit ${res.code}`).trim();
      throw new Error(detail);
    }

    const address = parseRunAddress(res.stdout, machine);
    if (!address) {
      throw new Error(`未获取到终端地址：${res.stdout.trim()}`);
    }

    // The native terminal block subscribes to its address; don't wait for the
    // terminals() snapshot to catch up or copy the entire list in a polling loop.
    this.openScratchDialog({ address, machine, cwd }, closeSelf);
  }

  hideNow() {
    if (this.destroyed) return;
    const addr = this.props?.terminal ?? null;
    const overlayId = this.props?.overlay ?? (addr ? REGISTRY.get(addr) : null);
    if (addr) {
      REGISTRY.delete(addr);
      STATE.session = {
        address: addr,
        machine: this.props?.machine ?? (addr.includes('/') ? addr.split('/')[0] : null),
        cwd: this.props?.cwd ?? '',
      };
    }
    STATE.lastClosedAt = Date.now();
    if (overlayId) closeOverlay(overlayId);
  }

  destroyNow() {
    if (this.destroyed) return;
    this.destroyed = true;
    const addr = this.props?.terminal ?? null;
    const overlayId = this.props?.overlay ?? (addr ? REGISTRY.get(addr) : null);
    if (addr) REGISTRY.delete(addr);
    if (!addr || STATE.session?.address === addr) STATE.session = null;
    STATE.lastClosedAt = 0;
    if (overlayId) closeOverlay(overlayId);
    if (addr) run('terminal.kill', { terminal: addr });
  }

  async close() {
    if (this.mode !== 'titlebar') return;
    const addr = this.props?.terminal ?? null;
    if (addr) REGISTRY.delete(addr);
    if (this.destroyed || !addr) return;
    // Closing the floating dialog (via ⌘W, outside click, etc.) hides the window
    // while keeping the temporary shell alive; only clicking `✕` calls `destroyNow()`.
    STATE.session = {
      address: addr,
      machine: this.props?.machine ?? (addr.includes('/') ? addr.split('/')[0] : null),
      cwd: this.props?.cwd ?? '',
    };
    STATE.lastClosedAt = Date.now();
  }

  render() {
    if (this.mode === 'launcher') return div().w(1).h(1);

    const t = theme();
    const dark = isDark(t.background);
    const blue = (dark ? t.ansi12 : null) ?? t.ansi4;
    const addr = this.props?.terminal ?? null;
    const machine = this.props?.machine ?? (addr?.includes('/') ? addr.split('/')[0] : null);
    const f = focused();
    if (f?.terminal === addr && f.cwd) {
      this.lastCwd = f.cwd;
    } else if (!this.lastCwd && addr && !this.props?.cwd) {
      const live = terminals().find(item => item.address === addr);
      if (live?.cwd) this.lastCwd = live.cwd;
    }
    const cwd = this.lastCwd || this.props?.cwd || '';
    const displayCwd = machine ? cwd : shortenCwd(cwd, this.homeDir);
    const stop = (_e, cx) => cx.stop_propagation();

    // Titlebar background does NOT stop left mouse_down so the user can drag the window by it.
    return h_flex()
      .id('scratch-titlebar')
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.surface)
      .border_b(1)
      .border_color(t.border)
      .text_size(12)
      .child(svg('mods/workspace-chrome/terminal.svg').size(13).flex_none().text_color(blue))
      .child(div().flex_none().font_semibold().text_color(t.foreground).child('临时终端'))
      .child(div().flex_none().px(6).py(1).rounded(4)
        .bg(alpha(t.ansi4, dark ? '28' : '18'))
        .border_1().border_color(alpha(t.ansi4, '55'))
        .text_size(10).font_semibold().text_color(blue)
        .child(machine ? `SSH · ${machine}` : 'LOCAL'))
      .when(Boolean(displayCwd), el => el.child(div().flex_1().min_w(0).truncate()
        .text_size(11).text_color(t.dim).child(displayCwd)))
      .when(!displayCwd, el => el.child(div().flex_1()))
      .child(div()
        .id('scratch-close-btn')
        .w(22)
        .h(22)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(5)
        .text_color(t.muted)
        .cursor_pointer()
        .hover(s => s.bg(alpha(t.blocked, dark ? '28' : '1a')).text_color(t.blocked))
        .tooltip('销毁临时终端')
        .on_mouse_down('left', stop)
        .on_click(() => this.destroyNow())
        .child('✕'));
  }
}
