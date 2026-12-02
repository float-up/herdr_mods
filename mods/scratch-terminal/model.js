// Pure helpers for the floating scratch terminal mod (`cmd-shift-\` to open, `cmd-w` to destroy).

export const SCRATCH_LABEL_KEY = 'herdr.scratch';
export const SCRATCH_LABEL_VALUE = '1';
export const SCRATCH_WINDOW_KEY = 'scratch-terminal';

export function resolveScratchOrigin(spaces, panes, focused) {
  const space = (spaces ?? []).find(s => s.id === focused?.space)
    ?? (spaces ?? []).find(s => s.active)
    ?? null;
  const pane = focused?.pane ? (panes ?? []).find(p => p.pane === focused.pane) : null;
  const tabIds = new Set((space?.tabs ?? []).map(t => t.id));
  const fallbackPane = (panes ?? []).find(p => tabIds.has(p.tab) && p.cwd);
  const machine = space?.machine ?? null;
  const cwd = pane?.cwd || focused?.cwd || fallbackPane?.cwd || space?.folder || '';
  return {
    machine,
    cwd,
    space: space?.id ?? null,
    spaceName: space?.name ?? null,
  };
}

export function buildHcRunArgs({ machine = null, cwd = '' } = {}) {
  const args = [
    'run',
    '--json',
    '--bg',
    '--rm',
    '--no-parent',
    '--no-notify',
    '--label',
    `${SCRATCH_LABEL_KEY}=${SCRATCH_LABEL_VALUE}`,
  ];
  if (machine) args.push('--on', machine);
  if (cwd) args.push('--cwd', cwd);
  return args;
}

export function parseRunAddress(stdout, machine = null) {
  const lines = String(stdout ?? '').split('\n').map(l => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  let data;
  try {
    data = JSON.parse(lines[lines.length - 1]);
  } catch {
    return null;
  }
  const raw = typeof data?.address === 'string' ? data.address.trim() : '';
  if (!raw) return null;
  if (machine && !raw.includes('/')) return `${machine}/${raw}`;
  return raw;
}

export function isScratchTerminal(address, allTerminals, registry = null) {
  if (!address || typeof address !== 'string') return false;
  if (registry?.has?.(address)) return true;
  const term = (allTerminals ?? []).find(t => t?.address === address);
  return term?.labels?.[SCRATCH_LABEL_KEY] === SCRATCH_LABEL_VALUE;
}

export function findLiveScratchTerminal(allTerminals, registry = null) {
  const live = (allTerminals ?? []).filter(t => t?.state === 'live');
  for (const t of live) {
    if (t.labels?.[SCRATCH_LABEL_KEY] === SCRATCH_LABEL_VALUE) return t;
  }
  if (registry) {
    for (const addr of registry.keys()) {
      const hit = live.find(t => t.address === addr);
      if (hit) return hit;
    }
  }
  return null;
}

export function shortenCwd(cwd, homeDir = '') {
  if (!cwd) return '';
  if (homeDir && cwd === homeDir) return '~';
  if (homeDir && cwd.startsWith(`${homeDir}/`)) return `~${cwd.slice(homeDir.length)}`;
  return cwd;
}
