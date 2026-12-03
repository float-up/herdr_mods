// Pure helpers for routing Herdr toast notifications to the OS when unfocused.

export const HERDR_BUNDLE_ID = "dev.herdr.app";

const LOGIN_PATTERN = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/;

export function shouldUseSystemNotification(win) {
  if (!win || typeof win !== "object") return false;
  return !win.active || !win.visible;
}

export function parseLoginToast(body) {
  const match = LOGIN_PATTERN.exec(typeof body === "string" ? body : "");
  if (!match) return null;
  return {
    machine: match[1],
    title: `${match[1]} needs a login: run`,
    command: `hc machine login ${match[1]}`,
  };
}

function cleanText(value) {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/g, "\n").trim();
}

function findTabAndSpace(spacesList, tabId) {
  if (!tabId || !Array.isArray(spacesList)) return { space: null, tab: null };
  for (const space of spacesList) {
    const tab = (space?.tabs ?? []).find((t) => t.id === tabId);
    if (tab) return { space, tab };
  }
  return { space: null, tab: null };
}

/**
 * Resolve friendly notification title matching smart-picker (Cmd+Opt+P):
 * - Agent terminals (agy, codex, etc.): `<space> · <agent session title>` (or `<agent session title>`)
 * - Shell terminals with auto tab numbers: `<space> · <folder name>` (or `<folder name>`)
 * Falls back untouched for non-terminal or login notifications.
 */
export function enrichNotificationProps(rawProps, context = {}) {
  const p = rawProps && typeof rawProps === "object" ? rawProps : {};
  if (parseLoginToast(p.body)) return p;

  const agentsList = Array.isArray(context.agents) ? context.agents : [];
  const terminalsList = Array.isArray(context.terminals) ? context.terminals : [];
  const panesList = Array.isArray(context.panes) ? context.panes : [];
  const spacesList = Array.isArray(context.spaces) ? context.spaces : [];
  const resolveSessionLabel = typeof context.sessionLabel === "function" ? context.sessionLabel : null;
  const resolveTab = typeof context.describeTab === "function" ? context.describeTab : null;

  const rawByAddr = new Map(terminalsList.map((t) => [t.address, t]));
  const action = p.action && typeof p.action === "object" ? p.action : null;
  const args = action?.args && typeof action.args === "object" ? action.args : {};
  const rawTitle = cleanText(p.title);

  let agent = null;
  let terminal = null;
  let pane = null;
  let space = null;
  let tab = null;

  if (typeof args.terminal === "string" && args.terminal) {
    terminal = rawByAddr.get(args.terminal) ?? null;
    agent = agentsList.find((a) => a.address === args.terminal) ?? null;
    pane = panesList.find((x) => x.terminal === args.terminal) ?? null;
  } else if (typeof args.pane === "string" && args.pane) {
    pane = panesList.find((x) => x.pane === args.pane) ?? null;
    agent = agentsList.find((a) => a.pane === args.pane) ?? null;
    if (pane?.terminal) terminal = rawByAddr.get(pane.terminal) ?? null;
    else if (agent?.address) terminal = rawByAddr.get(agent.address) ?? null;
  } else if (action?.name === "tab.select" && typeof args.id === "string" && args.id) {
    ({ space, tab } = findTabAndSpace(spacesList, args.id));
  }

  // Fallback: match Herdr's default "<space> / <tab>" title against terminal.labels.where
  if (!agent && !terminal && !tab && rawTitle) {
    terminal = terminalsList.find((t) => cleanText(t?.labels?.where) === rawTitle) ?? null;
    if (terminal) {
      agent = agentsList.find((a) => a.address === terminal.address) ?? null;
      pane = panesList.find((x) => x.terminal === terminal.address) ?? null;
    }
  }

  const tabId = tab?.id ?? agent?.tab ?? pane?.tab ?? terminal?.labels?.["herdr.tab"] ?? null;
  if (!tab && tabId) {
    ({ space, tab } = findTabAndSpace(spacesList, tabId));
  }

  let friendlyName = "";
  if (agent) {
    const fallback = agent.program?.name || agent.app || "";
    friendlyName = resolveSessionLabel
      ? resolveSessionLabel(agent, terminal, fallback)
      : (cleanText(terminal?.labels?.["herdr.session-title"]) || cleanText(terminal?.title) || cleanText(agent.title) || fallback);
  } else if (terminal || tab) {
    const tabAgents = tabId ? agentsList.filter((a) => a.tab === tabId) : [];
    const tabPanes = tabId ? panesList.filter((x) => x.tab === tabId) : (pane ? [pane] : []);
    if (resolveTab && tab) {
      const meta = resolveTab(space, tab, tabAgents, tabPanes, rawByAddr, 0, null, resolveSessionLabel);
      friendlyName = cleanText(meta?.displayName);
    } else if (terminal) {
      friendlyName = cleanText(terminal.labels?.["herdr.session-title"]) || cleanText(terminal.title) || "";
    }
  }

  if (!friendlyName) return p;

  const spaceName = cleanText(space?.name ?? agent?.space_name ?? "");
  const nextTitle = spaceName && spaceName !== friendlyName
    ? `${spaceName} · ${friendlyName}`
    : friendlyName;

  if (nextTitle === rawTitle) return p;
  return { ...p, title: nextTitle };
}

