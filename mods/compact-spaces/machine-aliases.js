// Machine alias helpers shared across compact-spaces, remote-status, session-agents, and smart-picker.

export const MACHINE_ALIASES_STORAGE_KEY = 'machines.aliases';
export const MACHINE_ALIASES_SHARED_KEY = 'machine.aliases';
export const LOCAL_MACHINE_KEY = '__local__';

export function machineAliasKey(machine) {
  return machine ? String(machine) : LOCAL_MACHINE_KEY;
}

export function normalizeMachineAliases(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const cleaned = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== 'string' || !key) continue;
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed) cleaned[key] = trimmed;
  }
  return cleaned;
}

export function machineAliasOf(machine, aliases) {
  if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) return '';
  const raw = aliases[machineAliasKey(machine)];
  return typeof raw === 'string' ? raw.trim() : '';
}

export function machineDisplayName(machine, aliases, fallback = 'This computer') {
  const alias = machineAliasOf(machine, aliases);
  if (alias) return alias;
  return machine || fallback;
}

export function machineTooltipName(machine, aliases, fallback = 'This computer') {
  const raw = machine || fallback;
  const alias = machineAliasOf(machine, aliases);
  if (alias && alias !== raw) return `${alias} (${raw})`;
  return raw;
}

export function machineCopyValue(machine, fallback = 'This computer') {
  const raw = String(machine ?? '').trim();
  if (!raw) return fallback;
  const match = /^cloudide-(.+)$/i.exec(raw);
  return match ? match[1] : raw;
}

export function setMachineAlias(aliases, machine, value) {
  const next = normalizeMachineAliases(aliases);
  const key = machineAliasKey(machine);
  const trimmed = String(value ?? '').trim();
  if (trimmed) next[key] = trimmed;
  else delete next[key];
  return next;
}

export function loadStoredMachineAliases(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(MACHINE_ALIASES_STORAGE_KEY);
    return normalizeMachineAliases(raw ? JSON.parse(raw) : {});
  } catch {
    return {};
  }
}

export function persistMachineAliases(aliases, storage = globalThis.localStorage) {
  const next = normalizeMachineAliases(aliases);
  try {
    storage?.setItem?.(MACHINE_ALIASES_STORAGE_KEY, JSON.stringify(next));
  } catch {}
  return next;
}
