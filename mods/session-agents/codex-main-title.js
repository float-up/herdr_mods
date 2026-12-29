// Resolve Codex /btw side-session terminal titles back to their parent main session name.
// Pure event-driven per-machine batched read-only lookup against ~/.codex/state_*.sqlite;
// no background polling, no chat transcript reads, and zero third-party Python dependencies.

export const CODEX_SIDE_TITLE_PY = String.raw`
import json
import os
import re
import sqlite3
import sys


def clean_text(value):
    return " ".join(str(value or "").split()).strip()


def first_line(value):
    for line in str(value or "").splitlines():
        cleaned = clean_text(line)
        if cleaned:
            return cleaned
    return ""


def find_state_db():
    codex_home = os.path.expanduser(os.environ.get("CODEX_HOME") or "~/.codex")
    if not os.path.isdir(codex_home):
        return None
    best = None
    best_ver = -1
    try:
        for entry in os.listdir(codex_home):
            match = re.fullmatch(r"state_(\d+)\.sqlite", entry)
            if not match:
                continue
            ver = int(match.group(1))
            candidate = os.path.join(codex_home, entry)
            if os.path.isfile(candidate) and ver > best_ver:
                best_ver = ver
                best = candidate
    except OSError:
        return None
    return best


def candidate_matches(candidate, target):
    if not candidate or not target:
        return 0
    if candidate == target:
        return 2
    if candidate.endswith("...") or candidate.endswith("\u2026"):
        prefix = candidate.rstrip(".\u2026").rstrip()
        if len(prefix) >= 8 and target.startswith(prefix):
            return 1
    return 0


def main():
    try:
        payload = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
    except Exception:
        print(json.dumps({"results": {}}, ensure_ascii=False))
        return 0

    queries = payload.get("queries")
    if not isinstance(queries, list) or not queries:
        print(json.dumps({"results": {}}, ensure_ascii=False))
        return 0
    queries = queries[:64]

    db_path = find_state_db()
    if not db_path:
        print(json.dumps({"results": {}}, ensure_ascii=False))
        return 0

    con = None
    try:
        con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=1.0)
        cols = {row[1] for row in con.execute("PRAGMA table_info(threads)")}
        if "id" not in cols or "attached_thread_parent_id" not in cols:
            print(json.dumps({"results": {}}, ensure_ascii=False))
            return 0

        name_col = "name" if "name" in cols else "NULL"
        title_col = "title" if "title" in cols else "NULL"
        cwd_col = "cwd" if "cwd" in cols else "NULL"
        archived_col = "archived" if "archived" in cols else "0"
        updated_col = "updated_at" if "updated_at" in cols else "0"

        side_rows = con.execute(
            f"""
            SELECT id, {name_col}, {title_col}, {cwd_col}, {archived_col}, {updated_col}, attached_thread_parent_id
            FROM threads
            WHERE attached_thread_parent_id IS NOT NULL
              AND trim(attached_thread_parent_id) != ''
            ORDER BY {archived_col} ASC, {updated_col} DESC
            LIMIT 500
            """
        ).fetchall()

        if not side_rows:
            print(json.dumps({"results": {}}, ensure_ascii=False))
            return 0

        # Resolve ancestor chains up to 4 hops (cycle-safe) so nested side chats reach root main thread.
        parent_map = {}
        needed = {row[6] for row in side_rows if row[6]}
        for _ in range(4):
            missing = [tid for tid in needed if tid not in parent_map]
            if not missing:
                break
            for idx in range(0, len(missing), 200):
                chunk = missing[idx : idx + 200]
                placeholders = ",".join("?" for _ in chunk)
                rows = con.execute(
                    f"""
                    SELECT id, {name_col}, {title_col}, {cwd_col}, attached_thread_parent_id
                    FROM threads
                    WHERE id IN ({placeholders})
                    """,
                    chunk,
                ).fetchall()
                for row in rows:
                    parent_map[row[0]] = {
                        "id": row[0],
                        "name": clean_text(row[1]),
                        "title": first_line(row[2]),
                        "cwd": str(row[3] or ""),
                        "parent_id": str(row[4] or "").strip() or None,
                    }
            needed = {
                info["parent_id"]
                for info in parent_map.values()
                if info.get("parent_id") and info["parent_id"] not in parent_map
            }

        def resolve_root(start_parent_id):
            curr = start_parent_id
            seen = set()
            last = None
            while curr and curr not in seen and len(seen) < 6:
                seen.add(curr)
                info = parent_map.get(curr)
                if not info:
                    break
                last = info
                curr = info.get("parent_id")
            return last

        side_entries = []
        for row in side_rows:
            root = resolve_root(str(row[6] or "").strip())
            if not root:
                continue
            parent_name = root["name"] or root["title"]
            if not parent_name:
                continue
            side_entries.append(
                {
                    "name": clean_text(row[1]),
                    "title": first_line(row[2]),
                    "cwd": str(row[3] or ""),
                    "archived": int(row[4] or 0),
                    "updated_at": int(row[5] or 0),
                    "parent_id": root["id"],
                    "parent_name": parent_name,
                    "parent_cwd": root["cwd"],
                }
            )

        if not side_entries:
            print(json.dumps({"results": {}}, ensure_ascii=False))
            return 0

        # Gather exact candidate strings to verify whether any candidate is an active main thread.
        all_candidates = []
        seen_cand = set()
        for q in queries:
            if not isinstance(q, dict):
                continue
            for cand in q.get("candidates") or []:
                c = clean_text(cand)
                if c and c not in seen_cand:
                    seen_cand.add(c)
                    all_candidates.append(c)

        active_main_by_name = {}
        for idx in range(0, len(all_candidates), 200):
            chunk = all_candidates[idx : idx + 200]
            placeholders = ",".join("?" for _ in chunk)
            rows = con.execute(
                f"""
                SELECT {name_col}, {cwd_col}
                FROM threads
                WHERE (attached_thread_parent_id IS NULL OR trim(attached_thread_parent_id) = '')
                  AND ({archived_col} IS NULL OR {archived_col} = 0)
                  AND {name_col} IN ({placeholders})
                """,
                chunk,
            ).fetchall()
            for row in rows:
                n = clean_text(row[0])
                if not n:
                    continue
                active_main_by_name.setdefault(n, set()).add(str(row[1] or ""))

        def is_active_main_candidate(cand, q_cwd):
            main_cwds = active_main_by_name.get(cand)
            if main_cwds is not None and (not q_cwd or q_cwd in main_cwds):
                return True
            if cand.endswith("...") or cand.endswith("\u2026"):
                prefix = cand.rstrip(".\u2026").rstrip()
                if len(prefix) >= 8:
                    escaped = prefix.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
                    rows = con.execute(
                        f"""
                        SELECT {cwd_col}
                        FROM threads
                        WHERE (attached_thread_parent_id IS NULL OR trim(attached_thread_parent_id) = '')
                          AND ({archived_col} IS NULL OR {archived_col} = 0)
                          AND {name_col} LIKE ? ESCAPE '\\'
                        LIMIT 20
                        """,
                        (escaped + "%",),
                    ).fetchall()
                    if rows:
                        cwds = {str(r[0] or "") for r in rows}
                        if not q_cwd or q_cwd in cwds:
                            return True
            return False

        results = {}
        for q in queries:
            if not isinstance(q, dict):
                continue
            key = q.get("key")
            if not isinstance(key, str) or not key:
                continue
            q_cwd = str(q.get("cwd") or "")
            candidates = [clean_text(c) for c in (q.get("candidates") or []) if clean_text(c)]
            best_hit = None
            best_score = None

            for cand_idx, cand in enumerate(candidates):
                # Do not override if an active main thread has this exact/prefixed name (matching cwd when known).
                if is_active_main_candidate(cand, q_cwd):
                    continue

                for entry in side_entries:
                    name_match = candidate_matches(cand, entry["name"])
                    title_match = 0 if name_match else candidate_matches(cand, entry["title"])
                    match_kind = name_match or title_match
                    if not match_kind:
                        continue
                    if entry["parent_name"] == cand:
                        continue
                    cwd_match = 1 if (q_cwd and (entry["cwd"] == q_cwd or entry["parent_cwd"] == q_cwd)) else 0
                    score = (
                        1 if name_match else 0,
                        match_kind,
                        cwd_match,
                        1 if entry["archived"] == 0 else 0,
                        entry["updated_at"],
                        -cand_idx,
                    )
                    if best_score is None or score > best_score:
                        best_score = score
                        best_hit = {
                            "matched": cand,
                            "parentId": entry["parent_id"],
                            "parentName": entry["parent_name"],
                        }

            results[key] = best_hit

        print(json.dumps({"results": results}, ensure_ascii=False))
        return 0
    except Exception:
        print(json.dumps({"results": {}}, ensure_ascii=False))
        return 0
    finally:
        if con is not None:
            try:
                con.close()
            except Exception:
                pass


if __name__ == "__main__":
    raise SystemExit(main())
`;

