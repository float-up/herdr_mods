// Large-file (> 1 MiB) chunked read-only preview, indexed search with batch
// window prefetch, local read-through cache, atomic byte-range splice editing,
// and streaming full-file degraded editing helpers.
// Zero GPUI or Node.js imports; pure JS + embedded Python 3.6+ kernels.

export const NORMAL_FILE_LIMIT_BYTES = 1024 * 1024; // 1 MiB (matches Herdr readTextFile cap)
export const LARGE_WINDOW_BYTES = 256 * 1024; // 256 KiB default preview window
export const JUMP_WINDOW_BYTES = 128 * 1024; // 128 KiB targeted jump window
export const PREFETCH_WINDOW_BYTES = 64 * 1024; // 64 KiB batch-prefetched hit windows
export const PREFETCH_MATCH_WINDOWS = 6; // Bundle up to 6 distinct windows with search results
export const PREFETCH_TOTAL_MAX_BYTES = 1024 * 1024; // Hard cap for bundled search windows
export const MAX_LARGE_LINE_BYTES = 4000; // Truncate single lines past 4,000 UTF-8 bytes
export const MAX_LARGE_SEARCH_MATCHES = 1000;
export const AUTO_CACHE_MAX_BYTES = 16 * 1024 * 1024; // Auto-cache 1–16 MiB files in background
export const MANUAL_CACHE_MAX_BYTES = 256 * 1024 * 1024; // Cap manual local cache at 256 MiB
export const CACHE_TOTAL_MAX_BYTES = 512 * 1024 * 1024; // Total LRU cache budget
export const FULL_EDIT_MAX_BYTES = 8 * 1024 * 1024; // Degraded full-file edit cap (8 MiB)
export const FULL_SHA_MAX_BYTES = 256 * 1024 * 1024; // Streaming SHA-256 CAS cap
export const MAX_CACHE_WINDOWS = 12; // Per-buffer in-memory LRU window cache
export const REMOTE_STREAM_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB binary chunk via hc exec
export const LARGE_JUMP_DEBOUNCE_MS = 100; // Coalesce rapid Enter/Shift+Enter jumps

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

export function looksLikeTooLargeError(err) {
  const msg = String(err?.message ?? err ?? '').toLowerCase();
  if (!msg) return false;
  return (
    msg.includes('1 mib')
    || msg.includes('1048576')
    || msg.includes('1 mb')
    || msg.includes('too large')
    || msg.includes('exceeds')
    || msg.includes('max size')
    || msg.includes('larger than')
    || msg.includes('超过')
    || (msg.includes('limit') && (msg.includes('byte') || msg.includes('size') || msg.includes('file') || msg.includes('mib') || msg.includes('mb')))
  );
}

/**
 * Parses jump input: "42%", "10M", "10.5MiB", "500K", "1.2G", or raw byte offset "12345".
 * Returns a clamped integer offset in [0, totalSize], or null if invalid.
 */
export function parseJumpOffset(raw, totalSize) {
  const size = Math.max(0, Math.floor(Number(totalSize) || 0));
  const text = String(raw ?? '').trim().toLowerCase().replace(/[\s,_]+/g, '');
  if (!text) return null;

  const pct = /^(\d+(?:\.\d+)?)%$/.exec(text);
  if (pct) {
    const val = Number(pct[1]);
    if (!Number.isFinite(val) || val < 0 || val > 100) return null;
    return Math.min(size, Math.max(0, Math.floor((size * val) / 100)));
  }

  const unit = /^(\d+(?:\.\d+)?)(b|k|kb|kib|m|mb|mib|g|gb|gib)?$/.exec(text);
  if (!unit) return null;
  const num = Number(unit[1]);
  if (!Number.isFinite(num) || num < 0) return null;
  const suffix = unit[2] || 'b';
  let mult = 1;
  if (suffix === 'k' || suffix === 'kb' || suffix === 'kib') mult = 1024;
  else if (suffix === 'm' || suffix === 'mb' || suffix === 'mib') mult = 1024 * 1024;
  else if (suffix === 'g' || suffix === 'gb' || suffix === 'gib') mult = 1024 * 1024 * 1024;
  return Math.min(size, Math.max(0, Math.floor(num * mult)));
}

/**
 * Returns whether a previewed window can be safely edited via byte-range splice.
 */
export function isLargeFragmentEditable(win) {
  if (!win) return false;
  if (win.binary) return false;
  if (!win.strictUtf8) return false;
  if (win.hasTruncatedLine) return false;
  if (win.isRegular === false) return false;
  return Number.isFinite(win.byteStart) && Number.isFinite(win.byteEnd) && win.byteEnd >= win.byteStart;
}

export function isFullEditEligible(size, stat = null) {
  const n = Number(size) || 0;
  if (n <= NORMAL_FILE_LIMIT_BYTES || n > FULL_EDIT_MAX_BYTES) return false;
  if (stat && stat.isRegular === false) return false;
  return true;
}

export function largeWindowCacheKey(byteStart, byteEnd) {
  return `${Math.floor(byteStart)}:${Math.floor(byteEnd)}`;
}

/**
 * Bounded LRU cache of loaded text windows keyed by [byteStart, byteEnd).
 */
export function createWindowCache(limit = MAX_CACHE_WINDOWS) {
  const maxEntries = Math.max(1, Math.floor(Number(limit) || MAX_CACHE_WINDOWS));
  const map = new Map();

  const touch = (key, value) => {
    map.delete(key);
    map.set(key, value);
    return value;
  };

  return {
    get size() { return map.size; },
    get(byteStart, byteEnd) {
      const key = largeWindowCacheKey(byteStart, byteEnd);
      if (!map.has(key)) return null;
      return touch(key, map.get(key));
    },
    set(win) {
      if (!win || !Number.isFinite(win.byteStart) || !Number.isFinite(win.byteEnd)) return;
      const key = largeWindowCacheKey(win.byteStart, win.byteEnd);
      if (map.has(key)) map.delete(key);
      map.set(key, win);
      while (map.size > maxEntries) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    },
    findContaining(byteOffset, margin = 0) {
      const target = Math.floor(Number(byteOffset) || 0);
      // Prefer most recently used covering window.
      const entries = [...map.entries()].reverse();
      for (const [key, win] of entries) {
        const lo = win.byteStart + (win.bof ? 0 : margin);
        const hi = win.byteEnd - (win.eof ? 0 : margin);
        if (target >= lo && target < Math.max(lo + 1, hi)) {
          return touch(key, win);
        }
        if (win.eof && target >= lo && target <= win.byteEnd) {
          return touch(key, win);
        }
      }
      return null;
    },
    findExactRange(byteStart, byteEnd) {
      const entries = [...map.entries()].reverse();
      for (const [key, win] of entries) {
        if (win.byteStart <= byteStart && win.byteEnd >= byteEnd) {
          return touch(key, win);
        }
      }
      return null;
    },
    values() { return [...map.values()]; },
    clear() { map.clear(); },
  };
}

