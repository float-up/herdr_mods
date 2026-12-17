// Binary-safe chunked file & directory downloader over `hc exec --on <machine>`.
// Runs local python3 subprocesses invoking `hc exec` per 4 MiB chunk so files of
// any size stream directly to disk with live progress, cancellation, and zero
// 8 MiB buffer limits or base64 overhead.

export const DOWNLOAD_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MiB per hc exec call

export const REMOTE_STAT_AND_PACK_PY = [
  'import json, os, sys, tarfile, tempfile',
  'op, target = sys.argv[1], sys.argv[2]',
  'if op == "stat":',
  '    if not os.path.exists(target):',
  '        sys.stderr.write("远端路径不存在: " + target + "\\n")',
  '        sys.exit(2)',
  '    size = os.path.getsize(target) if os.path.isfile(target) else 0',
  '    print(json.dumps({"size": size, "is_dir": os.path.isdir(target)}))',
  'elif op == "pack":',
  '    if not os.path.isdir(target):',
  '        sys.stderr.write("远端目录不存在: " + target + "\\n")',
  '        sys.exit(2)',
  '    base = os.path.basename(target.rstrip("/")) or "archive"',
  '    real_dir = os.path.realpath(target)',
  '    fd, tmp = tempfile.mkstemp(prefix="herdr-hget-", suffix=".tar.gz")',
  '    os.close(fd)',
  '    try:',
  '        with tarfile.open(tmp, "w:gz") as tf:',
  '            tf.add(real_dir, arcname=base)',
  '        size = os.path.getsize(tmp)',
  '        print(json.dumps({"tmp": tmp, "size": size}))',
  '    except BaseException:',
  '        try: os.unlink(tmp)',
  '        except OSError: pass',
  '        raise',
  'elif op == "rm":',
  '    try: os.unlink(target)',
  '    except OSError: pass',
  '    print("{}")',
].join('\n');

export const REMOTE_READ_CHUNK_PY = [
  'import sys',
  'path, off, length = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])',
  'with open(path, "rb") as f:',
  '    f.seek(off)',
  '    data = f.read(length)',
  'sys.stdout.buffer.write(data)',
].join('\n');

export const LOCAL_TRANSFER_PY = [
  'import json, os, pathlib, shutil, subprocess, sys, tarfile, tempfile',
  'op = sys.argv[1]',
  'def find_hc():',
  '    found = shutil.which("hc")',
  '    if found: return found',
  '    home = pathlib.Path.home()',
  '    for p in (home / ".local/bin/hc", home / ".herdr/bin/hc", pathlib.Path("/opt/homebrew/bin/hc"), pathlib.Path("/usr/local/bin/hc")):',
  '        if p.is_file() and os.access(p, os.X_OK): return str(p)',
  '    raise RuntimeError("本机未找到 hc 命令")',
  'def publish_unique(part, dest_dir, name):',
  '    os.makedirs(dest_dir, exist_ok=True)',
  '    if name.endswith(".tar.gz"):',
  '        stem, ext = name[:-7], ".tar.gz"',
  '    else:',
  '        stem, ext = os.path.splitext(name)',
  '    for n in range(1000):',
  '        candidate = os.path.join(dest_dir, name if n == 0 else f"{stem} ({n}){ext}")',
  '        try:',
  '            os.link(part, candidate)',
  '        except FileExistsError:',
  '            continue',
  '        os.unlink(part)',
  '        return candidate',
  '    raise RuntimeError("目标目录同名文件过多")',
  'if op == "prepare":',
  '    dest_dir = sys.argv[2]',
  '    os.makedirs(dest_dir, exist_ok=True)',
  '    fd, part = tempfile.mkstemp(prefix=".herdr-dl-", suffix=".part", dir=dest_dir)',
  '    os.close(fd)',
  '    print(json.dumps({"part": part}))',
  'elif op == "chunk":',
  '    machine, remote_path, part_path, offset, length = sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5]), int(sys.argv[6])',
  '    hc_bin = find_hc()',
  '    remote_py = ' + JSON.stringify(REMOTE_READ_CHUNK_PY),
  '    cmd = [hc_bin, "exec", "--on", machine, "--timeout", "120", "--", "python3", "-S", "-c", remote_py, remote_path, str(offset), str(length)]',
  '    res = subprocess.run(cmd, capture_output=True, timeout=130)',
  '    if res.returncode != 0:',
  '        err = (res.stderr or b"").decode("utf-8", errors="replace").strip() or f"hc exec exit {res.returncode}"',
  '        sys.stderr.write(err + "\\n")',
  '        sys.exit(res.returncode)',
  '    data = res.stdout',
  '    flags = os.O_WRONLY | os.O_CREAT | (os.O_TRUNC if offset == 0 else os.O_APPEND)',
  '    fd = os.open(part_path, flags, 0o600)',
  '    try:',
  '        with os.fdopen(fd, "wb") as f:',
  '            f.write(data)',
  '    except BaseException:',
  '        try: os.close(fd)',
  '        except OSError: pass',
  '        raise',
  '    print(json.dumps({"written": len(data), "eof": len(data) < length}))',
  'elif op == "commit":',
  '    part_path, dest_dir, save_name = sys.argv[2], sys.argv[3], sys.argv[4]',
  '    final_path = publish_unique(part_path, dest_dir, save_name)',
  '    print(json.dumps({"path": final_path}))',
  'elif op == "abort":',
  '    part_path = sys.argv[2]',
  '    try: os.unlink(part_path)',
  '    except OSError: pass',
  '    print("{}")',
  'elif op == "local_copy":',
  '    src_path, dest_dir, save_name, kind = sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]',
  '    os.makedirs(dest_dir, exist_ok=True)',
  '    fd, part = tempfile.mkstemp(prefix=".herdr-dl-", suffix=".part", dir=dest_dir)',
  '    os.close(fd)',
  '    try:',
  '        if kind == "dir":',
  '            base = os.path.basename(src_path.rstrip("/")) or "archive"',
  '            real_dir = os.path.realpath(src_path)',
  '            with tarfile.open(part, "w:gz") as tf:',
  '                tf.add(real_dir, arcname=base)',
  '        else:',
  '            shutil.copy2(src_path, part)',
  '        final_path = publish_unique(part, dest_dir, save_name)',
  '    except BaseException:',
  '        try: os.unlink(part)',
  '        except OSError: pass',
  '        raise',
  '    print(json.dumps({"path": final_path, "size": os.path.getsize(final_path)}))',
].join('\n');

