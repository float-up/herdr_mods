"""Bounded, demand-driven ripgrep worker. Only stdlib; no installation/daemon."""
import collections
import heapq
import json
import io
import os
import re
import selectors
import shutil
import signal
import socket
import stat
import subprocess
import sys
import time

MAX_RESULTS = 2000
MAX_BYTES = 2 * 1024 * 1024
TIMEOUT = 25
LEASE = 8
MAX_FILES = 200


_COMMON_RANK = {c: i for i, c in enumerate("jqxzvkbywfgpmucldhrsnioate/_.-0123456789")}


def _subsequence(value, token):
    position = -1
    first = -1
    find = value.find
    for char in token:
        position = find(char, position + 1)
        if position < 0:
            return None
        if first < 0:
            first = position
    return position - first + 1 - len(token)


def _score_tokens(path, tokens, req_chars=()):
    folded = path.lower() if path.isascii() else path.casefold()
    for ch in req_chars:
        if ch not in folded:
            return None
    slash = folded.rfind('/')
    base = folded[slash + 1:] if slash >= 0 else folded
    score = -len(folded) * 0.01
    for token in tokens:
        if token == base:
            score += 1000
        elif token in base:
            score += 600 + (80 if base.startswith(token) else 0) - len(base)
        elif token in folded:
            score += 250 - folded.find(token)
        else:
            gap = _subsequence(base, token)
            if gap is not None:
                score += 160 - gap
            else:
                gap = _subsequence(folded, token)
                if gap is None:
                    return None
                score += 60 - gap
    return score


def fuzzy_score(path, query):
    """Ordered subsequences per whitespace token; basename/contiguous wins."""
    tokens = tuple(query.casefold().split())
    return _score_tokens(path, tokens)


class FileMatches:
    def __init__(self, query):
        self.query = query
        self.tokens = tuple(query.casefold().split())
        # Deduplicated required chars sorted rarest-first for fast C-level pre-rejection.
        seen = []
        seen_set = set()
        for tok in self.tokens:
            for ch in tok:
                if ch not in seen_set:
                    seen_set.add(ch)
                    seen.append(ch)
        seen.sort(key=lambda c: _COMMON_RANK.get(c, -1))
        self.req_chars = tuple(seen)
        self.buffer = bytearray()
        self.heap = []
        self.scanned = self.matches = 0
        self._dirty = True
        self._cached_snapshot = []

    def feed(self, chunk):
        if self.buffer:
            data = bytes(self.buffer) + chunk
            self.buffer.clear()
        else:
            data = chunk
        parts = data.split(b'\x00')
        tail = parts.pop()
        if tail:
            if len(tail) > 65536:
                raise ValueError('Oversized filename record')
            self.buffer.extend(tail)
        if not parts:
            return
        tokens = self.tokens
        req_chars = self.req_chars
        heap = self.heap
        heappush = heapq.heappush
        heapreplace = heapq.heapreplace
        max_files = MAX_FILES
        scanned = self.scanned
        matches = self.matches
        dirty = self._dirty
        for raw in parts:
            scanned += 1
            try:
                path = raw.decode('utf-8')
            except UnicodeDecodeError:
                continue  # Never open a replacement-character path by mistake.
            if not tokens:
                score = -len(path) * 0.01
            else:
                score = _score_tokens(path, tokens, req_chars)
                if score is None:
                    continue
            matches += 1
            entry = (score, path)
            if len(heap) < max_files:
                heappush(heap, entry)
                dirty = True
            elif entry > heap[0]:
                heapreplace(heap, entry)
                dirty = True
        self.scanned = scanned
        self.matches = matches
        self._dirty = dirty

    def snapshot(self):
        if not self._dirty:
            return self._cached_snapshot
        rows, size = [], 0
        for score, path in sorted(self.heap, reverse=True):
            row = {'path': path, 'line': 1, 'column': 1, 'score': score}
            size += (len(path) + 52) if path.isascii() else len(json.dumps(row, ensure_ascii=True))
            if size > 512 * 1024:
                break
            rows.append(row)
        self._cached_snapshot = rows
        self._dirty = False
        return rows


def address(token):
    if not re.fullmatch(r"[a-f0-9]{32}", token):
        raise ValueError("Invalid search token")
    # macOS TMPDIR is too long for sockaddr_un's 104-byte limit.
    parent = os.path.join("/tmp", "herdr-code-search-" + str(os.getuid()))
    try:
        os.mkdir(parent, 0o700)
    except FileExistsError:
        pass
    info = os.lstat(parent)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Unsafe search socket directory")
    return os.path.join(parent, token + ".sock")