/**
 * Finds the UTF-16 offset in `win.text` corresponding to `targetByteOffset`
 * inside `[win.byteStart, win.byteEnd)` (best-effort when lines were truncated).
 */
export function utf16OffsetForByteOffset(win, targetByteOffset) {
  if (!win || typeof win.text !== 'string' || !win.text.length) return 0;
  const rel = Math.max(0, Math.floor((Number(targetByteOffset) || 0) - win.byteStart));
  if (rel === 0) return 0;
  const text = win.text;
  let bytes = 0;
  let i = 0;
  while (i < text.length && bytes < rel) {
    const cp = text.codePointAt(i);
    const width = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (bytes + width > rel) break;
    bytes += width;
    i += cp > 0xffff ? 2 : 1;
  }
  return Math.min(text.length, i);
}

/**
 * Finds the UTF-16 range covering the line containing `targetByteOffset` inside `win.text`.
 */
export function lineRangeForByteOffset(win, targetByteOffset) {
  if (!win || typeof win.text !== 'string' || !win.text.length) return { start: 0, end: 0 };
  const pos = utf16OffsetForByteOffset(win, targetByteOffset);
  const text = win.text;
  const lineStart = pos === 0 ? 0 : (text.lastIndexOf('\n', pos - 1) + 1);
  const nl = text.indexOf('\n', pos);
  const lineEnd = nl < 0 ? text.length : nl;
  return { start: lineStart, end: Math.max(lineStart, lineEnd) };
}

/**
 * Formats a concise status badge for the current large-file byte window.
 */
export function formatWindowRange(win, totalSize) {
  const size = Math.max(0, Number(totalSize ?? win?.stat?.size) || 0);
  if (!win) return size > 0 ? formatBytes(size) : '大文件';
  const start = Math.max(0, Number(win.byteStart) || 0);
  const end = Math.max(start, Number(win.byteEnd) || 0);
  const pct = size > 0 ? Math.round((end / size) * 100) : 100;
  return `${formatBytes(start)}–${formatBytes(end)} / ${formatBytes(size)} (${Math.min(100, pct)}%)`;
}

