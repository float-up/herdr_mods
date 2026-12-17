// Pure-JS UTF-8 / Base64 / SHA-256 helpers + local & SSH remote atomic file save
// with compare-and-swap (CAS) conflict detection. Zero Node.js or external deps.

export const REMOTE_CHUNK_SIZE = 48 * 1024; // 48 KiB base64 per argv, safely below Linux 128 KiB MAX_ARG_STRLEN
export const MAX_CHUNKS_PER_EXEC = 16; // Up to 768 KiB base64 per exec, well below Linux 2 MiB ARG_MAX

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_CODES = new Uint8Array(64);
for (let i = 0; i < 64; i++) B64_CODES[i] = B64_ALPHABET.charCodeAt(i);
const UTF8_ENCODER = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const SHA256_W = new Uint32Array(64);
const SHA256_TAIL = new Uint8Array(128);

export function utf8Bytes(str) {
  if (UTF8_ENCODER) return UTF8_ENCODER.encode(str);
  const len = str.length;
  const buf = new Uint8Array(len * 3);
  let out = 0;
  for (let i = 0; i < len; i++) {
    let cp = str.charCodeAt(i);
    if (cp < 0x80) {
      buf[out++] = cp;
    } else if (cp < 0x800) {
      buf[out++] = 0xc0 | (cp >> 6);
      buf[out++] = 0x80 | (cp & 0x3f);
    } else {
      if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < len) {
        const low = str.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
          i++;
        }
      }
      if (cp < 0x10000) {
        buf[out++] = 0xe0 | (cp >> 12);
        buf[out++] = 0x80 | ((cp >> 6) & 0x3f);
        buf[out++] = 0x80 | (cp & 0x3f);
      } else {
        buf[out++] = 0xf0 | (cp >> 18);
        buf[out++] = 0x80 | ((cp >> 12) & 0x3f);
        buf[out++] = 0x80 | ((cp >> 6) & 0x3f);
        buf[out++] = 0x80 | (cp & 0x3f);
      }
    }
  }
  return buf.subarray(0, out);
}

