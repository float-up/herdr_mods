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

export function notificationSessionName(title, spaceName) {
  let name = cleanText(title);
  const suffix = name.lastIndexOf(' | ');
  if (spaceName && suffix > 0 && name.slice(suffix + 3).trim() === spaceName) {
    name = name.slice(0, suffix).trim();
  }
  const chars = Array.from(name);
  return chars.length > 40 ? chars.slice(0, 39).join('') + '…' : name;
}

function findTabAndSpace(spacesList, tabId) {
  if (!tabId || !Array.isArray(spacesList)) return { space: null, tab: null };
  for (const space of spacesList) {
    const tab = (space?.tabs ?? []).find((t) => t.id === tabId);
    if (tab) return { space, tab };
  }
  return { space: null, tab: null };
}

// Replace only an exact source field/line. Native Herdr notifications carry the
// event in title ("An agent finished") and space/tab location in body.
function replaceSource(value, sources, friendly) {
  if (typeof value !== "string") return value;
  return value.split(/(\r?\n)/).map(line => sources.has(line.trim()) ? friendly : line).join("");
}

export function enrichNotificationProps(rawProps, context = {}) {
  const p = rawProps && typeof rawProps === "object" ? rawProps : {};
  if (parseLoginToast(p.body)) return p;
  if (typeof p.title === "string" && p.title.startsWith("已复制")) return p;

  const agentsList = Array.isArray(context.agents) ? context.agents : [];
  const terminalsList = Array.isArray(context.terminals) ? context.terminals : [];
  const panesList = Array.isArray(context.panes) ? context.panes : [];
  const spacesList = Array.isArray(context.spaces) ? context.spaces : [];
  const resolveSessionLabel = typeof context.sessionLabel === "function" ? context.sessionLabel : null;
  const folderName = typeof context.folderDisplayName === "function" ? context.folderDisplayName : () => "";

  const rawByAddr = new Map(terminalsList.map((t) => [t.address, t]));
  const action = p.action && typeof p.action === "object" ? p.action : null;
  const args = action?.args && typeof action.args === "object" ? action.args : {};
  const sourceLines = new Set([p.title, p.body].flatMap(v => typeof v === "string" ? v.split(/\r?\n/).map(cleanText) : []));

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
    pane = panesList.find((x) => (x.id ?? x.pane) === args.pane) ?? null;
    agent = agentsList.find((a) => a.pane === args.pane) ?? null;
    if (pane?.terminal) terminal = rawByAddr.get(pane.terminal) ?? null;
    else if (agent?.address) terminal = rawByAddr.get(agent.address) ?? null;
  } else if (action?.name === "tab.select" && typeof args.id === "string" && args.id) {
    ({ space, tab } = findTabAndSpace(spacesList, args.id));
  }

  // Text fallback is safe only when the exact location identifies one terminal.
  if (!agent && !terminal && !tab) {
    const matches = terminalsList.filter(t => t?.labels?.where && sourceLines.has(cleanText(t.labels.where)));
    if (matches.length === 1) {
      terminal = matches[0];
      agent = agentsList.find(a => a.address === terminal.address) ?? null;
      pane = panesList.find(x => x.terminal === terminal.address) ?? null;
    }
  }

  const tabId = tab?.id ?? agent?.tab ?? pane?.tab ?? terminal?.labels?.["herdr.tab"] ?? null;
  if (!tab && tabId) {
    ({ space, tab } = findTabAndSpace(spacesList, tabId));
  }

  // With a tab action choose its agent, or its terminal directory. An explicit
  // terminal/pane action always names that terminal, not a sibling agent.
  if (!terminal && !agent && tab) {
    agent = agentsList.find(a => a.tab === tab.id) ?? null;
    pane = panesList.find(x => x.tab === tab.id && x.terminal) ?? null;
    terminal = rawByAddr.get(agent?.address ?? pane?.terminal) ?? null;
  }
  let friendlyName = "";
  if (agent) {
    const fallback = agent.program?.name || agent.app || "Agent";
    friendlyName = resolveSessionLabel ? resolveSessionLabel(agent, terminal, fallback) : fallback;
  } else if (terminal || pane) {
    friendlyName = folderName(pane?.cwd || terminal?.cwd || space?.folder || "");
  }
  if (!friendlyName) return p;

  const spaceName = cleanText(space?.name ?? agent?.space_name ?? "");
  if (agent) friendlyName = notificationSessionName(friendlyName, spaceName);
  const friendly = spaceName && spaceName !== friendlyName ? `${spaceName} · ${friendlyName}` : friendlyName;
  const sources = new Set([cleanText(terminal?.labels?.where)]);
  const tabName = cleanText(tab?.name ?? agent?.tab_name);
  if (spaceName && tabName) sources.add(`${spaceName} / ${tabName}`);
  sources.delete("");
  const title = replaceSource(p.title, sources, friendly);
  const body = replaceSource(p.body, sources, friendly);
  if (title === p.title && body === p.body) return p;
  return { ...p, title, ...(p.body !== undefined ? { body } : {}) };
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
const MAC_BACKEND_CACHE = new WeakMap();
const MAC_BACKEND_PROBES = new WeakMap();
const MAC_BACKEND_CACHE_TTL_MS = 300_000;