// Python 3.6+ read/search kernel (safe for both remote SSH and local execution).
export const LARGE_READ_PY = [
  'import hashlib, json, os, re, shutil, stat, subprocess, sys',
  'op = sys.argv[1]',
  'def stat_info(path):',
  '    st = os.stat(path)',
  '    is_link = os.path.islink(path)',
  '    is_reg = stat.S_ISREG(st.st_mode)',
  '    mtime_ns = getattr(st, "st_mtime_ns", int(st.st_mtime * 1e9))',
  '    sig = "%d:%d:%d" % (st.st_size, mtime_ns, st.st_ino)',
  '    return {"size": st.st_size, "mtimeNs": mtime_ns, "inode": st.st_ino, "mode": stat.S_IMODE(st.st_mode), "isLink": is_link, "isRegular": is_reg, "sig": sig}',
  'def utf8_char_start(data, idx):',
  '    n = len(data)',
  '    while 0 < idx < n and (data[idx] & 0xC0) == 0x80:',
  '        idx -= 1',
  '    return idx',
  'def truncate_utf8(chunk, max_bytes):',
  '    if len(chunk) <= max_bytes:',
  '        return chunk',
  '    cut = max_bytes',
  '    while cut > 0 and (chunk[cut] & 0xC0) == 0x80:',
  '        cut -= 1',
  '    return chunk[:cut]',
  'def read_window(path, offset, length, mode="start", max_line_bytes=4000, pre_stat=None):',
  '    info = pre_stat if pre_stat is not None else stat_info(path)',
  '    if not info["isRegular"]:',
  '        raise ValueError("只能预览普通文件")',
  '    size = info["size"]',
  '    length = max(1024, min(int(length), 2 * 1024 * 1024))',
  '    max_line_bytes = max(256, min(int(max_line_bytes), 32768))',
  '    if size == 0:',
  '        return {"stat": info, "byteStart": 0, "byteEnd": 0, "text": "", "strictUtf8": True, "binary": False, "hasTruncatedLine": False, "truncatedLines": 0, "windowSha": hashlib.sha256(b"").hexdigest(), "bof": True, "eof": True, "crlf": False, "trailingNewline": False}',
  '    offset = max(0, min(size, int(offset)))',
  '    align_back = 8192',
  '    align_fwd = 4096',
  '    if mode == "head":',
  '        raw_start, raw_end = 0, min(size, length)',
  '    elif mode == "tail":',
  '        raw_end = size',
  '        raw_start = max(0, size - length)',
  '    elif mode == "end":',
  '        raw_end = max(0, min(size, offset))',
  '        raw_start = max(0, raw_end - length)',
  '    elif mode == "center":',
  '        half = length // 2',
  '        raw_start = max(0, offset - half)',
  '        raw_end = min(size, raw_start + length)',
  '        if raw_end == size:',
  '            raw_start = max(0, size - length)',
  '    else:',
  '        raw_start = min(offset, max(0, size - 1))',
  '        raw_end = min(size, raw_start + length)',
  '    read_start = max(0, raw_start - align_back) if raw_start > 0 else 0',
  '    read_end = min(size, raw_end + align_fwd) if raw_end < size else size',
  '    with open(path, "rb") as f:',
  '        probe = f.read(min(size, 65536)) if read_start > 0 else b""',
  '        f.seek(read_start)',
  '        buf = f.read(read_end - read_start)',
  '    head_rel = raw_start - read_start',
  '    if raw_start == 0:',
  '        start_rel = 0',
  '    else:',
  '        nl = buf.rfind(b"\\n", 0, head_rel)',
  '        if nl >= 0:',
  '            start_rel = nl + 1',
  '        else:',
  '            start_rel = utf8_char_start(buf, head_rel)',
  '    tail_rel = raw_end - read_start',
  '    if raw_end >= size or (mode == "end" and tail_rel > 0 and buf[tail_rel - 1:tail_rel] == b"\\n"):',
  '        end_rel = tail_rel if raw_end < size else len(buf)',
  '    else:',
  '        nl_fwd = buf.find(b"\\n", tail_rel)',
  '        if nl_fwd >= 0 and nl_fwd - tail_rel <= align_fwd:',
  '            end_rel = nl_fwd + 1',
  '        else:',
  '            nl_back = buf.rfind(b"\\n", start_rel, tail_rel)',
  '            if nl_back >= 0 and nl_back + 1 > start_rel:',
  '                end_rel = nl_back + 1',
  '            else:',
  '                end_rel = tail_rel',
  '                while end_rel > start_rel and end_rel < len(buf) and (buf[end_rel] & 0xC0) == 0x80:',
  '                    end_rel -= 1',
  '    if end_rel < start_rel:',
  '        end_rel = start_rel',
  '    raw = buf[start_rel:end_rel]',
  '    byte_start = read_start + start_rel',
  '    byte_end = read_start + end_rel',
  '    binary = (b"\\0" in raw) or (b"\\0" in probe)',
  '    window_sha = hashlib.sha256(raw).hexdigest()',
  '    if binary:',
  '        return {"stat": info, "byteStart": byte_start, "byteEnd": byte_end, "text": "", "strictUtf8": False, "binary": True, "hasTruncatedLine": False, "truncatedLines": 0, "windowSha": window_sha, "bof": byte_start == 0, "eof": byte_end >= size, "crlf": False, "trailingNewline": False}',
  '    strict_utf8 = True',
  '    try:',
  '        decoded = raw.decode("utf-8")',
  '    except UnicodeDecodeError:',
  '        strict_utf8 = False',
  '        decoded = raw.decode("utf-8", errors="replace")',
  '    has_truncated = False',
  '    truncated_lines = 0',
  '    if max_line_bytes > 0:',
  '        out_parts = []',
  '        for line_b in raw.splitlines(True):',
  '            if line_b.endswith(b"\\r\\n"):',
  '                body, ending = line_b[:-2], "\\r\\n"',
  '            elif line_b.endswith(b"\\n"):',
  '                body, ending = line_b[:-1], "\\n"',
  '            else:',
  '                body, ending = line_b, ""',
  '            if len(body) > max_line_bytes:',
  '                has_truncated = True',
  '                truncated_lines += 1',
  '                shown = truncate_utf8(body, max_line_bytes).decode("utf-8", errors="replace")',
  '                out_parts.append(shown + " … [行过长，已截断]" + ending)',
  '            else:',
  '                out_parts.append(line_b.decode("utf-8", errors="replace"))',
  '        if has_truncated:',
  '            decoded = "".join(out_parts)',
  '    crlf = b"\\r\\n" in raw',
  '    trailing_nl = raw.endswith(b"\\n")',
  '    return {"stat": info, "byteStart": byte_start, "byteEnd": byte_end, "text": decoded, "strictUtf8": strict_utf8, "binary": False, "hasTruncatedLine": has_truncated, "truncatedLines": truncated_lines, "windowSha": window_sha, "bof": byte_start == 0, "eof": byte_end >= size, "crlf": crlf, "trailingNewline": trailing_nl}',
  'def search_with_rg(rg_bin, req, info):',
  '    path = req["path"]',
  '    query = req["query"]',
  '    max_matches = max(1, min(int(req.get("maxMatches", 1000)), 5000))',
  '    max_line = max(256, min(int(req.get("maxLineBytes", 4000)), 32768))',
  '    args = [rg_bin, "--no-config", "--color", "never", "--no-heading", "--no-filename", "--line-number", "--byte-offset", "--max-columns", str(min(2000, max_line)), "--max-count", str(max_matches)]',
  '    if not req.get("regex"):',
  '        args.append("--fixed-strings")',
  '    if req.get("wholeWord"):',
  '        args.append("--word-regexp")',
  '    args.append("--case-sensitive" if req.get("caseSensitive") else "--ignore-case")',
  '    args.extend(["--", query, path])',
  '    res = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=25)',
  '    if res.returncode == 2:',
  '        err = res.stderr.decode("utf-8", errors="replace").strip() or "rg 搜索失败"',
  '        # Retry without --no-config for older rg releases',
  '        if "no-config" in err:',
  '            args.remove("--no-config")',
  '            res = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=25)',
  '            if res.returncode == 2:',
  '                raise ValueError(res.stderr.decode("utf-8", errors="replace").strip() or "rg 搜索失败")',
  '        else:',
  '            raise ValueError(err)',
  '    matches = []',
  '    truncated = False',
  '    for raw_line in res.stdout.splitlines():',
  '        if len(matches) >= max_matches:',
  '            truncated = True',
  '            break',
  '        m = re.match(rb"^(\\d+):(\\d+):(.*)$", raw_line)',
  '        if not m:',
  '            continue',
  '        line_no = int(m.group(1))',
  '        byte_off = int(m.group(2))',
  '        snippet_b = m.group(3)',
  '        omitted = snippet_b.startswith(b"[Omitted long ")',
  '        if len(snippet_b) > 240:',
  '            snippet_b = truncate_utf8(snippet_b, 240)',
  '        matches.append({"line": line_no, "byteOffset": byte_off, "snippet": snippet_b.decode("utf-8", errors="replace"), "omitted": omitted})',
  '    if len(matches) >= max_matches:',
  '        truncated = True',
  '    return matches, truncated, "rg"',
  'def search_with_python(req, info):',
  '    path = req["path"]',
  '    query = req["query"]',
  '    max_matches = max(1, min(int(req.get("maxMatches", 1000)), 5000))',
  '    flags = 0 if req.get("caseSensitive") else re.IGNORECASE',
  '    pattern_text = query if req.get("regex") else re.escape(query)',
  '    if req.get("wholeWord"):',
  '        pattern_text = r"(?<!\\w)(?:" + pattern_text + r")(?!\\w)"',
  '    pat = re.compile(pattern_text.encode("utf-8"), flags)',
  '    matches = []',
  '    truncated = False',
  '    byte_off = 0',
  '    line_no = 0',
  '    with open(path, "rb") as f:',
  '        for raw_line in f:',
  '            line_no += 1',
  '            if pat.search(raw_line):',
  '                if len(matches) >= max_matches:',
  '                    truncated = True',
  '                    break',
  '                body = raw_line.rstrip(b"\\r\\n")',
  '                omitted = len(body) > 2000',
  '                if len(body) > 240:',
  '                    body = truncate_utf8(body, 240)',
  '                matches.append({"line": line_no, "byteOffset": byte_off, "snippet": body.decode("utf-8", errors="replace"), "omitted": omitted})',
  '            byte_off += len(raw_line)',
  '    return matches, truncated, "python"',
  'try:',
  '    if op == "stat":',
  '        print(json.dumps(stat_info(sys.argv[2]), ensure_ascii=True))',
  '    elif op == "window":',
  '        req = json.loads(sys.argv[2])',
  '        out = read_window(req["path"], req.get("offset", 0), req.get("length", 262144), req.get("mode", "start"), req.get("maxLineBytes", 4000))',
  '        print(json.dumps(out, ensure_ascii=True))',
  '    elif op == "search":',
  '        req = json.loads(sys.argv[2])',
  '        info = stat_info(req["path"])',
  '        if not info["isRegular"]:',
  '            raise ValueError("只能搜索普通文件")',
  '        query = req.get("query", "")',
  '        if not query:',
  '            print(json.dumps({"stat": info, "matches": [], "truncated": False, "windows": [], "engine": "none"}, ensure_ascii=True))',
  '            sys.exit(0)',
  '        rg_bin = shutil.which("rg")',
  '        if rg_bin:',
  '            matches, truncated, engine = search_with_rg(rg_bin, req, info)',
  '        else:',
  '            matches, truncated, engine = search_with_python(req, info)',
  '        prefetch_count = max(0, min(int(req.get("prefetchCount", 6)), 12))',
  '        prefetch_bytes = max(8192, min(int(req.get("prefetchBytes", 65536)), 131072))',
  '        total_cap = max(0, min(int(req.get("prefetchTotalMaxBytes", 1048576)), 2 * 1024 * 1024))',
  '        max_line = max(256, min(int(req.get("maxLineBytes", 4000)), 32768))',
  '        windows = []',
  '        covered = []',
  '        total_bytes = 0',
  '        for hit in matches:',
  '            if len(windows) >= prefetch_count:',
  '                break',
  '            off = hit["byteOffset"]',
  '            if any(lo <= off < hi for (lo, hi) in covered):',
  '                continue',
  '            w = read_window(req["path"], off, prefetch_bytes, "center", max_line, pre_stat=info)',
  '            wlen = w["byteEnd"] - w["byteStart"]',
  '            if windows and total_bytes + wlen > total_cap:',
  '                break',
  '            windows.append(w)',
  '            covered.append((w["byteStart"], w["byteEnd"]))',
  '            total_bytes += wlen',
  '        print(json.dumps({"stat": info, "matches": matches, "truncated": truncated, "windows": windows, "engine": engine}, ensure_ascii=True))',
  '    else:',
  '        raise ValueError("未知操作: " + op)',
  'except Exception as err:',
  '    print(json.dumps({"error": str(err)}, ensure_ascii=True))',
  '    sys.exit(2)',
].join('\n');

