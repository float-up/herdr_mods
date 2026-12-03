// Pure state, classification, deduplication, deck-paging, and transient-toast
// coordination helpers for the persistent bottom-right completed-agent deck.

export const DONE_INBOX_ITEMS_KEY = "done-inbox.items";
export const DONE_INBOX_SEEN_KEY = "done-inbox.seen";
export const DONE_INBOX_COLLAPSED_KEY = "done-inbox.collapsed";
export const DONE_INBOX_TRANSIENT_KEY = "done-inbox.transient";
export const MAX_INBOX_ITEMS = 100;
export const MAX_SEEN_KEYS = 200;
export const MAX_TRANSIENT_TOASTS = 3;
export const DEFAULT_TRANSIENT_TIMEOUT_MS = 4000;

const LOGIN_PATTERN = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/;
const BLOCKED_PATTERN = /\b(needs?\s+you|needs?\s+input|blocked|permission|waiting\s+for|error|failed)\b|需要你|需要确认|等待输入|出错|失败/i;
const FINISHED_PATTERN = /\b(finished|completed|done)\b|已完成|工作完成|任务完成|执行完成/i;
const GENERIC_FINISH_TITLES = new Set([
  "an agent finished",
  "agent finished",
  "agent done",
  "finished",
  "done",
  "completed",
  "任务完成",
  "工作完成",
  "已完成",
]);

function cleanText(value) {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, "\n").trim();
}

export function normalizeAgentIcon(icon) {
  if (!icon || typeof icon !== "string") return null;
  return icon === "icons/codex.svg" ? "mods/session-agents/codex.svg" : icon;
}

export function hasFloatingMod(node, modName) {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node.floating)) {
    for (const item of node.floating) {
      if (item?.content?.mod === modName && !item.hidden) return true;
    }
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      if (hasFloatingMod(child, modName)) return true;
    }
  }
  return false;
}

export function isAgentFinishedNotification(rawProps, resolvedProps = rawProps) {
  const raw = rawProps && typeof rawProps === "object" ? rawProps : {};
  const resolved = resolvedProps && typeof resolvedProps === "object" ? resolvedProps : raw;
  const rawTitle = cleanText(raw.title);
  const rawBody = cleanText(raw.body);
  const title = cleanText(resolved.title);
  const body = cleanText(resolved.body);
  const level = typeof raw.level === "string" ? raw.level.toLowerCase() : "";

  if (!rawTitle && !rawBody && !title && !body) return false;
  if (LOGIN_PATTERN.test(rawBody) || LOGIN_PATTERN.test(body)) return false;
  if (rawTitle.startsWith("已复制") || title.startsWith("已复制")) return false;
  if (level === "error" || level === "warning") return false;

  const combined = `${rawTitle}\n${rawBody}\n${title}\n${body}`;
  if (BLOCKED_PATTERN.test(combined)) return false;

  const actionName = resolved.action?.name ?? raw.action?.name ?? "";
  const hasTargetAction = actionName === "agent.focus" || actionName === "pane.focus" || actionName === "tab.select";
  if (!hasTargetAction) return false;

  if (level === "success") return true;
  return FINISHED_PATTERN.test(`${rawTitle}\n${title}\n${rawBody}`);
}

export function normalizeStoredItems(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item === "object" && typeof item.id === "string" && item.id)
    .slice(0, MAX_INBOX_ITEMS);
}

export function normalizeSeenMap(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const entries = Object.entries(raw).filter(([k, v]) => typeof k === "string" && k && (typeof v === "number" || typeof v === "string"));
  if (entries.length <= MAX_SEEN_KEYS) return Object.fromEntries(entries);
  return Object.fromEntries(entries.slice(entries.length - MAX_SEEN_KEYS));
}

