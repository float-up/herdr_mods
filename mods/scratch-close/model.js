// Pure decision logic for terminal Cmd+W:
// 1. Destroy active floating scratch terminal if focused/open.
// 2. Require explicit dialog confirmation before closing a tab running an agent.
// 3. Close regular shell/non-agent tabs immediately.

const LIVE_AGENT_STATUSES = new Set(['working', 'blocked', 'done', 'idle']);

function currentAgent(entry, listedAgent = false) {
  // app is the last OSC report's name: Herdr retains it after quit. The
  // current program explicitly being a shell takes precedence over that history.
  if (entry?.program?.shell) return false;
  return Boolean(entry?.program?.agent || LIVE_AGENT_STATUSES.has(entry?.status) || listedAgent);
}

export function isAgentTab(tabId, allAgents, allPanes) {
  if (!tabId) return false;
  const panes = (allPanes ?? []).filter(p => p?.tab === tabId);
  if (panes.some(p => currentAgent(p))) return true;
  return (allAgents ?? []).some(a => {
    if (a?.tab !== tabId) return false;
    const pane = panes.find(p => (a.address && p.terminal === a.address)
      || (a.pane && (p.pane ?? p.id) === a.pane));
    // A shell snapshot also invalidates a stale agents() entry for this pane.
    return !pane?.program?.shell && currentAgent(a, true);
  });
}
