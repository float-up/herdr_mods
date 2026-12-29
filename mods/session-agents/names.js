// Use session-bound agy metadata or the agent's live title; never guess by cwd or recency.
const STATUS_WORDS = new Set([
  'idle', 'working', 'done', 'blocked', 'error', 'thinking', 'waiting',
  'running', 'ready', 'finished', 'stopped', 'completed', 'cancelled',
  'canceled', 'permission', 'question', 'auth', 'needs you', 'needs input',
]);

export function sessionLabel(agent, terminal, fallback = '', cache = null, codexResolver = null) {
  const clean = value => String(value ?? '').replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?\s*|[\u2800-\u28FF]+\s*)+/, '').trim();
  const generic = new Set([agent.address, agent.program?.key, agent.program?.name,
    agent.app, terminal?.foreground?.name].filter(Boolean).map(x => x.toLowerCase()));
  const valid = (value, isReport = false) => {
    const title = clean(value);
    const lower = title.toLowerCase();
    if (!title || generic.has(lower) || /^[~/]|^[A-Za-z]:\\/.test(title)) return '';
    if (/^[^\s@]+@[^\s:]+(?::.*)?$/.test(title)) return '';
    if (isReport && STATUS_WORDS.has(lower.replace(/[.…]+$/, '').trim())) return '';
    return title;
  };
  const report = terminal?.report ?? agent.report;
  const app = agent.app ?? report?.app ?? agent.program?.key ?? '';
  const isAgy = ['antigravity', 'agy'].includes(app);
  const labels = terminal?.labels ?? agent?.labels ?? {};
  const owner = `${terminal?.created_ms ?? ''}:${terminal?.foreground?.pid ?? ''}`;
  const synced = isAgy && labels['herdr.session-id'] && labels['herdr.session-owner'] === owner;
  const stamp = `${terminal?.created_ms ?? ''}:${app}:${terminal?.foreground?.pid ?? ''}:${labels['herdr.session-id'] ?? ''}`;
  const key = agent.address;
  const syncedTitle = synced ? clean(labels['herdr.session-title']) : '';
  // An agy report.msg is a prompt/status summary, not the conversation title.
  let title = syncedTitle || valid(terminal?.title) || valid(agent.title)
    || (!isAgy && !report?.kind ? valid(report?.msg, true) : '');
  if (title && !syncedTitle && codexResolver) {
    const resolved = valid(codexResolver.resolveTitle(agent, terminal, title));
    if (resolved) title = resolved;
  }
  if (title) {
    if (cache && key) cache.set(key, { stamp, title });
    return title;
  }
  const cached = cache && key ? cache.get(key) : null;
  if (cached && cached.stamp === stamp) return cached.title;
  const namedFallback = fallback && !/^\d+$/.test(String(fallback).trim()) ? fallback : '';
  return agent.pane_name || terminal?.name || namedFallback || agent.program?.name || fallback || 'Agent';
}

export function agentIconPath(program) {
  if (!program?.icon) return null;
  if (program.key === 'codex' || program.icon === 'icons/codex.svg') {
    return 'mods/session-agents/codex.svg';
  }
  return program.icon;
}