// Python 3.6+ atomic splice + streaming SHA-256 CAS write kernel.
// Reads raw payload bytes from stdin (zero base64 expansion or argv limits).
export const LARGE_WRITE_PY = [
  'import fcntl, hashlib, json, os, stat, sys, tempfile',
  'op = sys.argv[1]',
  'def real_target(p):',
  '    return os.path.realpath(p) if os.path.islink(p) else p',
  'def stat_info(path):',
  '    st = os.stat(path)',
  '    mtime_ns = getattr(st, "st_mtime_ns", int(st.st_mtime * 1e9))',
  '    return {"size": st.st_size, "mtimeNs": mtime_ns, "inode": st.st_ino, "mode": stat.S_IMODE(st.st_mode), "isLink": os.path.islink(path), "isRegular": stat.S_ISREG(st.st_mode), "sig": "%d:%d:%d" % (st.st_size, mtime_ns, st.st_ino)}',
  'def stream_sha256(path, start=0, length=None):',
  '    h = hashlib.sha256()',
  '    rem = length',
  '    with open(path, "rb") as f:',
  '        if start:',
  '            f.seek(start)',
  '        while rem is None or rem > 0:',
  '            want = 1048576 if rem is None else min(1048576, rem)',
  '            chunk = f.read(want)',
  '            if not chunk:',
  '                break',
  '            h.update(chunk)',
  '            if rem is not None:',
  '                rem -= len(chunk)',
  '    return h.hexdigest()',
  'def check_free_space(parent, need_bytes):',
  '    sv = os.statvfs(parent)',
  '    avail = sv.f_bavail * sv.f_frsize',
  '    if avail < need_bytes:',
  '        raise ValueError("磁盘空间不足（需要 %d 字节，可用 %d 字节）" % (need_bytes, avail))',
  'def copy_range(src_f, dst_f, start, end):',
  '    src_f.seek(start)',
  '    rem = max(0, end - start)',
  '    while rem > 0:',
  '        chunk = src_f.read(min(1048576, rem))',
  '        if not chunk:',
  '            break',
  '        dst_f.write(chunk)',
  '        rem -= len(chunk)',
  'def conflict(msg):',
  '    print(json.dumps({"error": msg, "code": "CONFLICT"}, ensure_ascii=True))',
  '    sys.exit(3)',
  'try:',
  '    if op == "hash":',
  '        path = sys.argv[2]',
  '        target = real_target(path)',
  '        info = stat_info(target)',
  '        if not info["isRegular"]: raise ValueError("只能校验普通文件")',
  '        print(json.dumps({"stat": info, "sha": stream_sha256(target)}, ensure_ascii=True))',
  '    elif op == "splice":',
  '        meta = json.loads(sys.argv[2])',
  '        path = meta["path"]',
  '        target = real_target(path)',
  '        parent = os.path.dirname(target) or "."',
  '        new_bytes = sys.stdin.buffer.read()',
  '        new_bytes.decode("utf-8")',
  '        if b"\\0" in new_bytes:',
  '            raise ValueError("不能写入包含空字节的二进制内容")',
  '        byte_start = int(meta["byteStart"])',
  '        byte_end = int(meta["byteEnd"])',
  '        if byte_start < 0 or byte_end < byte_start:',
  '            raise ValueError("无效的字节区间")',
  '        lock = os.open(parent, os.O_RDONLY)',
  '        try:',
  '            fcntl.flock(lock, fcntl.LOCK_EX)',
  '            if not os.path.exists(target):',
  '                conflict("文件已被外部删除")',
  '            info = stat_info(target)',
  '            if not info["isRegular"]:',
  '                raise ValueError("只能编辑普通文件")',
  '            cur_size = info["size"]',
  '            exp_size = meta.get("expectedSize")',
  '            if exp_size is not None and cur_size != int(exp_size):',
  '                conflict("文件大小已被外部修改")',
  '            if byte_end > cur_size:',
  '                conflict("目标字节区间已超出当前文件长度")',
  '            exp_file_sha = meta.get("expectedFileSha") or ""',
  '            exp_sig = meta.get("expectedSig") or ""',
  '            exp_win_sha = meta.get("expectedWindowSha") or ""',
  '            if exp_file_sha:',
  '                if stream_sha256(target) != exp_file_sha:',
  '                    conflict("文件内容已被外部修改")',
  '            else:',
  '                if exp_sig and info["sig"] != exp_sig:',
  '                    conflict("文件已被外部修改")',
  '                if exp_win_sha and stream_sha256(target, byte_start, byte_end - byte_start) != exp_win_sha:',
  '                    conflict("当前片段已被外部修改")',
  '            new_size = byte_start + len(new_bytes) + (cur_size - byte_end)',
  '            check_free_space(parent, new_size + 4 * 1024 * 1024)',
  '            fd, tmp = tempfile.mkstemp(prefix=".herdr-save-", dir=parent)',
  '            try:',
  '                with open(target, "rb") as src_f, os.fdopen(fd, "wb") as dst_f:',
  '                    copy_range(src_f, dst_f, 0, byte_start)',
  '                    dst_f.write(new_bytes)',
  '                    copy_range(src_f, dst_f, byte_end, cur_size)',
  '                    dst_f.flush()',
  '                    os.fsync(dst_f.fileno())',
  '                os.chmod(tmp, info["mode"])',
  '                os.replace(tmp, target)',
  '            except BaseException:',
  '                if os.path.exists(tmp):',
  '                    try: os.unlink(tmp)',
  '                    except OSError: pass',
  '                raise',
  '            after = stat_info(target)',
  '            new_win_sha = hashlib.sha256(new_bytes).hexdigest()',
  '            new_file_sha = stream_sha256(target) if meta.get("returnFileSha") else ""',
  '            print(json.dumps({"ok": True, "stat": after, "byteStart": byte_start, "byteEnd": byte_start + len(new_bytes), "windowSha": new_win_sha, "fileSha": new_file_sha}, ensure_ascii=True))',
  '        finally:',
  '            os.close(lock)',
  '    elif op == "stream_begin":',
  '        meta = json.loads(sys.argv[2])',
  '        target = real_target(meta["path"])',
  '        parent = os.path.dirname(target) or "."',
  '        info = stat_info(target)',
  '        if not info["isRegular"]: raise ValueError("只能编辑普通文件")',
  '        exp_sha = meta.get("expectedSha") or ""',
  '        if exp_sha and stream_sha256(target) != exp_sha:',
  '            conflict("文件已被外部修改")',
  '        check_free_space(parent, int(meta.get("newSize", info["size"])) + 4 * 1024 * 1024)',
  '        data = sys.stdin.buffer.read()',
  '        fd, tmp = tempfile.mkstemp(prefix=".herdr-save-", dir=parent)',
  '        try:',
  '            with os.fdopen(fd, "wb") as f:',
  '                f.write(data)',
  '        except BaseException:',
  '            try: os.unlink(tmp)',
  '            except OSError: pass',
  '            raise',
  '        print(json.dumps({"tmp": tmp}, ensure_ascii=True))',
  '    elif op == "stream_append":',
  '        tmp = sys.argv[2]',
  '        data = sys.stdin.buffer.read()',
  '        with open(tmp, "ab") as f:',
  '            f.write(data)',
  '        print(json.dumps({"ok": True, "written": len(data)}, ensure_ascii=True))',
  '    elif op == "stream_commit":',
  '        meta = json.loads(sys.argv[2])',
  '        target = real_target(meta["path"])',
  '        tmp = meta["tmp"]',
  '        parent = os.path.dirname(target) or "."',
  '        exp_sha = meta.get("expectedSha") or ""',
  '        lock = os.open(parent, os.O_RDONLY)',
  '        try:',
  '            fcntl.flock(lock, fcntl.LOCK_EX)',
  '            if not os.path.exists(target):',
  '                conflict("文件已被外部删除")',
  '            info = stat_info(target)',
  '            if not info["isRegular"]: raise ValueError("只能编辑普通文件")',
  '            if exp_sha and stream_sha256(target) != exp_sha:',
  '                conflict("文件已被外部修改")',
  '            if os.path.islink(tmp) or not stat.S_ISREG(os.lstat(tmp).st_mode):',
  '                raise ValueError("临时文件类型异常")',
  '            with open(tmp, "rb") as f:',
  '                while True:',
  '                    chk = f.read(1048576)',
  '                    if not chk: break',
  '                    if b"\\0" in chk: raise ValueError("不能写入包含空字节的二进制内容")',
  '                os.fsync(f.fileno())',
  '            os.chmod(tmp, info["mode"])',
  '            os.replace(tmp, target)',
  '            after = stat_info(target)',
  '            print(json.dumps({"ok": True, "stat": after, "sha": stream_sha256(target)}, ensure_ascii=True))',
  '        except BaseException:',
  '            if os.path.exists(tmp):',
  '                try: os.unlink(tmp)',
  '                except OSError: pass',
  '            raise',
  '        finally:',
  '            os.close(lock)',
  '    elif op == "stream_abort":',
  '        tmp = sys.argv[2]',
  '        if os.path.exists(tmp):',
  '            try: os.unlink(tmp)',
  '            except OSError: pass',
  '        print(json.dumps({"ok": True}, ensure_ascii=True))',
  '    else:',
  '        raise ValueError("未知操作: " + op)',
  'except SystemExit:',
  '    raise',
  'except Exception as err:',
  '    print(json.dumps({"error": str(err)}, ensure_ascii=True))',
  '    sys.exit(2)',
].join('\n');