function parseLastJson(stdout) {
  const lines = String(stdout ?? '').split('\n').map(l => l.trim()).filter(Boolean);
  if (!lines.length) throw new Error('下载助手未返回结果');
  return JSON.parse(lines[lines.length - 1]);
}

async function runLocalPy(exec, args, timeout = 140000) {
  const res = await exec('python3', ['-c', LOCAL_TRANSFER_PY, ...args], { timeout });
  if (res.code !== 0) {
    const detail = (res.stderr || res.stdout || `exit ${res.code}`).trim();
    throw new Error(detail);
  }
  return parseLastJson(res.stdout);
}

async function runRemotePy(exec, machine, args, timeout = 120000) {
  const res = await exec('python3', ['-c', REMOTE_STAT_AND_PACK_PY, ...args], { on: machine, timeout });
  if (res.code !== 0) {
    const detail = (res.stderr || res.stdout || `exit ${res.code}`).trim();
    throw new Error(detail);
  }
  return parseLastJson(res.stdout);
}

export async function cleanupDownloadTemps({ machine, localPart, remoteTmpTar, exec }) {
  const tasks = [];
  if (localPart) tasks.push(exec('rm', ['-f', '--', localPart], { timeout: 5000 }).catch(() => null));
  if (remoteTmpTar && machine) tasks.push(exec('rm', ['-f', '--', remoteTmpTar], { on: machine, timeout: 5000 }).catch(() => null));
  if (tasks.length) await Promise.allSettled(tasks);
}

export async function downloadItem({
  item,
  machine,
  destDir,
  exec,
  chunkBytes = DOWNLOAD_CHUNK_BYTES,
  isCancelled = () => false,
  onProgress = () => {},
  onTempChange = () => {},
}) {
  if (!machine) {
    const res = await runLocalPy(exec, ['local_copy', item.path, destDir, item.name, item.kind]);
    onProgress({ done: res.size ?? item.size ?? 0, total: res.size ?? item.size ?? 0 });
    return { path: res.path, size: res.size ?? 0 };
  }

  let remoteSourcePath = item.path;
  let remoteTmpTar = null;
  let totalSize = item.size ?? null;
  let localPart = null;

  try {
    if (item.kind === 'dir') {
      onProgress({ phase: 'packing', done: 0, total: 0 });
      const packed = await runRemotePy(exec, machine, ['pack', item.path], 300000);
      remoteTmpTar = packed.tmp;
      remoteSourcePath = packed.tmp;
      totalSize = packed.size ?? 0;
      onTempChange({ localPart, remoteTmpTar });
    } else if (totalSize === null || totalSize === undefined) {
      const st = await runRemotePy(exec, machine, ['stat', item.path], 15000);
      totalSize = st.size ?? 0;
    }
    totalSize = totalSize ?? 0;

    if (isCancelled()) throw new Error('已取消下载');

    const prep = await runLocalPy(exec, ['prepare', destDir], 15000);
    localPart = prep.part;
    onTempChange({ localPart, remoteTmpTar });

    let offset = 0;
    onProgress({ phase: 'downloading', done: 0, total: totalSize });

    while (true) {
      if (isCancelled()) throw new Error('已取消下载');
      const chunkRes = await runLocalPy(exec, [
        'chunk',
        machine,
        remoteSourcePath,
        localPart,
        String(offset),
        String(chunkBytes),
      ]);
      offset += chunkRes.written ?? 0;
      onProgress({ phase: 'downloading', done: offset, total: Math.max(totalSize, offset) });
      if (chunkRes.eof || !chunkRes.written) break;
    }

    if (isCancelled()) throw new Error('已取消下载');

    const committed = await runLocalPy(exec, ['commit', localPart, destDir, item.name], 15000);
    localPart = null;
    onTempChange({ localPart, remoteTmpTar });
    return { path: committed.path, size: offset };
  } catch (err) {
    if (localPart) {
      await runLocalPy(exec, ['abort', localPart], 10000).catch(() => null);
      localPart = null;
      onTempChange({ localPart, remoteTmpTar });
    }
    throw err;
  } finally {
    if (remoteTmpTar) {
      await runRemotePy(exec, machine, ['rm', remoteTmpTar], 15000).catch(() => null);
      remoteTmpTar = null;
      onTempChange({ localPart, remoteTmpTar });
    }
  }
}

export async function revealInFinder(localPath, exec) {
  if (!localPath) return;
  await exec('open', ['-R', localPath], { timeout: 5000 }).catch(() => null);
}