def arguments(options):
    query = options.get("query", "")
    files = options.get('mode') == 'files'
    if not isinstance(query, str) or (not query and not files) or len(query) > (256 if files else 4096) or "\0" in query or "\n" in query:
        raise ValueError("Enter a single-line query (maximum %d characters)" % (256 if files else 4096))
    if files:
        return ['rg', '--no-config', '--files', '--null', '--threads', '2',
                '--glob', '!.git/**', '--', '.']
    args = ["rg", "--no-config", "--color", "never", "--no-heading", "--with-filename",
            "--null", "--line-number", "--column", "--line-buffered", "--no-mmap",
            "--threads", "2", "--max-filesize", "2M", "--max-columns", "2000",
            "--regex-size-limit", "1M", "--dfa-size-limit", "1M",
            "--glob", "!.git/**"]
    args += ["--case-sensitive" if options.get("case") else "--ignore-case"]
    if not options.get("regex"):
        args.append("--fixed-strings")
    if options.get("word"):
        args.append("--word-regexp")
    if options.get("hidden"):
        args.append("--hidden")
    if options.get("ignored"):
        args.append("--no-ignore")
    for key in ("include", "exclude"):
        patterns = options.get(key, [])
        if not isinstance(patterns, list) or len(patterns) > 32:
            raise ValueError("At most 32 file filters")
        for pattern in patterns:
            if not isinstance(pattern, str) or not pattern or len(pattern) > 512 or "\0" in pattern:
                raise ValueError("Invalid file filter")
            args += ["--glob", ("!" if key == "exclude" else "") + pattern]
    # Always exclude VCS metadata, even with --hidden/--no-ignore or positive globs.
    args += ["--glob", "!.git/**", "--", query, "."]
    return args


class Parser:
    """rg -0 frames filenames by NUL, lines by LF; supports ':' and LF in paths."""
    def __init__(self):
        self.buffer = bytearray()
        self.path = None

    def feed(self, chunk):
        if self.buffer:
            buf = bytes(self.buffer) + chunk
            self.buffer.clear()
        else:
            buf = chunk
        pos = 0
        length = len(buf)
        find = buf.find
        while pos < length:
            if self.path is None:
                end = find(b"\x00", pos)
                if end < 0:
                    break
                raw_path = buf[pos:end]
                pos = end + 1
                try:
                    self.path = raw_path.decode("utf-8")
                except UnicodeDecodeError:
                    self.path = False  # Skip non-UTF-8 filename record cleanly.
            end = find(b"\n", pos)
            if end < 0:
                break
            record = buf[pos:end]
            pos = end + 1
            path, self.path = self.path, None
            if path is False:
                continue
            parts = record.split(b":", 2)
            if len(parts) < 3:
                continue
            line, column, text = parts
            try:
                lineno = int(line)
                col = int(column)
            except ValueError:
                continue
            # Preserve a small window around the hit, including late-column matches.
            start = 0 if text.startswith(b"[Omitted long line") else max(0, col - 1 - 100)
            snippet = text[start:start + 700].decode("utf-8", "replace").rstrip("\r")
            yield {"path": path, "line": lineno, "column": col,
                   "text": ("…" if start else "") + snippet}
        if pos < length:
            rem = length - pos
            if rem > 64 * 1024:
                raise ValueError("Unexpected oversized ripgrep record")
            self.buffer.extend(buf[pos:])