const REMOTE_READ_CHUNK_PY = [
  'import sys',
  'path, off, length = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])',
  'with open(path, "rb") as f:',
  '    f.seek(off)',
  '    sys.stdout.buffer.write(f.read(length))',
].join('\n');

// Local Python 3.6+ bridge for binary streaming via `hc exec -i` and private
// 0700/0600 LRU read-through cache in /tmp/herdr-large-preview-<uid>/.
export const LOCAL_LARGE_BRIDGE_PY = [
  'import hashlib, json, os, pathlib, shutil, subprocess, sys, tempfile, time',
  'op = sys.argv[1]',
  'CACHE_TOTAL_MAX = ' + String(CACHE_TOTAL_MAX_BYTES),
  'STREAM_CHUNK = ' + String(REMOTE_STREAM_CHUNK_BYTES),
  'READ_CHUNK_PY = ' + JSON.stringify(REMOTE_READ_CHUNK_PY),
  'LARGE_WRITE_PY = ' + JSON.stringify(LARGE_WRITE_PY),
  'def find_hc():',
  '    found = shutil.which("hc")',
  '    if found: return found',
  '    home = pathlib.Path.home()',
  '    for p in (home / ".local/bin/hc", home / ".herdr/bin/hc", pathlib.Path("/opt/homebrew/bin/hc"), pathlib.Path("/usr/local/bin/hc")):',
  '        if p.is_file() and os.access(p, os.X_OK): return str(p)',
  '    raise RuntimeError("本机未找到 hc 命令")',
  'def cache_dir():',
  '    uid = os.getuid() if hasattr(os, "getuid") else 0',
  '    base = os.path.join("/tmp", "herdr-large-preview-%d" % uid)',
  '    if os.path.islink(base):',
  '        raise RuntimeError("缓存目录不能是软链接")',
  '    os.makedirs(base, mode=0o700, exist_ok=True)',
  '    st = os.lstat(base)',
  '    if hasattr(os, "getuid") and st.st_uid != uid:',
  '        raise RuntimeError("缓存目录归属不匹配")',
  '    try: os.chmod(base, 0o700)',
  '    except OSError: pass',
  '    return base',
  'def cache_path(machine, remote_path, sig):',
  '    raw = ("%s\\0%s\\0%s" % (machine or "", remote_path, sig)).encode("utf-8")',
  '    return os.path.join(cache_dir(), hashlib.sha256(raw).hexdigest() + ".cache")',
  'def prune_cache(keep_path=None):',
  '    d = cache_dir()',
  '    items = []',
  '    now = time.time()',
  '    total = 0',
  '    for name in os.listdir(d):',
  '        p = os.path.join(d, name)',
  '        if p == keep_path or os.path.islink(p): continue',
  '        try:',
  '            st = os.stat(p)',
  '            if (name.endswith(".part") or name.endswith(".tmp")) and now - st.st_mtime > 3600:',
  '                os.unlink(p)',
  '                continue',
  '            if name.endswith(".cache"):',
  '                items.append((st.st_atime, st.st_mtime, st.st_size, p))',
  '                total += st.st_size',
  '        except OSError: continue',
  '    items.sort(key=lambda x: (x[1], x[0]))',
  '    keep_size = os.path.getsize(keep_path) if keep_path and os.path.exists(keep_path) else 0',
  '    while items and total + keep_size > CACHE_TOTAL_MAX:',
  '        _, _, sz, p = items.pop(0)',
  '        try:',
  '            os.unlink(p)',
  '            total -= sz',
  '        except OSError: pass',
  'def run_hc_stdin(machine, args, stdin_bytes, timeout=120):',
  '    hc_bin = find_hc()',
  '    cmd = [hc_bin, "exec", "--on", machine, "--timeout", str(timeout), "-i", "--"] + args',
  '    return subprocess.run(cmd, input=stdin_bytes, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout + 15)',
  'def parse_write_res(res):',
  '    out = (res.stdout or b"").decode("utf-8", errors="replace").strip()',
  '    err = (res.stderr or b"").decode("utf-8", errors="replace").strip()',
  '    data = None',
  '    if out:',
  '        try: data = json.loads(out.splitlines()[-1])',
  '        except Exception: data = None',
  '    return res.returncode, data, out, err',
  'try:',
  '    if op == "cache_lookup":',
  '        meta = json.loads(sys.argv[2])',
  '        p = cache_path(meta["machine"], meta["path"], meta["sig"])',
  '        if os.path.isfile(p) and not os.path.islink(p):',
  '            os.utime(p, None)',
  '            print(json.dumps({"hit": True, "localPath": p, "size": os.path.getsize(p)}, ensure_ascii=True))',
  '        else:',
  '            print(json.dumps({"hit": False}, ensure_ascii=True))',
  '    elif op == "cache_prepare":',
  '        d = cache_dir()',
  '        fd, part = tempfile.mkstemp(prefix=".dl-", suffix=".part", dir=d)',
  '        os.close(fd)',
  '        os.chmod(part, 0o600)',
  '        print(json.dumps({"part": part}, ensure_ascii=True))',
  '    elif op == "cache_chunk":',
  '        meta = json.loads(sys.argv[2])',
  '        hc_bin = find_hc()',
  '        off = int(meta["offset"])',
  '        length = int(meta["length"])',
  '        cmd = [hc_bin, "exec", "--on", meta["machine"], "--timeout", "120", "--", "python3", "-S", "-c", READ_CHUNK_PY, meta["path"], str(off), str(length)]',
  '        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=130)',
  '        if res.returncode != 0:',
  '            raise RuntimeError((res.stderr or b"").decode("utf-8", errors="replace").strip() or ("hc exec exit %d" % res.returncode))',
  '        flags = os.O_WRONLY | os.O_CREAT | (os.O_TRUNC if off == 0 else os.O_APPEND)',
  '        fd = os.open(meta["part"], flags, 0o600)',
  '        with os.fdopen(fd, "wb") as f:',
  '            f.write(res.stdout)',
  '        print(json.dumps({"written": len(res.stdout), "eof": len(res.stdout) < length}, ensure_ascii=True))',
  '    elif op == "cache_commit":',
  '        meta = json.loads(sys.argv[2])',
  '        dest = cache_path(meta["machine"], meta["path"], meta["sig"])',
  '        os.chmod(meta["part"], 0o600)',
  '        os.replace(meta["part"], dest)',
  '        prune_cache(dest)',
  '        print(json.dumps({"localPath": dest, "size": os.path.getsize(dest)}, ensure_ascii=True))',
  '    elif op == "cache_abort":',
  '        p = sys.argv[2]',
  '        if p and os.path.exists(p):',
  '            try: os.unlink(p)',
  '            except OSError: pass',
  '        print(json.dumps({"ok": True}, ensure_ascii=True))',
  '    elif op == "cache_drop":',
  '        p = sys.argv[2]',
  '        if p and os.path.dirname(os.path.realpath(p)) == os.path.realpath(cache_dir()) and os.path.exists(p):',
  '            try: os.unlink(p)',
  '            except OSError: pass',
  '        print(json.dumps({"ok": True}, ensure_ascii=True))',
  '    elif op == "stage_save":',
  '        d = cache_dir()',
  '        fd, stage = tempfile.mkstemp(prefix=".save-", suffix=".tmp", dir=d)',
  '        os.close(fd)',
  '        os.chmod(stage, 0o600)',
  '        print(json.dumps({"stage": stage}, ensure_ascii=True))',
  '    elif op == "remote_splice":',
  '        meta = json.loads(sys.argv[2])',
  '        stage = meta["stage"]',
  '        with open(stage, "rb") as f:',
  '            payload = f.read()',
  '        try:',
  '            res = run_hc_stdin(meta["machine"], ["python3", "-S", "-c", LARGE_WRITE_PY, "splice", json.dumps(meta["splice"], ensure_ascii=True)], payload, timeout=120)',
  '        finally:',
  '            if os.path.exists(stage):',
  '                try: os.unlink(stage)',
  '                except OSError: pass',
  '        code, data, out, err = parse_write_res(res)',
  '        if data is not None:',
  '            print(json.dumps(data, ensure_ascii=True))',
  '            sys.exit(0 if code == 0 else code)',
  '        raise RuntimeError(err or out or ("远端片段保存失败 (exit %d)" % code))',
  '    elif op == "local_splice":',
  '        meta = json.loads(sys.argv[2])',
  '        stage = meta["stage"]',
  '        with open(stage, "rb") as f:',
  '            payload = f.read()',
  '        try:',
  '            res = subprocess.run([sys.executable, "-S", "-c", LARGE_WRITE_PY, "splice", json.dumps(meta["splice"], ensure_ascii=True)], input=payload, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)',
  '        finally:',
  '            if os.path.exists(stage):',
  '                try: os.unlink(stage)',
  '                except OSError: pass',
  '        code, data, out, err = parse_write_res(res)',
  '        if data is not None:',
  '            print(json.dumps(data, ensure_ascii=True))',
  '            sys.exit(0 if code == 0 else code)',
  '        raise RuntimeError(err or out or ("本地片段保存失败 (exit %d)" % code))',
  '    elif op == "remote_replace":',
  '        meta = json.loads(sys.argv[2])',
  '        stage = meta["stage"]',
  '        new_size = os.path.getsize(stage)',
  '        machine = meta["machine"]',
  '        tmp_remote = None',
  '        try:',
  '            with open(stage, "rb") as f:',
  '                first = f.read(STREAM_CHUNK)',
  '                begin_meta = {"path": meta["path"], "expectedSha": meta.get("expectedSha", ""), "newSize": new_size}',
  '                res = run_hc_stdin(machine, ["python3", "-S", "-c", LARGE_WRITE_PY, "stream_begin", json.dumps(begin_meta, ensure_ascii=True)], first, timeout=120)',
  '                code, data, out, err = parse_write_res(res)',
  '                if code != 0 or not data or not data.get("tmp"):',
  '                    print(json.dumps(data or {"error": err or out or "远端写入初始化失败"}, ensure_ascii=True))',
  '                    sys.exit(code if code != 0 else 2)',
  '                tmp_remote = data["tmp"]',
  '                while True:',
  '                    chunk = f.read(STREAM_CHUNK)',
  '                    if not chunk: break',
  '                    ares = run_hc_stdin(machine, ["python3", "-S", "-c", LARGE_WRITE_PY, "stream_append", tmp_remote], chunk, timeout=120)',
  '                    acode, adata, aout, aerr = parse_write_res(ares)',
  '                    if acode != 0:',
  '                        print(json.dumps(adata or {"error": aerr or aout or "远端分片写入失败"}, ensure_ascii=True))',
  '                        sys.exit(acode)',
  '                commit_meta = {"path": meta["path"], "tmp": tmp_remote, "expectedSha": meta.get("expectedSha", "")}',
  '                cres = run_hc_stdin(machine, ["python3", "-S", "-c", LARGE_WRITE_PY, "stream_commit", json.dumps(commit_meta, ensure_ascii=True)], b"", timeout=120)',
  '                tmp_remote = None',
  '                ccode, cdata, cout, cerr = parse_write_res(cres)',
  '                print(json.dumps(cdata or {"error": cerr or cout or "远端提交失败"}, ensure_ascii=True))',
  '                sys.exit(ccode)',
  '        finally:',
  '            if tmp_remote:',
  '                try: run_hc_stdin(machine, ["python3", "-S", "-c", LARGE_WRITE_PY, "stream_abort", tmp_remote], b"", timeout=30)',
  '                except Exception: pass',
  '            if os.path.exists(stage):',
  '                try: os.unlink(stage)',
  '                except OSError: pass',
  '    elif op == "local_replace":',
  '        meta = json.loads(sys.argv[2])',
  '        stage = meta["stage"]',
  '        try:',
  '            with open(stage, "rb") as f:',
  '                first = f.read(STREAM_CHUNK)',
  '                begin_meta = {"path": meta["path"], "expectedSha": meta.get("expectedSha", ""), "newSize": os.path.getsize(stage)}',
  '                res = subprocess.run([sys.executable, "-S", "-c", LARGE_WRITE_PY, "stream_begin", json.dumps(begin_meta, ensure_ascii=True)], input=first, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)',
  '                code, data, out, err = parse_write_res(res)',
  '                if code != 0 or not data or not data.get("tmp"):',
  '                    print(json.dumps(data or {"error": err or out or "本地写入初始化失败"}, ensure_ascii=True))',
  '                    sys.exit(code if code != 0 else 2)',
  '                tmp_local = data["tmp"]',
  '                try:',
  '                    while True:',
  '                        chunk = f.read(STREAM_CHUNK)',
  '                        if not chunk: break',
  '                        ares = subprocess.run([sys.executable, "-S", "-c", LARGE_WRITE_PY, "stream_append", tmp_local], input=chunk, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)',
  '                        acode, adata, aout, aerr = parse_write_res(ares)',
  '                        if acode != 0:',
  '                            print(json.dumps(adata or {"error": aerr or aout or "本地分片写入失败"}, ensure_ascii=True))',
  '                            sys.exit(acode)',
  '                    commit_meta = {"path": meta["path"], "tmp": tmp_local, "expectedSha": meta.get("expectedSha", "")}',
  '                    cres = subprocess.run([sys.executable, "-S", "-c", LARGE_WRITE_PY, "stream_commit", json.dumps(commit_meta, ensure_ascii=True)], input=b"", stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)',
  '                    tmp_local = None',
  '                    ccode, cdata, cout, cerr = parse_write_res(cres)',
  '                    print(json.dumps(cdata or {"error": cerr or cout or "本地提交失败"}, ensure_ascii=True))',
  '                    sys.exit(ccode)',
  '                finally:',
  '                    if tmp_local:',
  '                        subprocess.run([sys.executable, "-S", "-c", LARGE_WRITE_PY, "stream_abort", tmp_local], stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)',
  '        finally:',
  '            if os.path.exists(stage):',
  '                try: os.unlink(stage)',
  '                except OSError: pass',
  '    else:',
  '        raise ValueError("未知操作: " + op)',
  'except SystemExit:',
  '    raise',
  'except Exception as err:',
  '    print(json.dumps({"error": str(err)}, ensure_ascii=True))',
  '    sys.exit(2)',
].join('\n');