const LEADING_STATUS_RE = /^(?:\[ [!.] \] |[✋⏳]\uFE0F?\s*|[\u2800-\u28FF]+\s*)+/;

export function cleanCodexTitle(value) {
  return String(value ?? '').replace(LEADING_STATUS_RE, '').trim();
}

export function isCodexAgent(agent, terminal = null) {
  const app = String(
    agent?.app
      ?? terminal?.report?.app
      ?? agent?.program?.key
      ?? terminal?.program?.key
      ?? '',
  ).toLowerCase();
  return app === 'codex';
}

export function agentMachine(agent, spaceMachine = undefined) {
  if (typeof spaceMachine === 'string' && spaceMachine) return spaceMachine;
  if (spaceMachine === null) return null;
  const addr = String(agent?.address ?? '');
  const idx = addr.indexOf('/');
  return idx > 0 ? addr.slice(0, idx) : null;
}

export function agentProcessStamp(agent, terminal = null) {
  const app = String(
    agent?.app
      ?? terminal?.report?.app
      ?? agent?.program?.key
      ?? terminal?.program?.key
      ?? '',
  ).toLowerCase();
  return `${terminal?.created_ms ?? ''}:${app}:${terminal?.foreground?.pid ?? ''}`;
}

export function parseCodexTitleParts(raw) {
  const cleaned = cleanCodexTitle(raw);
  if (!cleaned) return { cleaned: '', segments: [], candidates: [] };
  const segments = cleaned.split(' | ').map((part) => part.trim()).filter(Boolean);
  const candidates = [];
  const seen = new Set();
  const push = (val) => {
    if (val && !seen.has(val)) {
      seen.add(val);
      candidates.push(val);
    }
  };
  if (segments.length > 1) {
    for (const seg of segments) push(seg);
    push(cleaned);
  } else {
    push(cleaned);
  }
  return { cleaned, segments, candidates };
}

