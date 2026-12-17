// Shared on-demand SSH machine reconnect helper for compact-spaces, sheet-side-aliases,
// machine-alias-dialog, and remote-status. Pure JS with injectable Herdr host APIs so it
// can be bundled into each mod and unit-tested in Node without GPUI runtime dependencies.

export const MACHINE_RECONNECT_SHARED_KEY = 'herdr.machineReconnect.v1';
export const RECONNECT_TIMEOUT_MS = 18000;
export const RECONNECT_EXEC_TIMEOUT_MS = 22000;
export const RECONNECT_BUSY_STALE_MS = 25000;
export const RECONNECT_ERROR_TTL_MS = 5 * 60 * 1000;
export const MAX_RECONNECT_RECORDS = 32;

const REBUILT_WHY_RE = /^a different core answers there \("[^"]+"\)$/;

// Speaks herdr-core generation 1 framed JSON-RPC over `hc connect` to call `machine.connect`.
// Cancels backoff wait or supersedes a stuck dial immediately without disturbing healthy lines.
export const MACHINE_CONNECT_PY = [
  'import json, os, pathlib, shutil, struct, subprocess, sys, threading',
  'machine = sys.argv[1] if len(sys.argv) > 1 else ""',
  'core_bin = sys.argv[2] if len(sys.argv) > 2 else ""',
  'timeout_s = float(sys.argv[3]) if len(sys.argv) > 3 and sys.argv[3] else 18.0',
  'def emit(obj):',
  '    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\\n")',
  '    sys.stdout.flush()',
  'def find_hc(explicit):',
  '    if explicit:',
  '        p = pathlib.Path(explicit).expanduser()',
  '        if p.is_file() and os.access(p, os.X_OK): return str(p)',
  '        found = shutil.which(explicit)',
  '        if found: return found',
  '    for name in ("hc", "herdr-core"):',
  '        found = shutil.which(name)',
  '        if found: return found',
  '    home = pathlib.Path.home()',
  '    for p in (home / ".local/bin/hc", home / ".local/bin/herdr-core", home / ".herdr/bin/hc", pathlib.Path("/opt/homebrew/bin/hc"), pathlib.Path("/usr/local/bin/hc")):',
  '        if p.is_file() and os.access(p, os.X_OK): return str(p)',
  '    return None',
  'def read_exact(stream, n):',
  '    chunks = []',
  '    left = n',
  '    while left > 0:',
  '        part = stream.read(left)',
  '        if not part: return None',
  '        chunks.append(part)',
  '        left -= len(part)',
  '    return b"".join(chunks)',
  'if not machine:',
  '    emit({"ok": False, "kind": "invalid_params", "error": "缺少机器名称"})',
  '    sys.exit(0)',
  'hc_bin = find_hc(core_bin)',
  'if not hc_bin:',
  '    emit({"ok": False, "kind": "hc_missing", "error": "本机未找到 hc / herdr-core 命令"})',
  '    sys.exit(0)',
  'env = {k: v for k, v in os.environ.items() if k != "HC_TERMINAL_ID"}',
  'timed_out = [False]',
  'try:',
  '    proc = subprocess.Popen([hc_bin, "connect"], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)',
  'except Exception as exc:',
  '    emit({"ok": False, "kind": "spawn_failed", "error": str(exc)})',
  '    sys.exit(0)',
  'def on_timeout():',
  '    timed_out[0] = True',
  '    try: proc.kill()',
  '    except Exception: pass',
  'timer = threading.Timer(max(1.0, min(60.0, timeout_s)), on_timeout)',
  'timer.daemon = True',
  'timer.start()',
  'try:',
  '    hello = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "hello", "params": {"generation": 1, "framed": True}}) + "\\n"',
  '    proc.stdin.write(hello.encode("utf-8"))',
  '    proc.stdin.flush()',
  '    hello_line = proc.stdout.readline()',
  '    if not hello_line:',
  '        if timed_out[0]:',
  '            emit({"ok": False, "kind": "timeout", "error": "连接超时"})',
  '        else:',
  '            err = (proc.stderr.read() or b"").decode("utf-8", errors="replace").strip()',
  '            emit({"ok": False, "kind": "handshake_failed", "error": err or "无法连接到本机 herdr-core"})',
  '        sys.exit(0)',
  '    hello_msg = json.loads(hello_line.decode("utf-8"))',
  '    if hello_msg.get("error"):',
  '        e = hello_msg["error"]',
  '        emit({"ok": False, "kind": (e.get("data") or {}).get("kind") or "handshake_failed", "error": e.get("message") or "Core handshake failed"})',
  '        sys.exit(0)',
  '    hres = hello_msg.get("result") or {}',
  '    if hres.get("generation") != 1 or not hres.get("framed"):',
  '        emit({"ok": False, "kind": "incompatible", "error": "herdr-core 不支持 generation 1 协议"})',
  '        sys.exit(0)',
  '    req = json.dumps({"jsonrpc": "2.0", "id": 2, "method": "machine.connect", "params": {"machine": machine}}).encode("utf-8")',
  '    proc.stdin.write(struct.pack("<IBI", 0, 0, len(req)) + req)',
  '    proc.stdin.flush()',
  '    while True:',
  '        hdr = read_exact(proc.stdout, 9)',
  '        if hdr is None:',
  '            if timed_out[0]:',
  '                emit({"ok": False, "kind": "timeout", "error": "重连超时"})',
  '            else:',
  '                err = (proc.stderr.read() or b"").decode("utf-8", errors="replace").strip()',
  '                emit({"ok": False, "kind": "eof", "error": err or "herdr-core 连接意外关闭"})',
  '            break',
  '        ch, kind, size = struct.unpack("<IBI", hdr)',
  '        if size > 16 * 1024 * 1024:',
  '            emit({"ok": False, "kind": "protocol_error", "error": "响应帧过大"})',
  '            break',
  '        payload = read_exact(proc.stdout, size) if size else b""',
  '        if payload is None:',
  '            emit({"ok": False, "kind": "timeout" if timed_out[0] else "eof", "error": "重连超时" if timed_out[0] else "响应截断"})',
  '            break',
  '        if ch == 0 and kind == 0:',
  '            msg = json.loads(payload.decode("utf-8"))',
  '            if msg.get("id") != 2: continue',
  '            if msg.get("error"):',
  '                e = msg["error"]',
  '                emit({"ok": False, "kind": (e.get("data") or {}).get("kind") or "rpc_error", "error": e.get("message") or "重连失败"})',
  '            else:',
  '                emit({"ok": True, "machine": msg.get("result")})',
  '            break',
  'except Exception as exc:',
  '    emit({"ok": False, "kind": "timeout" if timed_out[0] else "exception", "error": "重连超时" if timed_out[0] else str(exc)})',
  'finally:',
  '    timer.cancel()',
  '    try: proc.stdin.close()',
  '    except Exception: pass',
  '    try: proc.terminate()',
  '    except Exception: pass',
  '    try: proc.wait(timeout=1.5)',
  '    except Exception:',
  '        try:',
  '            proc.kill()',
  '            proc.wait(timeout=1.0)',
  '        except Exception: pass',
].join('\n');