function parseJsonResponse(res, fallbackMsg) {
  const lines = String(res?.stdout ?? '').trim().split(/\r?\n/).filter(Boolean);
  let data = null;
  if (lines.length) {
    try { data = JSON.parse(lines[lines.length - 1]); } catch { data = null; }
  }
  if (!res || res.code !== 0) {
    const err = new Error(data?.error || (res?.stderr || res?.stdout || fallbackMsg || `exit ${res?.code}`).trim());
    if (res?.code === 3 || data?.code === 'CONFLICT') err.code = 'CONFLICT';
    throw err;
  }
  if (!data || data.error) {
    const err = new Error(data?.error || fallbackMsg || '响应解析失败');
    if (data?.code === 'CONFLICT') err.code = 'CONFLICT';
    throw err;
  }
  return data;
}

export async function readLargeFileStat({ path, on = null, exec, timeout = 10000 }) {
  const res = await exec('python3', ['-S', '-c', LARGE_READ_PY, 'stat', path], { on, timeout });
  return parseJsonResponse(res, '获取文件信息失败');
}

export async function readLargeFileWindow({
  path,
  on = null,
  localPath = null,
  offset = 0,
  length = LARGE_WINDOW_BYTES,
  mode = 'start',
  maxLineBytes = MAX_LARGE_LINE_BYTES,
  exec,
  timeout = 20000,
}) {
  const targetPath = localPath || path;
  const targetOn = localPath ? null : on;
  const payload = JSON.stringify({ path: targetPath, offset, length, mode, maxLineBytes });
  const res = await exec('python3', ['-S', '-c', LARGE_READ_PY, 'window', payload], { on: targetOn, timeout });
  return parseJsonResponse(res, '读取大文件窗口失败');
}

