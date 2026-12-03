// Pure decision logic for terminal Cmd+W:
// 1. Destroy active floating scratch terminal if focused/open.
// 2. Require explicit dialog confirmation before closing a tab running an agent.
// 3. Close regular shell/non-agent tabs immediately.

export function isAgentTab(tabId, allAgents, allPanes) {
  if (!tabId) return false;
  if ((allAgents ?? []).some(a => a?.tab === tabId)) return true;
  return (allPanes ?? []).some(p =>
    p?.tab === tabId && Boolean(p.program?.agent || p.app || p.status),
  );
}