export function formatNotification(rawProps) {
  const p = rawProps && typeof rawProps === "object" ? rawProps : {};
  const login = parseLoginToast(p.body);
  const rawTitle = cleanText(login ? login.title : p.title);
  const rawBody = cleanText(login ? login.command : p.body);

  let title = rawTitle || "Herdr";
  let message = rawBody;
  if (!message) {
    message = rawTitle || "Herdr notification";
    title = "Herdr";
  }

  return {
    title,
    message,
    level: typeof p.level === "string" ? p.level : "info",
    action: p.action && typeof p.action.name === "string" && p.action.name ? p.action : null,
  };
}

export function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

export function buildActionShellCommand(action, options = {}) {
  const bundleId = options.bundleId || HERDR_BUNDLE_ID;
  const homeDir = typeof options.homeDir === "string" ? options.homeDir : "";
  const safeBundleId = String(bundleId).replace(/[^A-Za-z0-9._-]/g, "");
  const osaActivate = `/usr/bin/osascript -e ${shellQuote(`tell application id "${safeBundleId}" to activate`)} >/dev/null 2>&1`;
  const fallbackBin = homeDir ? `${homeDir}/.local/bin/herdr-app` : "$HOME/.local/bin/herdr-app";
  const binExpr = homeDir ? shellQuote(fallbackBin) : `"${fallbackBin}"`;
  const resolveBin = `HERDR_BIN="$(command -v herdr-app 2>/dev/null || echo ${binExpr})"`;
  const openWindow = `[ -x "$HERDR_BIN" ] && "$HERDR_BIN" >/dev/null 2>&1`;

  if (!action || typeof action.name !== "string" || !action.name) {
    return `${osaActivate}; ${resolveBin}; ${openWindow}`;
  }

  const parts = ["do", action.name];
  if (action.args && typeof action.args === "object" && Object.keys(action.args).length > 0) {
    parts.push(JSON.stringify(action.args));
  }
  const argStr = parts.map(shellQuote).join(" ");
  const runAction = `[ -x "$HERDR_BIN" ] && "$HERDR_BIN" ${argStr} >/dev/null 2>&1`;
  return `${osaActivate}; ${resolveBin}; ${openWindow}; ${runAction}`;
}

// terminal-notifier treats values starting with '-' as flags unless escaped.
function escapeNotifierValue(value) {
  const text = String(value ?? "");
  return text.startsWith("-") ? `\\${text}` : text;
}

export function buildTerminalNotifierArgs(notification, options = {}) {
  return [
    "-title",
    escapeNotifierValue(notification.title),
    "-message",
    escapeNotifierValue(notification.message),
    "-execute",
    buildActionShellCommand(notification.action, options),
  ];
}

export function buildOsaScriptArgs(notification) {
  return [
    "-e",
    "on run argv",
    "-e",
    "display notification (item 1 of argv) with title (item 2 of argv)",
    "-e",
    "end run",
    "--",
    notification.message,
    notification.title,
  ];
}

export function buildNotifySendArgs(notification) {
  const args = [];
  if (notification.level === "error") {
    args.push("-u", "critical");
  }
  args.push("--", notification.title, notification.message);
  return args;
}

const MAC_NOTIFIER_CANDIDATES = [
  "terminal-notifier",
  "/opt/homebrew/bin/terminal-notifier",
  "/usr/local/bin/terminal-notifier",
];

async function tryExec(runExec, cmd, args) {
  try {
    const res = await runExec(cmd, args, { timeout: 15000 });
    return { ran: true, ok: Boolean(res && res.code === 0) };
  } catch {
    return { ran: false, ok: false };
  }
}

export async function dispatchSystemNotification(rawProps, win, runExec, options = {}) {
  const notification = formatNotification(rawProps);
  const platform = win?.platform ?? "macos";

  if (platform === "macos") {
    const tnArgs = buildTerminalNotifierArgs(notification, options);
    for (const candidate of MAC_NOTIFIER_CANDIDATES) {
      const attempt = await tryExec(runExec, candidate, tnArgs);
      if (attempt.ok) {
        return { backend: "terminal-notifier", command: candidate };
      }
      // Binary ran but failed (e.g. macOS notification permission denied, exit=3):
      // fall back immediately instead of retrying the same binary via other paths.
      if (attempt.ran) break;
    }
    const osaArgs = buildOsaScriptArgs(notification);
    if ((await tryExec(runExec, "osascript", osaArgs)).ok) {
      return { backend: "osascript", command: "osascript" };
    }
    return { backend: "none", command: null };
  }

  if (platform === "linux") {
    const nsArgs = buildNotifySendArgs(notification);
    if ((await tryExec(runExec, "notify-send", nsArgs)).ok) {
      return { backend: "notify-send", command: "notify-send" };
    }
    return { backend: "none", command: null };
  }

  return { backend: "none", command: null };
}