export async function searchLargeFile({
  path,
  on = null,
  localPath = null,
  query,
  caseSensitive = false,
  wholeWord = false,
  regex = false,
  maxMatches = MAX_LARGE_SEARCH_MATCHES,
  prefetchCount = PREFETCH_MATCH_WINDOWS,
  prefetchBytes = PREFETCH_WINDOW_BYTES,
  prefetchTotalMaxBytes = PREFETCH_TOTAL_MAX_BYTES,
  maxLineBytes = MAX_LARGE_LINE_BYTES,
  exec,
  timeout = 30000,
}) {
  const targetPath = localPath || path;
  const targetOn = localPath ? null : on;
  const payload = JSON.stringify({
    path: targetPath,
    query,
    caseSensitive: Boolean(caseSensitive),
    wholeWord: Boolean(wholeWord),
    regex: Boolean(regex),
    maxMatches,
    prefetchCount: localPath ? 0 : prefetchCount,
    prefetchBytes,
    prefetchTotalMaxBytes,
    maxLineBytes,
  });
  const res = await exec('python3', ['-S', '-c', LARGE_READ_PY, 'search', payload], { on: targetOn, timeout });
  return parseJsonResponse(res, '大文件搜索失败');
}

export async function lookupLargeCache({ machine, path, sig, exec }) {
  const payload = JSON.stringify({ machine: machine || '', path, sig });
  const res = await exec('python3', ['-S', '-c', LOCAL_LARGE_BRIDGE_PY, 'cache_lookup', payload], { timeout: 5000 });
  return parseJsonResponse(res, '查询本地缓存失败');
}