async function tryExec(runExec, cmd, args) {
  try {
    const res = await runExec(cmd, args, { timeout: 15000 });
    return { ran: true, ok: Boolean(res && res.code === 0) };
  } catch {
    return { ran: false, ok: false };
  }
}

async function dispatchWithMacBackend(backend, command, notification, runExec, options) {
  if (backend === "terminal-notifier") {
    const tnArgs = buildTerminalNotifierArgs(notification, options);
    const attempt = await tryExec(runExec, command, tnArgs);
    return attempt.ok ? { backend: "terminal-notifier", command } : null;
  }
  if (backend === "osascript") {
    const osaArgs = buildOsaScriptArgs(notification);
    if ((await tryExec(runExec, "osascript", osaArgs)).ok) {
      return { backend: "osascript", command: "osascript" };
    }
  }
  return null;
}

export async function dispatchSystemNotification(rawProps, win, runExec, options = {}) {
  const notification = formatNotification(rawProps);
  const platform = win?.platform ?? "macos";

  if (platform === "macos") {
    const hasCacheKey = typeof runExec === "function";
    const now = Date.now();
    let cached = hasCacheKey ? MAC_BACKEND_CACHE.get(runExec) : null;
    if (cached && cached.expiresAt > now) {
      const hit = await dispatchWithMacBackend(cached.backend, cached.command, notification, runExec, options);
      if (hit) return hit;
      MAC_BACKEND_CACHE.delete(runExec);
    }

    // Single-flight probe: if another notification is already probing candidates for
    // this runExec, await its discovered backend instead of re-probing missing binaries.
    if (hasCacheKey && MAC_BACKEND_PROBES.has(runExec)) {
      const probed = await MAC_BACKEND_PROBES.get(runExec);
      if (probed) {
        const hit = await dispatchWithMacBackend(probed.backend, probed.command, notification, runExec, options);
        if (hit) return hit;
        MAC_BACKEND_CACHE.delete(runExec);
      }
    }

    let resolveProbe = null;
    if (hasCacheKey) {
      const probePromise = new Promise((resolve) => {
        resolveProbe = resolve;
      });
      MAC_BACKEND_PROBES.set(runExec, probePromise);
    }

    let discovered = null;
    try {
      const tnArgs = buildTerminalNotifierArgs(notification, options);
      for (const candidate of MAC_NOTIFIER_CANDIDATES) {
        const attempt = await tryExec(runExec, candidate, tnArgs);
        if (attempt.ok) {
          discovered = { backend: "terminal-notifier", command: candidate };
          if (hasCacheKey) {
            MAC_BACKEND_CACHE.set(runExec, {
              ...discovered,
              expiresAt: Date.now() + MAC_BACKEND_CACHE_TTL_MS,
            });
          }
          return discovered;
        }
        // Binary ran but failed (e.g. macOS notification permission denied, exit=3):
        // fall back immediately instead of retrying the same binary via other paths.
        if (attempt.ran) break;
      }
      const osaArgs = buildOsaScriptArgs(notification);
      if ((await tryExec(runExec, "osascript", osaArgs)).ok) {
        discovered = { backend: "osascript", command: "osascript" };
        if (hasCacheKey) {
          MAC_BACKEND_CACHE.set(runExec, {
            ...discovered,
            expiresAt: Date.now() + MAC_BACKEND_CACHE_TTL_MS,
          });
        }
        return discovered;
      }
      return { backend: "none", command: null };
    } finally {
      if (hasCacheKey) {
        MAC_BACKEND_PROBES.delete(runExec);
      }
      if (resolveProbe) resolveProbe(discovered);
    }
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

