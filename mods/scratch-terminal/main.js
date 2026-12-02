// Floating temporary terminal (`cmd-shift-\` to open, `cmd-w` to destroy and close).
// Dual-mode view:
//   1. Launcher (`mode !== 'titlebar'`): 1x1 instant overlay that spawns a shell via `hc run`
//      on the current space's machine/cwd, opens a draggable floating `kind: "window"` overlay
//      embedding `{ terminal: address }`, focuses it, and closes itself.
//   2. Titlebar (`mode === 'titlebar'`): compact draggable header inside the floating window;
//      shows machine/cwd, handles `cmd-w` and `✕`, and kills the terminal on `close()`.
import { View, div, svg } from 'gpui-kit';
import { h_flex } from 'gpui-base';
import {
  spaces, panes, terminals, focused, hc, run, theme, home,
  openOverlay, closeOverlay, nextCommand, notify, checking, props as modProps,
} from 'herdr';
import {
  SCRATCH_WINDOW_KEY,
  resolveScratchOrigin,
  buildHcRunArgs,
  parseRunAddress,
  findLiveScratchTerminal,
  shortenCwd,
} from './model.js';

// Shared across copies in the same JS VM so `scratch-close` (`cmd-w`) can coordinate
// with the floating dialog without accidentally forwarding `tab.close` to the tab underneath.
const STATE = globalThis[Symbol.for('herdr.scratchTerminal.v2')] ??= {
  registry: new Map(),
  lastClosedAt: 0,
};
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
          await this.launchOrFocus(origin, closeSelf, cx);
        } catch (err) {
          notify({
            title: '无法打开临时悬浮终端',
            body: String(err?.message ?? err),
            level: 'error',
          });
        } finally {
          closeSelf();
        }
      });
      return;
    }

    // Titlebar mode inside the floating `kind: "dialog"` overlay.
    const addr = p.terminal ?? null;
    const winOverlay = p.overlay ?? null;
    if (addr && winOverlay) REGISTRY.set(addr, winOverlay);
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (/(^|\.)close$/.test(command)) {
          this.destroyNow();
          return;
        }
      }
    });
  }

  async waitForTerminal(address, cx, timeoutMs = 1500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (terminals().some(t => t?.address === address && t.state === 'live')) return true;
      await cx.sleep(8);
    }
    return false;
  }

  async launchOrFocus(origin, closeSelf, cx) {
    // Fast path: skip full `terminals()` FFI copy when no scratch terminal is tracked.
    if (REGISTRY.size > 0) {
      const existing = findLiveScratchTerminal(terminals(), REGISTRY);
      if (existing) {
        closeSelf();
        return;
      }
      REGISTRY.clear();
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

    // Wait until herdr-app has synced the new terminal from herdr-core so the
    // `{ terminal: address }` block attaches immediately and receives dialog focus.
    await this.waitForTerminal(address, cx);

    // Close the 1x1 launcher popup BEFORE opening the modal dialog so popup teardown
    // does not steal keyboard focus away from the new floating terminal.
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
  }

  destroyNow() {
    if (this.destroyed) return;
    this.destroyed = true;
    const addr = this.props?.terminal ?? null;
    const overlayId = this.props?.overlay ?? (addr ? REGISTRY.get(addr) : null);
    if (addr) REGISTRY.delete(addr);
    if (overlayId) closeOverlay(overlayId);
    if (addr) run('terminal.kill', { terminal: addr });
  }

  async close() {
    if (this.mode !== 'titlebar') return;
    const addr = this.props?.terminal ?? null;
    if (addr) REGISTRY.delete(addr);
    if (this.destroyed || !addr) return;
    this.destroyed = true;
    // Record implicit dialog teardown (e.g. triggered by `mod.open:scratch-close` on ⌘W)
    // so `scratch-close` knows the scratch terminal was just closed and must not close a tab.
    STATE.lastClosedAt = Date.now();
    // Ensure closing via ⌘W, layout switch or app quit destroys the temporary shell.
    run('terminal.kill', { terminal: addr });
  }

  render() {
    if (this.mode === 'launcher') return div().w(1).h(1);

    const t = theme();
    const dark = isDark(t.background);
    const blue = (dark ? t.ansi12 : null) ?? t.ansi4;
    const addr = this.props?.terminal ?? null;
    const machine = this.props?.machine ?? (addr?.includes('/') ? addr.split('/')[0] : null);
    const live = addr ? terminals().find(item => item.address === addr) : null;
    const cwd = live?.cwd || this.props?.cwd || '';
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
      .child(div().flex_none().text_size(10).text_color(t.dim).child('⌘W 销毁'))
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
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip('销毁并关闭临时终端 (⌘W)')
        .on_mouse_down('left', stop)
        .on_click(() => this.destroyNow())
        .child('✕'));
  }
}