export async function downloadLargeToCache({
  machine,
  path,
  sig,
  expectedSize,
  exec,
  onProgress,
  isCancelled,
}) {
  const prep = parseJsonResponse(
    await exec('python3', ['-S', '-c', LOCAL_LARGE_BRIDGE_PY, 'cache_prepare'], { timeout: 5000 }),
    '创建本地缓存文件失败',
  );
  const part = prep.part;
  let offset = 0;
  try {
    for (;;) {
      if (isCancelled?.()) {
        await exec('python3', ['-S', '-c', LOCAL_LARGE_BRIDGE_PY, 'cache_abort', part], { timeout: 5000 }).catch(() => null);
        return { cancelled: true };
      }
      const chunkPayload = JSON.stringify({ machine, path, part, offset, length: REMOTE_STREAM_CHUNK_BYTES });
      const res = await exec('python3', ['-S', '-c', LOCAL_LARGE_BRIDGE_PY, 'cache_chunk', chunkPayload], { timeout: 140000 });
      const data = parseJsonResponse(res, '下载缓存分片失败');
      offset += Number(data.written) || 0;
      onProgress?.({ done: offset, total: expectedSize });
      if (data.eof || (expectedSize > 0 && offset >= expectedSize)) break;
      if (!data.written) break;
    }
    if (isCancelled?.()) {
      await exec('python3', ['-S', '-c', LOCAL_LARGE_BRIDGE_PY, 'cache_abort', part], { timeout: 5000 }).catch(() => null);
      return { cancelled: true };
    }
    const commitPayload = JSON.stringify({ machine, path, sig, part });
    const committed = parseJsonResponse(
      await exec('python3', ['-S', '-c', LOCAL_LARGE_BRIDGE_PY, 'cache_commit', commitPayload], { timeout: 15000 }),
      '提交本地缓存失败',
    );
    return { cancelled: false, localPath: committed.localPath, size: committed.size };
  } catch (err) {
    await exec('python3', ['-S', '-c', LOCAL_LARGE_BRIDGE_PY, 'cache_abort', part], { timeout: 5000 }).catch(() => null);
    throw err;
  }
}

export async function dropLargeCacheFile({ localPath, exec }) {
  if (!localPath) return;
  await exec('python3', ['-S', '-c', LOCAL_LARGE_BRIDGE_PY, 'cache_drop', localPath], { timeout: 5000 }).catch(() => null);
}

export async function computeLargeFileSha({ path, on = null, exec, timeout = 30000 }) {
  const res = await exec('python3', ['-S', '-c', LARGE_WRITE_PY, 'hash', path], { on, timeout });
  return parseJsonResponse(res, '计算文件校验和失败');
}

export async function saveLargeFragment({
  path,
  on = null,
  byteStart,
  byteEnd,
  text,
  expectedSize,
  expectedSig,
  expectedWindowSha,
  expectedFileSha = '',
  returnFileSha = false,
  exec,
  writeFile,
}) {
  const staged = parseJsonResponse(
    await exec('python3', ['-S', '-c', LOCAL_LARGE_BRIDGE_PY, 'stage_save'], { timeout: 5000 }),
    '创建临时保存文件失败',
  );
  const stage = staged.stage;
  try {
    await writeFile(stage, text);
  } catch (err) {
    await exec('python3', ['-S', '-c', LOCAL_LARGE_BRIDGE_PY, 'cache_drop', stage], { timeout: 5000 }).catch(() => null);
    throw err;
  }
  const payload = JSON.stringify({
    machine: on || '',
    stage,
    splice: {
      path,
      byteStart,
      byteEnd,
      expectedSize,
      expectedSig: expectedSig || '',
      expectedWindowSha: expectedWindowSha || '',
      expectedFileSha: expectedFileSha || '',
      returnFileSha: Boolean(returnFileSha),
    },
  });
  const op = on ? 'remote_splice' : 'local_splice';
  const res = await exec('python3', ['-S', '-c', LOCAL_LARGE_BRIDGE_PY, op, payload], { timeout: 140000 });
  return parseJsonResponse(res, '保存大文件片段失败');
}

export async function saveLargeFullText({
  path,
  on = null,
  text,
  expectedSha = '',
  exec,
  writeFile,
}) {
  const staged = parseJsonResponse(
    await exec('python3', ['-S', '-c', LOCAL_LARGE_BRIDGE_PY, 'stage_save'], { timeout: 5000 }),
    '创建临时保存文件失败',
  );
  const stage = staged.stage;
  try {
    await writeFile(stage, text);
  } catch (err) {
    await exec('python3', ['-S', '-c', LOCAL_LARGE_BRIDGE_PY, 'cache_drop', stage], { timeout: 5000 }).catch(() => null);
    throw err;
  }
  const payload = JSON.stringify({
    machine: on || '',
    path,
    stage,
    expectedSha: expectedSha || '',
  });
  const op = on ? 'remote_replace' : 'local_replace';
  const res = await exec('python3', ['-S', '-c', LOCAL_LARGE_BRIDGE_PY, op, payload], { timeout: 180000 });
  return parseJsonResponse(res, '保存大文件失败');
}