export function replaceCodexTitleSegment(parsed, matchedCandidate, parentName) {
  const cleanParent = cleanCodexTitle(parentName);
  if (!cleanParent) return parsed?.cleaned ?? '';
  if (!parsed || parsed.segments.length <= 1 || !matchedCandidate || matchedCandidate === parsed.cleaned) {
    return cleanParent;
  }
  const idx = parsed.segments.indexOf(matchedCandidate);
  if (idx < 0) return cleanParent;
  const next = [...parsed.segments];
  next[idx] = cleanParent;
  return next.join(' | ');
}

function makeCacheKey(machine, cwd, cleaned) {
  return `${machine ?? ''}\0${cwd ?? ''}\0${cleaned}`;
}

export function createCodexMainTitleResolver({
  execFn = null,
  nowFn = () => Date.now(),
  timeoutMs = 5000,
  retryBackoffMs = 120_000,
  sideRefreshMs = 30_000,
  maxCacheEntries = 400,
} = {}) {
  const cache = new Map();
  const mainByAgent = new Map();
  const lastSeenByAgent = new Map();
  const pendingByMachine = new Map();
  const queuedWhileBusy = new Map();
  const inFlightMachines = new Set();
  const inFlightKeys = new Set();
  const machineBackoffUntil = new Map();
  const heldOnKey = new Map();
  let disposed = false;

  const pruneCache = () => {
    while (cache.size > maxCacheEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  };

  const enqueueQuery = (machine, query) => {
    if (!execFn) return false;
    const mKey = machine ?? '';
    const now = nowFn();
    if (now < (machineBackoffUntil.get(mKey) ?? 0)) return false;
    if (inFlightKeys.has(query.key)) return true;
    const targetMap = inFlightMachines.has(mKey) ? queuedWhileBusy : pendingByMachine;
    let bucket = targetMap.get(mKey);
    if (!bucket) {
      bucket = new Map();
      targetMap.set(mKey, bucket);
    }
    if (!bucket.has(query.key) && bucket.size < 64) {
      bucket.set(query.key, query);
    }
    return true;
  };

  const resolveTitle = (agent, terminal, rawTitle, spaceMachine = undefined) => {
    if (!isCodexAgent(agent, terminal)) return rawTitle;
    const parsed = parseCodexTitleParts(rawTitle);
    if (!parsed.cleaned) return rawTitle;

    const machine = agentMachine(agent, spaceMachine);
    const cwd = String(terminal?.foreground?.cwd || terminal?.cwd || '');
    const key = makeCacheKey(machine, cwd, parsed.cleaned);
    const addr = String(agent?.address ?? '');
    const stamp = agentProcessStamp(agent, terminal);
    const now = nowFn();

    const prevSeen = addr ? lastSeenByAgent.get(addr) : null;
    const transitioned = !prevSeen || prevSeen.stamp !== stamp || prevSeen.cleaned !== parsed.cleaned;
    if (addr) lastSeenByAgent.set(addr, { stamp, cleaned: parsed.cleaned });

    const lastMain = addr ? mainByAgent.get(addr) : null;
    const hasSameProcessMain = Boolean(lastMain && lastMain.stamp === stamp && lastMain.title);

    const entry = cache.get(key);
    if (entry) {
      // Refresh LRU order.
      cache.delete(key);
      cache.set(key, entry);

      if (entry.isSide && entry.parentName) {
        const mainUpdatedAfterSide = hasSameProcessMain && lastMain.updatedAt > entry.at;
        if (mainUpdatedAfterSide || (transitioned && now - entry.at > sideRefreshMs)) {
          enqueueQuery(machine, { key, cwd, candidates: parsed.candidates });
        }
        if (mainUpdatedAfterSide) {
          return lastMain.title;
        }
        return replaceCodexTitleSegment(parsed, entry.matched, entry.parentName);
      }

      // Confirmed non-side (main) title.
      if (addr) {
        const prevUpdatedAt = hasSameProcessMain && lastMain.title === parsed.cleaned
          ? lastMain.updatedAt
          : now;
        mainByAgent.set(addr, { stamp, title: parsed.cleaned, updatedAt: prevUpdatedAt });
      }
      return parsed.cleaned;
    }

    // Unseen title: queue an event-driven lookup and hold confirmed main title while in-flight
    // to prevent even a single frame of side-session title flicker.
    const willQuery = enqueueQuery(machine, { key, cwd, candidates: parsed.candidates });
    if (willQuery && hasSameProcessMain && lastMain.title !== parsed.cleaned) {
      heldOnKey.set(key, lastMain.title);
      return lastMain.title;
    }
    return parsed.cleaned;
  };

  const runMachineBatch = (mKey, batch, cx) => {
    if (disposed || !execFn || !batch.length) return;
    const machine = mKey || null;
    inFlightMachines.add(mKey);
    for (const q of batch) inFlightKeys.add(q.key);

    cx.spawn(async (spawnCx) => {
      let shouldNotify = false;
      try {
        const res = await execFn(
          'python3',
          ['-c', CODEX_SIDE_TITLE_PY, JSON.stringify({ queries: batch })],
          { on: machine, timeout: timeoutMs },
        );
        const rawOut = String(res?.stdout ?? '').trim();
        let parsedOut = null;
        if (res?.code === 0 && rawOut) {
          try {
            parsedOut = JSON.parse(rawOut);
          } catch {
            parsedOut = null;
          }
        }
        if (parsedOut && parsedOut.results && typeof parsedOut.results === 'object') {
          machineBackoffUntil.delete(mKey);
          const at = nowFn();
          for (const q of batch) {
            const prev = cache.get(q.key);
            const hit = parsedOut.results[q.key];
            const next = hit && typeof hit === 'object' && hit.parentName
              ? {
                  isSide: true,
                  matched: String(hit.matched || ''),
                  parentId: String(hit.parentId || ''),
                  parentName: String(hit.parentName),
                  at,
                }
              : {
                  isSide: false,
                  matched: null,
                  parentId: null,
                  parentName: null,
                  at,
                };
            cache.set(q.key, next);
            const held = heldOnKey.get(q.key);
            heldOnKey.delete(q.key);
            if (next.isSide) {
              if (!prev || !prev.isSide || prev.parentName !== next.parentName || held !== undefined) {
                shouldNotify = true;
              }
            } else if (held !== undefined) {
              // Was holding an older main title while checking; switch to the newly confirmed main title.
              shouldNotify = true;
            }
          }
          pruneCache();
        } else {
          machineBackoffUntil.set(mKey, nowFn() + retryBackoffMs);
          for (const q of batch) {
            if (heldOnKey.has(q.key)) {
              heldOnKey.delete(q.key);
              shouldNotify = true;
            }
          }
        }
      } catch {
        machineBackoffUntil.set(mKey, nowFn() + retryBackoffMs);
        for (const q of batch) {
          if (heldOnKey.has(q.key)) {
            heldOnKey.delete(q.key);
            shouldNotify = true;
          }
        }
      } finally {
        for (const q of batch) inFlightKeys.delete(q.key);
        inFlightMachines.delete(mKey);
        if (!disposed) {
          const followUp = queuedWhileBusy.get(mKey);
          if (followUp && followUp.size > 0) {
            queuedWhileBusy.delete(mKey);
            const now = nowFn();
            if (now >= (machineBackoffUntil.get(mKey) ?? 0)) {
              const nextBatch = [...followUp.values()].filter((q) => !inFlightKeys.has(q.key)).slice(0, 64);
              if (nextBatch.length > 0) {
                runMachineBatch(mKey, nextBatch, spawnCx);
              }
            }
          }
          if (shouldNotify) {
            try { spawnCx?.notify?.(); } catch {}
          }
        }
      }
    });
  };

  const flush = (cx, { allowExec = true, liveAddresses = null } = {}) => {
    if (liveAddresses) {
      for (const addr of mainByAgent.keys()) {
        if (!liveAddresses.has(addr)) mainByAgent.delete(addr);
      }
      for (const addr of lastSeenByAgent.keys()) {
        if (!liveAddresses.has(addr)) lastSeenByAgent.delete(addr);
      }
    }
    if (disposed || !allowExec || !execFn || !cx?.spawn) {
      pendingByMachine.clear();
      for (const k of heldOnKey.keys()) {
        if (!inFlightKeys.has(k)) heldOnKey.delete(k);
      }
      return;
    }
    if (pendingByMachine.size === 0) return;
    const entries = [...pendingByMachine.entries()];
    pendingByMachine.clear();
    for (const [mKey, bucket] of entries) {
      if (inFlightMachines.has(mKey)) continue;
      const batch = [...bucket.values()].slice(0, 64);
      if (batch.length > 0) runMachineBatch(mKey, batch, cx);
    }
  };

  const dispose = () => {
    disposed = true;
    pendingByMachine.clear();
    queuedWhileBusy.clear();
    heldOnKey.clear();
  };

  return {
    resolveTitle,
    flush,
    dispose,
    _debugState: () => ({
      cacheSize: cache.size,
      inFlightMachines: inFlightMachines.size,
      mainByAgentSize: mainByAgent.size,
      backoffMachines: machineBackoffUntil.size,
    }),
  };
}
