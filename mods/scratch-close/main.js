// Instant Cmd+W router for terminals:
// 1. If a floating scratch terminal (`herdr.scratch=1`) is open/focused, hide its window (keep shell alive; `✕` destroys).
// 2. If the current tab runs an agent, ask in a dismissible confirmation dialog.
// 3. Otherwise forward immediately to `tab.close`.
import { View, div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { focused, spaces, panes, agents, terminals, keys, run, openOverlay, closeOverlay, theme, checking, props as modProps } from 'herdr';
import { isAgentTab } from './model.js';

const SCRATCH_LABEL_KEY = 'herdr.scratch';
const SCRATCH_LABEL_VALUE = '1';
const STATE = globalThis[Symbol.for('herdr.scratchTerminal.v2')] ??= {
  registry: new Map(),
  session: null,
  lastClosedAt: 0,
};
if (!('session' in STATE)) STATE.session = null;
const REGISTRY = STATE.registry;
const UPDATER_RUNNER_STATE = globalThis[Symbol.for('herdr.modsUpdater.runner.v1')] ??= {
  active: null,
  lastClosedAt: 0,
  lastClosedTerminal: null,
  lastClosedStatus: null,
};
let scratchCloseBoundKeysSig = null;

function ensureScratchCloseKeysBound(cx, bindings) {
  let sig = 'default';
  try {
    if (typeof keys === 'function') {
      const list = keys();
      sig = Array.isArray(list)
        ? list.map(k => `${k.section}|${k.keys}|${k.action}`).join('\n')
        : 'default';
    }
  } catch { /* test sandbox without keys() */ }
  if (scratchCloseBoundKeysSig === sig) return;
  cx.bind_keys(bindings);
  scratchCloseBoundKeysSig = sig;
}

export default class ScratchClose extends View {
  init(initialProps, cx) {
    const p = modProps() ?? initialProps ?? {};
    this.props = p;
    this.confirming = p.mode === 'confirm';
    this.settled = false;
    if (this.confirming) {
      this.handle = cx.focus_handle();
      ensureScratchCloseKeysBound(cx, [
        { keystroke: 'enter', action: 'scratch-close.confirm', context: 'AgentTabCloseConfirm' },
        { keystroke: 'escape', action: 'scratch-close.cancel', context: 'AgentTabCloseConfirm' },
        { keystroke: 'cmd-w', action: 'scratch-close.cancel', context: 'AgentTabCloseConfirm' },
      ]);
      this.handle.focus();
      return;
    }
    if (checking()) return;
    const selfOverlay = p.overlay ?? null;

    // If opening this popup just tore down the modal scratch-terminal dialog,
    // `ScratchTerminal.close()` has already hidden the window (keeping the shell alive)
    // and stamped `lastClosedAt`. Do not forward `tab.close` to the tab underneath.
    const justClosedScratch = STATE.lastClosedAt > 0 && Date.now() - STATE.lastClosedAt < 500;
    if (justClosedScratch) {
      STATE.lastClosedAt = 0;
      if (selfOverlay) closeOverlay(selfOverlay);
      return;
    }

    // Same guard for the embedded mods-updater terminal dialog: never close the user's
    // underlying tab on Cmd+W; if the update run already finished, clean up the waiting shell.
    const justClosedUpdater = UPDATER_RUNNER_STATE.lastClosedAt > 0 && Date.now() - UPDATER_RUNNER_STATE.lastClosedAt < 500;
    if (justClosedUpdater) {
      const finishedTerm = UPDATER_RUNNER_STATE.lastClosedTerminal;
      const finishedStatus = UPDATER_RUNNER_STATE.lastClosedStatus;
      UPDATER_RUNNER_STATE.lastClosedAt = 0;
      UPDATER_RUNNER_STATE.lastClosedTerminal = null;
      UPDATER_RUNNER_STATE.lastClosedStatus = null;
      if (selfOverlay) closeOverlay(selfOverlay);
      if (finishedTerm && (finishedStatus === 'ok' || finishedStatus === 'error')) {
        run('terminal.kill', { terminal: finishedTerm });
      }
      return;
    }

    // Fast path: floating scratch terminals always have `focused().pane === null`.
    // When no scratch dialog is tracked in REGISTRY and a regular tab pane is focused,
    // skip the expensive multi-SSH `terminals()` FFI copy completely.
    const f = focused();
    const focusedAddr = f?.terminal ?? null;
    let targetAddr = null;
    if (focusedAddr && REGISTRY.has(focusedAddr)) {
      targetAddr = focusedAddr;
    } else if (REGISTRY.size > 0 || (focusedAddr && (f?.pane === null || f?.pane === undefined))) {
      const allTerms = terminals();
      if (focusedAddr && allTerms.some(t => t?.address === focusedAddr && t.labels?.[SCRATCH_LABEL_KEY] === SCRATCH_LABEL_VALUE)) {
        targetAddr = focusedAddr;
      } else if (REGISTRY.size > 0) {
        for (const addr of REGISTRY.keys()) {
          if (allTerms.some(t => t?.address === addr && t.state === 'live')) {
            targetAddr = addr;
            break;
          }
        }
      }
    }

    if (selfOverlay) closeOverlay(selfOverlay);
    if (targetAddr) {
      const winOverlay = REGISTRY.get(targetAddr) ?? null;
      REGISTRY.delete(targetAddr);
      if (!STATE.session || STATE.session.address !== targetAddr) {
        STATE.session = {
          address: targetAddr,
          machine: targetAddr.includes('/') ? targetAddr.split('/')[0] : null,
          cwd: '',
        };
      }
      if (winOverlay) closeOverlay(winOverlay);
      return;
    }

    // Freeze the original tab: later focus changes must never close another tab.
    // Avoid calling `spaces()` unless `f.tab` is missing or the tab actually has agents.
    let allSpaces = null;
    let activeTabId = f?.tab ?? null;
    if (!activeTabId) {
      allSpaces = spaces();
      activeTabId = allSpaces.find(s => s.active)?.tabs?.find(t => t.active)?.id ?? null;
    }
    if (!activeTabId) return;
    const agentTab = isAgentTab(activeTabId, agents(), panes());
    if (agentTab) {
      allSpaces ??= spaces();
      const tab = allSpaces.flatMap(s => s.tabs ?? []).find(t => t.id === activeTabId);
      openOverlay({
        mod: 'scratch-close', kind: 'dialog', modal: false, width: 440, height: 190,
        props: { mode: 'confirm', tabId: activeTabId, tabName: tab?.name ?? '' },
      });
      return;
    }

    run('tab.close', { id: activeTabId });
  }

  confirm() {
    if (this.settled || !this.confirming) return;
    this.settled = true;
    const id = this.props.tabId;
    if (this.props.overlay) closeOverlay(this.props.overlay);
    if (id && spaces().some(s => s.tabs?.some(t => t.id === id))) {
      run('tab.close', { id, confirmed: true });
    }
  }

  cancel() {
    if (this.settled) return;
    this.settled = true;
    if (this.props.overlay) closeOverlay(this.props.overlay);
  }

  close() {
    // Esc, outside click, a layout change or reload never implies confirmation.
    this.settled = true;
    try { this.handle?.release?.(); } catch { /* ignore */ }
    this.handle = null;
  }

  render() {
    if (!this.confirming) return div().w(1).h(1);
    const t = theme();
    const button = (id, label, primary, action) => h_flex().id(id).h(32).px(14)
      .items_center().rounded(7).cursor_pointer().border_1()
      .border_color(primary ? t.solid : t.border)
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .hover(s => s.opacity(0.88)).on_click(action).child(label);
    return v_flex().id('agent-tab-close-confirm').size_full().min_h(0).p(18).gap(12)
      .bg(t.popover).text_color(t.foreground).text_size(13)
      .key_context('AgentTabCloseConfirm').track_focus(this.handle)
      .on_action('scratch-close.confirm', (_ev, cx) => { this.confirm(); cx.stop_propagation(); })
      .on_action('scratch-close.cancel', (_ev, cx) => { this.cancel(); cx.stop_propagation(); })
      .child(div().text_size(15).font_semibold().child('关闭 Agent 标签页？'))
      .child(div().flex_1().min_h(0).text_color(t.muted)
        .child(`标签页「${this.props.tabName || 'Agent'}」中有 Agent，关闭将结束该标签页的终端与会话。`))
      .child(h_flex().justify_end().gap(8)
        .child(button('agent-close-cancel', '取消 (Esc)', false, () => this.cancel()))
        .child(button('agent-close-confirm', '确认关闭 (Enter)', true, () => this.confirm())));
  }
}