def run(token, options):
    path = address(token)
    queue = collections.deque()
    count = total = 0
    error = ""
    reason = "complete"
    done = False
    proc = None
    parser = Parser()
    files = FileMatches(options.get('query', '')) if options.get('mode') == 'files' else None
    started = heartbeat = time.monotonic()
    server = socket.socket(socket.AF_UNIX)
    selector = selectors.DefaultSelector()

    def stop(why):
        nonlocal done, reason
        done, reason = True, why
        if proc and proc.poll() is None:
            proc.kill()
            proc.wait()
        for key in list(selector.get_map().values()):
            if key.data in ("out", "err"):
                selector.unregister(key.fileobj)

    def _handle_term(_signum, _frame):
        raise SystemExit(0)

    prev_sigterm = signal.signal(signal.SIGTERM, _handle_term)
    prev_sighup = signal.signal(signal.SIGHUP, _handle_term) if hasattr(signal, "SIGHUP") else None

    try:
        server.bind(path)
        server.listen(2)
        server.setblocking(False)
        selector.register(server, selectors.EVENT_READ, "rpc")
        try:
            args = arguments(options)
            if not shutil.which("rg"):
                raise ValueError("ripgrep (rg) is not installed on this machine")
            proc = subprocess.Popen(args, cwd=options["root"], stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, stdin=subprocess.DEVNULL)
            for stream, kind in ((proc.stdout, "out"), (proc.stderr, "err")):
                os.set_blocking(stream.fileno(), False)
                selector.register(stream, selectors.EVENT_READ, kind)
        except Exception as exc:
            error = str(exc)
            done = True

        while True:
            now = time.monotonic()
            if now - heartbeat > LEASE:
                break  # UI closed, reloaded, disconnected or crashed.
            if not done and now - started > TIMEOUT:
                stop("timeout")
            for key, _ in selector.select(0.1):
                if key.data == "rpc":
                    try:
                        conn, _ = server.accept()
                    except OSError:
                        continue
                    rows = []
                    try:
                        with conn:
                            conn.settimeout(0.5)
                            command = conn.recv(32)
                            heartbeat = time.monotonic()
                            if command.startswith(b"stop"):
                                stop("cancelled")
                                conn.sendall(b'{"done":true,"rows":[],"reason":"cancelled"}')
                                return
                            for _ in range(min(160, len(queue))):
                                rows.append(queue.popleft())
                            if files:
                                rows = files.snapshot()
                            final = done and not queue
                            payload = {"rows": rows, "done": final, "count": count,
                                       "reason": reason, "error": error,
                                       "elapsed": round(time.monotonic() - started, 3)}
                            if files:
                                payload.update(replace=True, count=files.matches, scanned=files.scanned,
                                               limited=files.matches > len(rows))
                            conn.sendall(json.dumps(payload, ensure_ascii=True).encode())
                            if final:
                                return
                    except OSError:
                        if not files and rows:
                            queue.extendleft(reversed(rows))
                elif not done:
                    fd = key.fileobj.fileno()
                    for _ in range(16):
                        if done:
                            break
                        try:
                            chunk = os.read(fd, 65536)
                        except BlockingIOError:
                            break
                        if not chunk:
                            selector.unregister(key.fileobj)
                            break
                        if key.data == "err":
                            error = (error + chunk.decode("utf-8", "replace"))[:4096]
                        elif files:
                            try:
                                files.feed(chunk)
                            except Exception as exc:
                                error = str(exc)
                                stop("error")
                        else:
                            try:
                                for row in parser.feed(chunk):
                                    p_s = row["path"]
                                    t_s = row["text"]
                                    if p_s.isascii() and t_s.isascii() and total < MAX_BYTES - 65536:
                                        size = len(p_s) + len(t_s) + 64
                                    else:
                                        size = len(json.dumps(row, ensure_ascii=True))
                                    if count >= MAX_RESULTS or total + size > MAX_BYTES:
                                        stop("limit")
                                        break
                                    count += 1
                                    total += size
                                    queue.append(row)
                            except Exception as exc:
                                error = str(exc)
                                stop("error")
            pipes = any(k.data in ("out", "err") for k in selector.get_map().values())
            if not done and not pipes and proc.poll() is not None:
                done = True
                if proc.returncode not in (0, 1) and not error:
                    error = "ripgrep exited with code " + str(proc.returncode)
    finally:
        if proc:
            if proc.poll() is None:
                proc.kill()
            proc.wait()
            proc.stdout.close()
            proc.stderr.close()
        selector.close()
        server.close()
        try:
            os.unlink(path)
        except FileNotFoundError:
            pass
        signal.signal(signal.SIGTERM, prev_sigterm)
        if prev_sighup is not None:
            signal.signal(signal.SIGHUP, prev_sighup)


def preview(options):
    root = os.path.realpath(options["root"])
    path = os.path.realpath(os.path.join(root, options["path"]))
    if os.path.commonpath([root, path]) != root:
        raise ValueError("File is outside the search folder")
    target = max(1, int(options["line"]))
    first = max(1, target - 2)
    rows = []
    with open(path, "rb") as source:
        if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
            raise ValueError("Not a regular file")
        if os.fstat(source.fileno()).st_size > MAX_BYTES:
            raise ValueError("Preview is limited to 2 MiB files")
        # Whole input is bounded by both the file size and explicit read budget.
        data = source.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            raise ValueError("File grew beyond the preview limit")
        for i, line in enumerate(io.BytesIO(data), 1):
            if first <= i <= target + 5:
                rows.append({"line": i, "text": line[:2000].decode("utf-8", "replace").rstrip("\r\n")})
            if i > target + 5:
                break
    return {"rows": rows}


if __name__ == "__main__":
    try:
        if sys.argv[1] == "run":
            run(sys.argv[2], json.loads(sys.argv[3]))
        elif sys.argv[1] == "preview":
            print(json.dumps(preview(json.loads(sys.argv[2]))))
        else:
            raise ValueError("Unknown operation")
    except Exception as exc:
        print(json.dumps({"error": str(exc)}))
        sys.exit(2)
