// Build friendly tab titles for smart-picker: folder basename for shell tabs,
// live session title for agent tabs (Antigravity, Codex, Claude Code, etc.).

const HOME_DIR_RE = /^\/(?:Users|home)\/[^/]+$/;

export function folderDisplayName(cwd) {
  const raw = String(cwd ?? "").trim();
  if (!raw) return "";
  if (raw === "~" || raw === "/") return raw;
  const cleaned = raw.replace(/\/+$/, "");
  if (!cleaned) return "/";
  if (HOME_DIR_RE.test(cleaned)) return "~";
  const parts = cleaned.split("/");
  return parts[parts.length - 1] || cleaned;
}

export function isAutoTabName(ctx) {
  const name = String(ctx?.name ?? "").trim();
  return !name || (!ctx?.named && /^\d+$/.test(name));
}

function pickLeadPane(tabPanes) {
  if (!Array.isArray(tabPanes) || !tabPanes.length) return null;
  return (
    tabPanes.find((p) => p.terminal && p.focused && p.cwd)
    || tabPanes.find((p) => p.terminal && p.cwd)
    || tabPanes.find((p) => p.terminal && p.focused)
    || tabPanes.find((p) => p.terminal)
    || tabPanes[0]
  );
}

export function describeTab(space, ctx, mine, tabPanes, rawByAddr, team = 0, cache = null, resolveSessionLabel = null) {
  const agentsList = Array.isArray(mine) ? mine : [];
  const panesList = Array.isArray(tabPanes) ? tabPanes : [];
  const lead = pickLeadPane(panesList);
  const leadTerminal = lead?.terminal ? rawByAddr?.get(lead.terminal) : null;
  const cwd = lead?.cwd || leadTerminal?.cwd || space?.folder || "";
  const folder = folderDisplayName(cwd);
  const manualName = !isAutoTabName(ctx) ? String(ctx?.name ?? "").trim() : "";

  if (agentsList.length > 0) {
    const titles = [];
    const seen = new Set();
    for (const agent of agentsList) {
      const term = rawByAddr?.get(agent.address);
      const fallback = agent.program?.name || agent.app || "Agent";
      const label = typeof resolveSessionLabel === "function"
        ? resolveSessionLabel(agent, term, fallback, cache)
        : (term?.labels?.["herdr.session-title"] || term?.title || agent.title || fallback);
      if (label && !seen.has(label)) {
        seen.add(label);
        titles.push(label);
      }
    }
    const agentTitle = titles.join(" · ") || agentsList.map((a) => a.program?.name || "Agent").join(" · ");
    const displayName = manualName && manualName !== agentTitle
      ? `${manualName} · ${agentTitle}`
      : agentTitle;
    const who = agentsList.map((a) => a.program?.name ?? "agent").join(" · ");
    const detail = who + (team ? `  +${team}` : "");
    const searchText = [
      space?.name,
      ctx?.name,
      displayName,
      folder,
      cwd,
      ...agentsList.map((a) => a.program?.name ?? ""),
      ...agentsList.map((a) => a.app ?? ""),
    ].filter(Boolean).join(" ").toLowerCase();
    return { displayName, detail, cwd, searchText };
  }

  // Mod tab (e.g. Changes) without terminal panes
  if (lead && !lead.terminal && lead.mod) {
    const displayName = String(ctx?.name ?? lead.title ?? lead.mod).trim() || "Tab";
    const searchText = [space?.name, ctx?.name, displayName, lead.mod].filter(Boolean).join(" ").toLowerCase();
    return { displayName, detail: "", cwd: "", searchText };
  }

  const displayName = manualName || folder || String(ctx?.name ?? "").trim() || "Tab";
  const shellName = lead?.program?.name || leadTerminal?.foreground?.name || "";
  const detailParts = [];
  if (manualName && folder && manualName !== folder) detailParts.push(folder);
  if (shellName) detailParts.push(shellName);
  const detail = detailParts.join(" · ");
  const searchText = [
    space?.name,
    ctx?.name,
    displayName,
    folder,
    cwd,
    shellName,
  ].filter(Boolean).join(" ").toLowerCase();
  return { displayName, detail, cwd, searchText };
}