function resolveTarget(action, context = {}) {
  const agentsList = Array.isArray(context.agents) ? context.agents : [];
  const terminalsList = Array.isArray(context.terminals) ? context.terminals : [];
  const panesList = Array.isArray(context.panes) ? context.panes : [];
  const spacesList = Array.isArray(context.spaces) ? context.spaces : [];
  const args = action?.args && typeof action.args === "object" ? action.args : {};

  let agent = null;
  let terminal = null;
  let pane = null;
  let space = null;

  if (typeof args.terminal === "string" && args.terminal) {
    agent = agentsList.find((a) => a.address === args.terminal) ?? null;
    terminal = terminalsList.find((t) => t.address === args.terminal) ?? null;
    pane = panesList.find((p) => p.terminal === args.terminal) ?? null;
  } else if (typeof args.pane === "string" && args.pane) {
    pane = panesList.find((p) => (p.pane ?? p.id) === args.pane) ?? null;
    agent = agentsList.find((a) => a.pane === args.pane) ?? null;
    const addr = pane?.terminal ?? agent?.address ?? null;
    if (addr) terminal = terminalsList.find((t) => t.address === addr) ?? null;
  } else if (action?.name === "tab.select" && typeof args.id === "string" && args.id) {
    agent = agentsList.find((a) => a.tab === args.id) ?? null;
    pane = panesList.find((p) => p.tab === args.id && p.terminal) ?? null;
    const addr = agent?.address ?? pane?.terminal ?? null;
    if (addr) terminal = terminalsList.find((t) => t.address === addr) ?? null;
  }

  const spaceId = agent?.space ?? null;
  if (spaceId) {
    space = spacesList.find((s) => s.id === spaceId) ?? null;
  } else if (pane?.tab) {
    space = spacesList.find((s) => (s.tabs ?? []).some((t) => t.id === pane.tab)) ?? null;
  }

  return { agent, terminal, pane, space };
}

function splitFriendlyBody(bodyText) {
  const lines = cleanText(bodyText).split("\n").map((l) => l.trim()).filter(Boolean);
  const first = lines[0] ?? "";
  const extra = lines.slice(1).join(" ").trim();
  const sepIdx = first.indexOf(" · ");
  if (sepIdx > 0) {
    return {
      spaceHint: first.slice(0, sepIdx).trim(),
      sessionHint: first.slice(sepIdx + 3).trim(),
      extra,
    };
  }
  return { spaceHint: "", sessionHint: first, extra };
}

export function buildInboxItemFromNotification(rawProps, resolvedProps, context = {}, now = Date.now()) {
  const raw = rawProps && typeof rawProps === "object" ? rawProps : {};
  const resolved = resolvedProps && typeof resolvedProps === "object" ? resolvedProps : raw;
  const action = resolved.action ?? raw.action ?? null;
  const { agent, terminal, pane, space } = resolveTarget(action, context);
  const resolveLabel = typeof context.sessionLabel === "function" ? context.sessionLabel : null;

  const address = agent?.address ?? pane?.terminal ?? action?.args?.terminal ?? null;
  const paneId = agent?.pane ?? pane?.pane ?? pane?.id ?? action?.args?.pane ?? null;
  const seq = typeof agent?.seq === "number" ? agent.seq : null;

  const { spaceHint, sessionHint, extra } = splitFriendlyBody(resolved.body ?? raw.body ?? "");
  const spaceName = cleanText(space?.name ?? agent?.space_name ?? spaceHint);
  const programName = cleanText(agent?.program?.name ?? pane?.program?.name ?? agent?.app ?? "");
  const resolvedTitleText = cleanText(resolved.title ?? raw.title ?? "");

  let title = "";
  if (agent && resolveLabel) {
    title = cleanText(resolveLabel(agent, terminal, programName || "Agent"));
  }
  if (!title) {
    title = sessionHint || (!GENERIC_FINISH_TITLES.has(resolvedTitleText.toLowerCase()) ? resolvedTitleText : "") || programName || "Agent finished";
  }

  // Strip redundant " | <space>" suffix when spaceName is already shown on the subtitle line.
  const pipeIdx = title.lastIndexOf(" | ");
  if (spaceName && pipeIdx > 0 && title.slice(pipeIdx + 3).trim() === spaceName) {
    title = title.slice(0, pipeIdx).trim();
  }

  let summary = extra;
  if (!summary && resolvedTitleText && !GENERIC_FINISH_TITLES.has(resolvedTitleText.toLowerCase()) && resolvedTitleText !== title) {
    summary = resolvedTitleText;
  }

  const icon = normalizeAgentIcon(resolved.icon ?? raw.icon ?? agent?.program?.icon ?? pane?.program?.icon ?? null);
  const iconTint = Boolean(agent?.program?.tint ?? pane?.program?.tint ?? false);
  const targetKey = address ? `agent:${address}` : paneId ? `pane:${paneId}` : `notif:${spaceName}:${title}`;
  const id = `${targetKey}:${seq ?? now}`;

  return {
    id,
    targetKey,
    address,
    pane: paneId,
    spaceName,
    programName,
    title,
    summary,
    icon,
    iconTint,
    action: action && typeof action.name === "string" ? { name: action.name, args: action.args ?? {} } : null,
    seq,
    completedAt: now,
    count: 1,
  };
}