export function bytesToBase64(bytes) {
  const len = bytes.length;
  if (len === 0) return '';
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  const outLen = ((len + 2) / 3 | 0) * 4;
  const out = new Uint8Array(outLen);
  const full = len - (len % 3);
  let o = 0;
  for (let i = 0; i < full; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out[o++] = B64_CODES[(n >> 18) & 63];
    out[o++] = B64_CODES[(n >> 12) & 63];
    out[o++] = B64_CODES[(n >> 6) & 63];
    out[o++] = B64_CODES[n & 63];
  }
  if (full < len) {
    const b0 = bytes[full];
    const has1 = full + 1 < len;
    const b1 = has1 ? bytes[full + 1] : 0;
    const n = (b0 << 16) | (b1 << 8);
    out[o++] = B64_CODES[(n >> 18) & 63];
    out[o++] = B64_CODES[(n >> 12) & 63];
    out[o++] = has1 ? B64_CODES[(n >> 6) & 63] : 61;
    out[o++] = 61;
  }
  const CHUNK = 16384;
  if (outLen <= CHUNK) return String.fromCharCode.apply(null, out);
  const parts = [];
  for (let i = 0; i < outLen; i += CHUNK) {
    parts.push(String.fromCharCode.apply(null, out.subarray(i, Math.min(outLen, i + CHUNK))));
  }
  return parts.join('');
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Hex(bytes) {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = SHA256_W;
  const k = SHA256_K;
  const compress = (src, off) => {
    for (let i = 0; i < 16; i++) {
      const p = off + (i << 2);
      w[i] = ((src[p] << 24) | (src[p + 1] << 16) | (src[p + 2] << 8) | src[p + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + k[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  };

  // Stream full 64-byte blocks directly from `bytes` (zero full-file copy).
  const len = bytes.length;
  const fullEnd = len & ~63;
  for (let off = 0; off < fullEnd; off += 64) {
    compress(bytes, off);
  }
  const rem = len - fullEnd;
  const tailLen = rem + 9 <= 64 ? 64 : 128;
  SHA256_TAIL.fill(0, 0, tailLen);
  for (let i = 0; i < rem; i++) SHA256_TAIL[i] = bytes[fullEnd + i];
  SHA256_TAIL[rem] = 0x80;
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  SHA256_TAIL[tailLen - 8] = (bitLenHi >>> 24) & 0xff;
  SHA256_TAIL[tailLen - 7] = (bitLenHi >>> 16) & 0xff;
  SHA256_TAIL[tailLen - 6] = (bitLenHi >>> 8) & 0xff;
  SHA256_TAIL[tailLen - 5] = bitLenHi & 0xff;
  SHA256_TAIL[tailLen - 4] = (bitLenLo >>> 24) & 0xff;
  SHA256_TAIL[tailLen - 3] = (bitLenLo >>> 16) & 0xff;
  SHA256_TAIL[tailLen - 2] = (bitLenLo >>> 8) & 0xff;
  SHA256_TAIL[tailLen - 1] = bitLenLo & 0xff;
  compress(SHA256_TAIL, 0);
  if (tailLen === 128) compress(SHA256_TAIL, 64);

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(v => v.toString(16).padStart(8, '0'))
    .join('');
}

export function splitBase64Chunks(b64, chunkSize = REMOTE_CHUNK_SIZE) {
  if (!b64) return [''];
  const step = Math.max(4, chunkSize - (chunkSize % 4));
  const chunks = [];
  for (let i = 0; i < b64.length; i += step) {
    chunks.push(b64.slice(i, i + step));
  }
  return chunks;
}

export const REMOTE_WRITE_PY = [
  'import base64, fcntl, hashlib, json, os, stat, sys, tempfile',
  'op = sys.argv[1]',
  'def real_target(p):',
  '    return os.path.realpath(p) if os.path.islink(p) else p',
  'def check_expected(p, exp):',
  '    if not exp:',
  '        return',
  '    if not os.path.exists(p):',
  '        sys.stdout.write("CONFLICT:missing\\n")',
  '        sys.exit(3)',
  '    with open(p, "rb") as f:',
  '        cur = hashlib.sha256(f.read()).hexdigest()',
  '    if cur != exp:',
  '        sys.stdout.write("CONFLICT:changed\\n")',
  '        sys.exit(3)',
  'def copy_mode(src, dst):',
  '    try:',
  '        st = os.stat(src)',
  '        os.chmod(dst, st.st_mode & 0o7777)',
  '    except OSError:',
  '        pass',
  'def publish(tmp, target, exp, strict=False):',
  '    lock = os.open(os.path.dirname(target) or ".", os.O_RDONLY)',
  '    try:',
  '        fcntl.flock(lock, fcntl.LOCK_EX)',
  '        if strict:',
  '            os.chmod(tmp, stat.S_IMODE(os.stat(target).st_mode))',
  '            check_web_expected(target, exp)',
  '        else:',
  '            copy_mode(target, tmp)',
  '            check_expected(target, exp)',
  '        os.replace(tmp, target)',
  '    finally:',
  '        os.close(lock)',
  'def atomic_write(path, exp, data, strict=False):',
  '    target = real_target(path)',
  '    if strict: check_web_expected(target, exp)',
  '    else: check_expected(target, exp)',
  '    parent = os.path.dirname(target) or "."',
  '    fd, tmp = tempfile.mkstemp(prefix=".herdr-save-", dir=parent)',
  '    try:',
  '        with os.fdopen(fd, "wb") as f:',
  '            f.write(data)',
  '            f.flush()',
  '            os.fsync(f.fileno())',
  '        publish(tmp, target, exp, strict)',
  '    finally:',
  '        if os.path.exists(tmp): os.unlink(tmp)',
  '    return hashlib.sha256(data).hexdigest()',
  'def check_web_expected(path, exp):',
  '    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), "rb") as f:',
  '        if not stat.S_ISREG(os.fstat(f.fileno()).st_mode): raise ValueError("只能保存普通文件")',
  '        data = f.read(1024 * 1024 + 1)',
  '    if len(data) > 1024 * 1024: raise ValueError("文件超过 1 MiB")',
  '    if b"\\0" in data: raise ValueError("无法编辑二进制文件")',
  '    data.decode("utf-8")',
  '    if exp and hashlib.sha256(data).hexdigest() != exp: raise ValueError("CONFLICT:文件已被外部修改")',
  'if op == "stdin":',
  '    try:',
  '        request = json.load(sys.stdin)',
  '        data = request["text"].encode("utf-8")',
  '        if len(data) > 1024 * 1024: raise ValueError("保存内容超过 1 MiB")',
  '        digest = atomic_write(request["path"], "" if request.get("force") else request["expected"], data, strict=True)',
  '        print(json.dumps({"sha": digest}))',
  '    except Exception as error:',
  '        print(json.dumps({"error": str(error), "code": "CONFLICT" if str(error).startswith("CONFLICT:") else "FILE_ERROR"}))',
  '        sys.exit(2)',
  'elif op == "single":',
  '    path, exp = sys.argv[2], sys.argv[3]',
  '    data = base64.b64decode("".join(sys.argv[4:]).encode("ascii"))',
  '    digest = atomic_write(path, exp, data)',
  '    sys.stdout.write("OK:" + digest + "\\n")',
  'elif op == "begin":',
  '    path, exp = sys.argv[2], sys.argv[3]',
  '    b64 = "".join(sys.argv[4:])',
  '    target = real_target(path)',
  '    check_expected(target, exp)',
  '    data = base64.b64decode(b64.encode("ascii"))',
  '    parent = os.path.dirname(target) or "."',
  '    fd, tmp = tempfile.mkstemp(prefix=".herdr-save-", dir=parent)',
  '    try:',
  '        with os.fdopen(fd, "wb") as f:',
  '            f.write(data)',
  '    except BaseException:',
  '        try: os.unlink(tmp)',
  '        except OSError: pass',
  '        raise',
  '    sys.stdout.write("TMP:" + tmp + "\\n")',
  'elif op == "append":',
  '    tmp = sys.argv[2]',
  '    b64 = "".join(sys.argv[3:])',
  '    data = base64.b64decode(b64.encode("ascii"))',
  '    with open(tmp, "ab") as f:',
  '        f.write(data)',
  '    sys.stdout.write("OK\\n")',
  'elif op == "commit":',
  '    path, tmp, exp = sys.argv[2], sys.argv[3], sys.argv[4]',
  '    target = real_target(path)',
  '    try:',
  '        check_expected(target, exp)',
  '        with open(tmp, "rb") as f:',
  '            os.fsync(f.fileno())',
  '            digest = hashlib.sha256(f.read()).hexdigest()',
  '        publish(tmp, target, exp)',
  '    except BaseException:',
  '        try: os.unlink(tmp)',
  '        except OSError: pass',
  '        raise',
  '    sys.stdout.write("OK:" + digest + "\\n")',
  'elif op == "abort":',
  '    tmp = sys.argv[2]',
  '    try: os.unlink(tmp)',
  '    except OSError: pass',
  '    sys.stdout.write("OK\\n")',
].join('\n');

export function isLocalConflictError(err) {
  const msg = String(err?.message ?? err ?? '').toLowerCase();
  return msg.includes('stale') || msg.includes('changed') || msg.includes('conflict') || msg.includes('mismatch') || msg.includes('expected');
}

function makeConflictError(detail = '') {
  const err = new Error(detail || '文件已被外部修改，请重新加载或选择强制覆盖');
  err.code = 'CONFLICT';
  return err;
}

export async function saveTextFile({
  path,
  text,
  expected,
  on = null,
  force = false,
  chunkSize = REMOTE_CHUNK_SIZE,
  readTextFile,
  writeTextFile,
  exec,
}) {
  if (!path) throw new Error('文件路径为空');

  // Local file: use Herdr's native atomic CAS writeTextFile.
  if (!on) {
    try {
      const targetExpected = force ? await readTextFile(path) : expected;
      await writeTextFile(path, text, targetExpected);
      return { ok: true };
    } catch (err) {
      if (!force && isLocalConflictError(err)) throw makeConflictError();
      throw new Error(`保存失败：${err?.message ?? err}`);
    }
  }

  // SSH remote file: atomic temp-file write + SHA-256 CAS via python3.
  const b64 = bytesToBase64(utf8Bytes(text));
  const chunks = splitBase64Chunks(b64, chunkSize);
  const expectedSha = force || expected === null || expected === undefined
    ? ''
    : sha256Hex(utf8Bytes(expected));

  const handleExecResult = (res) => {
    if (res.code === 3 || (res.stdout ?? '').trim().startsWith('CONFLICT:')) {
      throw makeConflictError();
    }
    if (res.code !== 0) {
      const detail = (res.stderr || res.stdout || `exit ${res.code}`).trim();
      throw new Error(`远端保存失败：${detail}`);
    }
    return res.stdout.trim();
  };

  const batches = [];
  for (let i = 0; i < chunks.length; i += MAX_CHUNKS_PER_EXEC) {
    batches.push(chunks.slice(i, i + MAX_CHUNKS_PER_EXEC));
  }

  if (batches.length === 1) {
    const res = await exec('python3', ['-c', REMOTE_WRITE_PY, 'single', path, expectedSha, ...batches[0]], { on, timeout: 15000 });
    handleExecResult(res);
    return { ok: true };
  }

  let tmpPath = null;
  try {
    const beginRes = await exec('python3', ['-c', REMOTE_WRITE_PY, 'begin', path, expectedSha, ...batches[0]], { on, timeout: 15000 });
    const out = handleExecResult(beginRes);
    if (!out.startsWith('TMP:')) throw new Error(`远端临时文件创建失败：${out}`);
    tmpPath = out.slice(4).trim();

    for (let i = 1; i < batches.length; i++) {
      const appRes = await exec('python3', ['-c', REMOTE_WRITE_PY, 'append', tmpPath, ...batches[i]], { on, timeout: 15000 });
      handleExecResult(appRes);
    }

    const commitRes = await exec('python3', ['-c', REMOTE_WRITE_PY, 'commit', path, tmpPath, expectedSha], { on, timeout: 15000 });
    tmpPath = null; // commit cleans up tmp on both success and failure
    handleExecResult(commitRes);
    return { ok: true };
  } catch (err) {
    if (tmpPath) {
      await exec('python3', ['-c', REMOTE_WRITE_PY, 'abort', tmpPath], { on, timeout: 5000 }).catch(() => null);
    }
    throw err;
  }
}
