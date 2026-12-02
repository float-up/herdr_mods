// Instant Cmd+W router for terminals:
// 1. If a floating scratch terminal (`herdr.scratch=1`) is open/focused, destroy and close it.
// 2. If the current tab runs an agent, require a second Cmd+W within 3s to confirm closing.
// 3. Otherwise forward immediately to `tab.close`.
import { View, div } from 'gpui-kit';
import { focused, spaces, panes, agents, terminals, run, closeOverlay, notify, checking, props as modProps } from 'herdr';
import { AGENT_CLOSE_CONFIRM_MS, isAgentTab, decideAgentTabClose } from './model.js';

const SCRATCH_LABEL_KEY = 'herdr.scratch';
const SCRATCH_LABEL_VALUE = '1';
const STATE = globalThis[Symbol.for('herdr.scratchTerminal.v2')] ??= {
  registry: new Map(),
  lastClosedAt: 0,
};
const REGISTRY = STATE.registry;
const AGENT_GUARD = globalThis[Symbol.for('herdr.agentCloseGuard.v1')] ??= {
  tabId: null,
  expiresAt: 0,
};

export default class ScratchClose extends View {
  init(initialProps) {
    if (checking()) return;
    const p = modProps() ?? initialProps ?? {};
    const selfOverlay = p.overlay ?? null;

    // If opening this popup just tore down the modal scratch-terminal dialog,
    // `ScratchTerminal.close()` has already killed the terminal and stamped `lastClosedAt`.
    const justClosedScratch = STATE.lastClosedAt > 0 && Date.now() - STATE.lastClosedAt < 500;
    if (justClosedScratch) {
      STATE.lastClosedAt = 0;
      if (selfOverlay) closeOverlay(selfOverlay);
      return;
    }

    // Fast path: when no scratch terminal is tracked in REGISTRY, only check focused label.
    const f = focused();
    const focusedAddr = f?.terminal ?? null;
    let targetAddr = null;
    if (focusedAddr && REGISTRY.has(focusedAddr)) {
      targetAddr = focusedAddr;
    } else if (focusedAddr || REGISTRY.size > 0) {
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
      if (winOverlay) closeOverlay(winOverlay);
      run('terminal.kill', { terminal: targetAddr });
      return;
    }

    // Double-press Cmd+W confirmation for tabs running an agent.
    const activeTabId = f?.tab ?? spaces().find(s => s.active)?.tabs?.find(t => t.active)?.id ?? null;
    const agentTab = isAgentTab(activeTabId, agents(), panes());
    const decision = decideAgentTabClose(activeTabId, agentTab, AGENT_GUARD, Date.now(), AGENT_CLOSE_CONFIRM_MS);
    AGENT_GUARD.tabId = decision.nextGuard.tabId;
    AGENT_GUARD.expiresAt = decision.nextGuard.expiresAt;

    if (decision.action === 'confirm') {
      notify({
        title: '再次按 ⌘W 确认关闭 Agent 标签页',
        body: '当前标签页正在运行 Agent，3 秒内再次按 ⌘W 将关闭并结束该会话',
        level: 'warning',
        timeout: AGENT_CLOSE_CONFIRM_MS,
      });
      return;
    }

    run('tab.close');
  }

  render() {
    return div().w(1).h(1);
  }
}