export function buildInboxItemFromAgent(agent, terminal, context = {}, now = Date.now()) {
  if (!agent || !agent.address) return null;
  const resolveLabel = typeof context.sessionLabel === "function" ? context.sessionLabel : null;
  const spacesList = Array.isArray(context.spaces) ? context.spaces : [];
  const space = spacesList.find((s) => s.id === agent.space) ?? null;
  const spaceName = cleanText(space?.name ?? agent.space_name ?? "");
  const programName = cleanText(agent.program?.name ?? agent.app ?? "");

  let title = resolveLabel
    ? cleanText(resolveLabel(agent, terminal, programName || "Agent"))
    : cleanText(agent.title || programName || "Agent");
  const pipeIdx = title.lastIndexOf(" | ");
  if (spaceName && pipeIdx > 0 && title.slice(pipeIdx + 3).trim() === spaceName) {
    title = title.slice(0, pipeIdx).trim();
  }

  const icon = normalizeAgentIcon(agent.program?.icon ?? null);
  const iconTint = Boolean(agent.program?.tint);
  const seq = typeof agent.seq === "number" ? agent.seq : 0;
  const targetKey = `agent:${agent.address}`;

  return {
    id: `${targetKey}:${seq ?? now}`,
    targetKey,
    address: agent.address,
    pane: agent.pane ?? null,
    spaceName,
    programName,
    title: title || programName || "Agent",
    summary: "",
    icon,
    iconTint,
    action: agent.pane
      ? { name: "pane.focus", args: { pane: agent.pane } }
      : { name: "agent.focus", args: { terminal: agent.address } },
    seq,
    completedAt: now,
    count: 1,
  };
}

export function upsertInboxItem(existingItems, existingSeen, newItem) {
  const items = normalizeStoredItems(existingItems);
  const seen = normalizeSeenMap(existingSeen);
  if (!newItem || !newItem.targetKey) return { items, seen, changed: false };

  // Never re-add the exact same agent completion seq that was already recorded/confirmed.
  if (newItem.address && typeof newItem.seq === "number" && seen[newItem.address] === newItem.seq) {
    return { items, seen, changed: false };
  }

  const nextSeen = { ...seen };
  if (newItem.address && typeof newItem.seq === "number") {
    nextSeen[newItem.address] = newItem.seq;
  }

  const existingIdx = items.findIndex((item) => item.targetKey === newItem.targetKey);
  if (existingIdx >= 0) {
    const prev = items[existingIdx];
    const sameEvent =
      (typeof newItem.seq === "number" && prev.seq === newItem.seq)
      || (Math.abs((newItem.completedAt ?? 0) - (prev.completedAt ?? 0)) < 4000
        && prev.title === newItem.title
        && prev.summary === newItem.summary);

    const updated = {
      ...prev,
      ...newItem,
      id: prev.id,
      summary: newItem.summary || prev.summary,
      icon: newItem.icon || prev.icon,
      count: sameEvent ? (prev.count ?? 1) : (prev.count ?? 1) + 1,
      completedAt: Math.max(prev.completedAt ?? 0, newItem.completedAt ?? 0),
    };
    const rest = items.filter((_, idx) => idx !== existingIdx);
    return {
      items: [updated, ...rest].slice(0, MAX_INBOX_ITEMS),
      seen: normalizeSeenMap(nextSeen),
      changed: true,
    };
  }

  return {
    items: [newItem, ...items].slice(0, MAX_INBOX_ITEMS),
    seen: normalizeSeenMap(nextSeen),
    changed: true,
  };
}