const IN_FLIGHT_KEY = Symbol.for('herdr.machineReconnect.inFlight.v1');
function getInFlightMap() {
  if (!globalThis[IN_FLIGHT_KEY]) globalThis[IN_FLIGHT_KEY] = new Map();
  return globalThis[IN_FLIGHT_KEY];
}

export function isRebuiltMachine(machine) {
  return machine?.state === 'unreachable' && REBUILT_WHY_RE.test(machine?.why ?? '');
}

export function isMachineDisconnected(machine, layoutState = null) {
  if (layoutState === 'unavailable') return true;
  if (!machine) return false;
  return machine.state !== 'connected';
}

export function canQuickReconnect(machineName, machine, layoutState = null) {
  if (!machineName || typeof machineName !== 'string') return false;
  if (isRebuiltMachine(machine)) return false;
  if (machine?.state === 'needs_login') return false;
  if (layoutState === 'unavailable') return true;
  if (!machine) return false;
  return machine.state !== 'connected';
}

export function listReconnectableMachines(coreMachines = [], layoutMachines = [], extraNames = []) {
  const coreByName = new Map();
  for (const m of coreMachines ?? []) {
    if (m?.name && !m.temporary) coreByName.set(m.name, m);
  }
  const layoutByName = new Map();
  for (const m of layoutMachines ?? []) {
    if (m?.name) layoutByName.set(m.name, m.layout);
  }
  const names = new Set([
    ...coreByName.keys(),
    ...layoutByName.keys(),
    ...(extraNames ?? []).filter(Boolean),
  ]);
  const out = [];
  for (const name of [...names].sort()) {
    const core = coreByName.get(name) ?? null;
    const layoutState = layoutByName.get(name) ?? null;
    if (canQuickReconnect(name, core, layoutState)) out.push(name);
  }
  return out;
}

export function buildMachineReconnectArgs(machineName, { coreBin = '', timeoutMs = RECONNECT_TIMEOUT_MS } = {}) {
  const timeoutSec = Math.max(1, Math.min(60, Math.round(timeoutMs / 1000)));
  return ['-S', '-c', MACHINE_CONNECT_PY, String(machineName ?? ''), String(coreBin ?? ''), String(timeoutSec)];
}

