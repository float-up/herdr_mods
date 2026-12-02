// Pure decision logic for terminal Cmd+W:
// 1. Destroy active floating scratch terminal if focused/open.
// 2. Require a second Cmd+W within 3s before closing a tab running an agent.
// 3. Close regular shell/non-agent tabs immediately.

export const AGENT_CLOSE_CONFIRM_MS = 3000;

export function isAgentTab(tabId, allAgents, allPanes) {
  if (!tabId) return false;
  if ((allAgents ?? []).some(a => a?.tab === tabId)) return true;
  return (allPanes ?? []).some(p =>
    p?.tab === tabId && Boolean(p.program?.agent || p.app || p.status),
  );
}

export function decideAgentTabClose(tabId, isAgent, guardState, now = Date.now(), confirmWindowMs = AGENT_CLOSE_CONFIRM_MS) {
  if (!isAgent || !tabId) {
    return { action: 'close', nextGuard: { tabId: null, expiresAt: 0 } };
  }
  if (guardState?.tabId === tabId && now <= (guardState.expiresAt ?? 0)) {
    return { action: 'close', nextGuard: { tabId: null, expiresAt: 0 } };
  }
  return {
    action: 'confirm',
    nextGuard: { tabId, expiresAt: now + confirmWindowMs },
  };
}