export function syncDoneAgentsIntoInbox(existingItems, existingSeen, context = {}, now = Date.now()) {
  const agentsList = Array.isArray(context.agents) ? context.agents : [];
  const terminalsList = Array.isArray(context.terminals) ? context.terminals : [];
  const rawByAddr = new Map(terminalsList.map((t) => [t.address, t]));

  let items = normalizeStoredItems(existingItems);
  let seen = normalizeSeenMap(existingSeen);
  let changed = false;

  const doneAgents = agentsList
    .filter((a) => a && a.status === "done" && a.address)
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));

  for (const agent of doneAgents) {
    const seq = typeof agent.seq === "number" ? agent.seq : 0;
    if (seen[agent.address] === seq) continue;
    const item = buildInboxItemFromAgent(agent, rawByAddr.get(agent.address) ?? null, context, now);
    if (!item) continue;
    const res = upsertInboxItem(items, seen, item);
    if (res.changed) {
      items = res.items;
      seen = res.seen;
      changed = true;
    }
  }

  return { items, seen, changed };
}

export function dismissInboxItem(existingItems, itemId) {
  const items = normalizeStoredItems(existingItems);
  const next = items.filter((item) => item.id !== itemId);
  return { items: next, changed: next.length !== items.length };
}

export function clearInboxItems() {
  return [];
}

// Compute the ordered slice of pages to render as a physical 3-layer card deck.
export function deckVisibleSlice(items, activeIndex = 0, maxLayers = 3) {
  const list = normalizeStoredItems(items);
  if (list.length === 0) return { activeIndex: 0, layers: [] };
  const clamped = ((Math.trunc(Number(activeIndex) || 0) % list.length) + list.length) % list.length;
  const count = Math.min(maxLayers, list.length);
  const layers = [];
  for (let depth = 0; depth < count; depth++) {
    const idx = (clamped + depth) % list.length;
    layers.push({ item: list[idx], index: idx, depth });
  }
  return { activeIndex: clamped, layers };
}

// Transient toasts routed ABOVE the persistent done-inbox so they never overlap.
export function pruneTransientToasts(raw, now = Date.now()) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t) => t && typeof t === "object" && typeof t.id === "string" && (t.expiresAt ?? 0) > now)
    .slice(0, MAX_TRANSIENT_TOASTS);
}

export function buildTransientToast(rawProps, resolvedProps, now = Date.now()) {
  const raw = rawProps && typeof rawProps === "object" ? rawProps : {};
  const resolved = resolvedProps && typeof resolvedProps === "object" ? resolvedProps : raw;
  const title = cleanText(resolved.title ?? raw.title ?? "");
  const body = cleanText(resolved.body ?? raw.body ?? "");
  const loginMatch = LOGIN_PATTERN.exec(body);
  const login = loginMatch
    ? { machine: loginMatch[1], title: `${loginMatch[1]} needs a login: run`, command: `hc machine login ${loginMatch[1]}` }
    : null;
  const rawTimeout = Number(raw.timeout ?? resolved.timeout);
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0
    ? Math.max(800, Math.min(30000, rawTimeout))
    : DEFAULT_TRANSIENT_TIMEOUT_MS;
  const level = typeof (resolved.level ?? raw.level) === "string" ? (resolved.level ?? raw.level) : "info";
  const isCopy = title.startsWith("已复制");

  return {
    id: `toast-${now}-${Math.random().toString(36).slice(2, 7)}`,
    dedupeGroup: isCopy ? "copy" : null,
    title: login ? login.title : title,
    body: login ? login.command : body,
    loginCommand: login ? login.command : null,
    level,
    icon: normalizeAgentIcon(resolved.icon ?? raw.icon ?? null),
    action: (resolved.action ?? raw.action)?.name
      ? { name: (resolved.action ?? raw.action).name, args: (resolved.action ?? raw.action).args ?? {} }
      : null,
    createdAt: now,
    expiresAt: now + timeoutMs,
  };
}

export function pushTransientToast(existing, toast, now = Date.now()) {
  const active = pruneTransientToasts(existing, now);
  if (!toast || !toast.id) return active;
  const filtered = toast.dedupeGroup
    ? active.filter((t) => t.dedupeGroup !== toast.dedupeGroup)
    : active;
  return [toast, ...filtered].slice(0, MAX_TRANSIENT_TOASTS);
}

export function nextTransientExpiryMs(toasts, now = Date.now()) {
  const active = pruneTransientToasts(toasts, now);
  if (active.length === 0) return null;
  const earliest = active.reduce((min, t) => Math.min(min, t.expiresAt), Infinity);
  return Math.max(50, earliest - now + 20);
}

export function formatCompletedAge(completedAt, now = Date.now()) {
  const ts = Number(completedAt) || 0;
  if (!ts) return "";
  const diffMs = Math.max(0, now - ts);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