export function parseMachineConnectOutput(res) {
  if (!res) {
    return { ok: false, state: 'error', machine: null, why: null, kind: 'exec_failed', error: '无法启动重连进程' };
  }
  const stdout = String(res.stdout ?? '').trim();
  const stderr = String(res.stderr ?? '').trim();
  const lastLine = stdout ? stdout.split('\n').filter(Boolean).pop() : '';
  if (lastLine) {
    try {
      const parsed = JSON.parse(lastLine);
      if (parsed && typeof parsed === 'object') {
        if (parsed.ok) {
          const machine = parsed.machine && typeof parsed.machine === 'object' ? parsed.machine : null;
          const state = machine?.state || 'unreachable';
          const why = machine?.why ? String(machine.why) : null;
          const connected = state === 'connected';
          return {
            ok: connected,
            rpcOk: true,
            state,
            machine,
            why,
            kind: connected ? null : state,
            error: connected ? null : (why || `当前状态：${state}`),
          };
        }
        return {
          ok: false,
          rpcOk: false,
          state: 'error',
          machine: null,
          why: null,
          kind: parsed.kind || 'rpc_error',
          error: String(parsed.error || stderr || '重连失败'),
        };
      }
    } catch {
      // Fall through to generic failure below.
    }
  }
  return {
    ok: false,
    rpcOk: false,
    state: 'error',
    machine: null,
    why: null,
    kind: 'exec_failed',
    error: stderr || stdout || `重连进程退出码 ${res.code ?? 'unknown'}`,
  };
}

export function shortenReconnectReason(raw, maxLen = 110) {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

export function formatReconnectFeedback(machineName, displayName, result) {
  const label = displayName || machineName || '远端机器';
  if (result?.state === 'connected') {
    return { level: 'success', title: `已重连 ${label}`, body: 'SSH 空间连接已恢复' };
  }
  if (result?.state === 'needs_login') {
    return {
      level: 'warning',
      title: `${label} 需要重新登录`,
      body: `请在终端运行 hc machine login ${machineName}`,
    };
  }
  if (isRebuiltMachine(result?.machine)) {
    return {
      level: 'warning',
      title: `${label} 远端 Core 已重建`,
      body: '请点击侧边栏该机器旁的 Connect 重新配对',
    };
  }
  if (result?.kind === 'timeout') {
    return {
      level: 'warning',
      title: `重连 ${label} 超时`,
      body: '网络或代理尚未恢复，请稍后重试',
    };
  }
  const detail = shortenReconnectReason(result?.why || result?.error || '远端仍不可达');
  return {
    level: 'warning',
    title: `${label} 重连未成功`,
    body: detail,
  };
}

export function normalizeSharedReconnectStore(raw, now = Date.now()) {
  const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const seq = Number.isFinite(base.seq) ? base.seq : 0;
  const srcMachines = base.machines && typeof base.machines === 'object' && !Array.isArray(base.machines)
    ? base.machines
    : {};
  const entries = [];
  for (const [name, entry] of Object.entries(srcMachines)) {
    if (!name || !entry || typeof entry !== 'object') continue;
    const startedAt = Number.isFinite(entry.startedAt) ? entry.startedAt : 0;
    const updatedAt = Number.isFinite(entry.updatedAt) ? entry.updatedAt : startedAt;
    const busy = Boolean(entry.busy) && (now - startedAt <= RECONNECT_BUSY_STALE_MS);
    if (!busy && now - updatedAt > RECONNECT_ERROR_TTL_MS) continue;
    entries.push([name, {
      busy,
      startedAt,
      updatedAt,
      state: typeof entry.state === 'string' ? entry.state : null,
      error: entry.error ? String(entry.error) : null,
      why: entry.why ? String(entry.why) : null,
    }]);
  }
  entries.sort((a, b) => (b[1].updatedAt || b[1].startedAt) - (a[1].updatedAt || a[1].startedAt));
  return {
    seq,
    lastMachine: typeof base.lastMachine === 'string' ? base.lastMachine : null,
    lastAt: Number.isFinite(base.lastAt) ? base.lastAt : 0,
    machines: Object.fromEntries(entries.slice(0, MAX_RECONNECT_RECORDS)),
  };
}

export function getMachineReconnectState(sharedValue, machineName, now = Date.now()) {
  if (!machineName) return null;
  const store = normalizeSharedReconnectStore(sharedValue, now);
  const entry = store.machines[machineName];
  if (!entry) return null;
  const expiredError = !entry.busy && entry.error && (now - (entry.updatedAt || 0) > RECONNECT_ERROR_TTL_MS);
  return {
    ...entry,
    error: expiredError ? null : entry.error,
  };
}

export function updateSharedReconnectEntry(readShared, writeShared, machineName, patch, now = Date.now()) {
  if (typeof writeShared !== 'function' || !machineName) return null;
  const store = normalizeSharedReconnectStore(readShared?.(MACHINE_RECONNECT_SHARED_KEY), now);
  const prev = store.machines[machineName] ?? {};
  const nextEntry = {
    busy: patch.busy !== undefined ? Boolean(patch.busy) : Boolean(prev.busy),
    startedAt: patch.startedAt !== undefined ? patch.startedAt : (prev.startedAt ?? now),
    updatedAt: patch.updatedAt !== undefined ? patch.updatedAt : now,
    state: patch.state !== undefined ? patch.state : (prev.state ?? null),
    error: patch.error !== undefined ? patch.error : (prev.error ?? null),
    why: patch.why !== undefined ? patch.why : (prev.why ?? null),
  };
  const nextMachines = { ...store.machines, [machineName]: nextEntry };
  const nextStore = {
    seq: store.seq + 1,
    lastMachine: machineName,
    lastAt: now,
    machines: nextMachines,
  };
  writeShared(MACHINE_RECONNECT_SHARED_KEY, nextStore);
  return nextStore;
}

export function mergeMachineUpdate(list, updated) {
  if (!updated?.name) return Array.isArray(list) ? list : [];
  const current = Array.isArray(list) ? list : [];
  let replaced = false;
  const next = current.map((item) => {
    if (item?.name !== updated.name) return item;
    replaced = true;
    return { ...item, ...updated };
  });
  if (!replaced && !updated.temporary) next.push(updated);
  return next;
}

export async function reconnectMachineNow(machineName, options = {}) {
  const {
    execFn,
    coreBin = '',
    timeoutMs = RECONNECT_TIMEOUT_MS,
    readShared,
    writeShared,
    notifyFn,
    displayName,
    silent = false,
    nowFn = Date.now,
  } = options;
  if (!machineName || typeof execFn !== 'function') {
    return { ok: false, state: 'error', machine: null, why: null, kind: 'invalid_params', error: '缺少机器或执行环境' };
  }
  const inFlight = getInFlightMap();
  if (inFlight.has(machineName)) {
    return inFlight.get(machineName);
  }
  const existing = getMachineReconnectState(readShared?.(MACHINE_RECONNECT_SHARED_KEY), machineName, nowFn());
  if (existing?.busy) {
    return { ok: false, state: 'connecting', machine: null, why: null, kind: 'already_running', error: null, deduplicated: true };
  }

  const startedAt = nowFn();
  updateSharedReconnectEntry(readShared, writeShared, machineName, {
    busy: true,
    startedAt,
    updatedAt: startedAt,
    state: 'connecting',
    error: null,
    why: null,
  }, startedAt);

  const task = (async () => {
    let result;
    try {
      const execTimeout = Math.max(timeoutMs + 4000, RECONNECT_EXEC_TIMEOUT_MS);
      const res = await execFn('python3', buildMachineReconnectArgs(machineName, { coreBin, timeoutMs }), {
        timeout: execTimeout,
      });
      result = parseMachineConnectOutput(res);
    } catch (err) {
      const msg = String(err?.message ?? err ?? '重连执行失败');
      const isTimeout = /timeout|timed out/i.test(msg);
      result = {
        ok: false,
        rpcOk: false,
        state: 'error',
        machine: null,
        why: null,
        kind: isTimeout ? 'timeout' : 'exec_error',
        error: isTimeout ? '重连超时' : msg,
      };
    }

    const finishedAt = nowFn();
    updateSharedReconnectEntry(readShared, writeShared, machineName, {
      busy: false,
      startedAt,
      updatedAt: finishedAt,
      state: result.state,
      error: result.ok ? null : (result.error || '重连失败'),
      why: result.why ?? null,
    }, finishedAt);

    if (!silent && typeof notifyFn === 'function') {
      const fb = formatReconnectFeedback(machineName, displayName, result);
      try {
        notifyFn({
          title: fb.title,
          body: fb.body,
          level: fb.level,
          timeout: result.ok ? 2500 : 5000,
        });
      } catch {
        // Ignore toast errors in headless checks/tests.
      }
    }
    return result;
  })();

  inFlight.set(machineName, task);
  try {
    return await task;
  } finally {
    if (inFlight.get(machineName) === task) inFlight.delete(machineName);
  }
}
