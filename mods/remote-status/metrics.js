// Pure probe script, cgroup v2/v1 + /proc parser, and formatter for remote SSH space metrics.

export const POLL_INTERVAL_MS = 3000;
export const COLD_FOLLOWUP_MS = 450;
export const BACKOFF_INTERVAL_MS = 10000;
export const EXEC_TIMEOUT_MS = 1800;
const SHARED_OVERLAY_MIN_BYTES = 1024 ** 4; // 1 TiB

export function shouldPollRemote(space, focusedInfo, win) {
  if (!space?.active || !space?.machine) return false;
  if (win && (win.visible === false || win.active === false)) return false;
  if (focusedInfo?.space && focusedInfo.space !== space.id) return false;
  // A local overlay/window terminal focused above an SSH space should pause SSH polling.
  if (focusedInfo?.pane === null && focusedInfo?.terminal && !focusedInfo.terminal.includes('/')) return false;
  return true;
}

export const PROBE_SCRIPT = [
  'dir="$1"',
  '[ -n "$dir" ] && [ -d "$dir" ] || dir="$HOME"',
  '[ -n "$dir" ] && [ -d "$dir" ] || dir="/"',
  'if [ -r /proc/uptime ]; then read u _ < /proc/uptime; printf "up=%s\\n" "$u"; else printf "ts=%s\\n" "$(date +%s%N 2>/dev/null)"; fi',
  'cg_common() {',
  '  [ -z "$1" ] && { printf "%s" "$2"; return; }',
  '  [ -z "$2" ] && { printf "%s" "$1"; return; }',
  '  a="${1%/}"; b="${2%/}"',
  '  while [ -n "$a" ]; do',
  '    case "$b" in "$a"|"$a"/*) printf "%s" "$a"; return ;; esac',
  '    a="${a%/*}"',
  '  done',
  '  printf "/"',
  '}',
  'cg1_path() {',
  '  [ -r "$2" ] || return',
  '  awk -F: -v c="$1" \'{n=split($2,a,","); for(i=1;i<=n;i++) if(a[i]==c){print $3; exit}}\' "$2" 2>/dev/null',
  '}',
  'if [ -r /sys/fs/cgroup/cgroup.controllers ]; then',
  '  c2_s=$(awk -F: \'$1=="0"&&$2==""{print $3; exit}\' /proc/self/cgroup 2>/dev/null)',
  '  c2_i=$(awk -F: \'$1=="0"&&$2==""{print $3; exit}\' /proc/1/cgroup 2>/dev/null)',
  '  c2_rel=$(cg_common "$c2_i" "$c2_s")',
  '  c2_dir="/sys/fs/cgroup"',
  '  [ -n "$c2_rel" ] && [ "$c2_rel" != "/" ] && [ -d "/sys/fs/cgroup$c2_rel" ] && c2_dir="/sys/fs/cgroup$c2_rel"',
  '  if [ "$c2_dir" != "/sys/fs/cgroup" ] || [ -r "$c2_dir/memory.current" ] || [ -r "$c2_dir/cpu.max" ]; then',
  '    printf "cg=2\\n"',
  '    [ -r "$c2_dir/cpu.stat" ] && awk \'$1=="usage_usec"{printf "c2_us=%s\\n",$2}\' "$c2_dir/cpu.stat" 2>/dev/null',
  '    [ -r "$c2_dir/memory.current" ] && read -r v < "$c2_dir/memory.current" 2>/dev/null && printf "m2_cur=%s\\n" "$v"',
  '    [ -r "$c2_dir/memory.stat" ] && awk \'$1=="inactive_file"||$1=="file"||$1=="anon"{printf "m2_%s=%s\\n",$1,$2}\' "$c2_dir/memory.stat" 2>/dev/null',
  '    d="$c2_dir"; bq=""; bp=""; bm=""',
  '    while :; do',
  '      if [ -r "$d/cpu.max" ]; then',
  '        read -r q p < "$d/cpu.max" 2>/dev/null',
  '        if [ -n "$q" ] && [ "$q" != "max" ] && [ -n "$p" ] && [ "$p" -gt 0 ] 2>/dev/null; then',
  '          if [ -z "$bq" ] || [ $((q * bp)) -lt $((bq * p)) ] 2>/dev/null; then bq="$q"; bp="$p"; fi',
  '        fi',
  '      fi',
  '      if [ -r "$d/memory.max" ]; then',
  '        read -r m < "$d/memory.max" 2>/dev/null',
  '        if [ -n "$m" ] && [ "$m" != "max" ]; then',
  '          if [ -z "$bm" ] || [ "$m" -lt "$bm" ] 2>/dev/null; then bm="$m"; fi',
  '        fi',
  '      fi',
  '      [ "$d" = "/sys/fs/cgroup" ] && break',
  '      d="${d%/*}"',
  '      [ "$d" = "/sys/fs/cgroup" ] && break',
  '    done',
  '    [ -n "$bq" ] && printf "c2_max=%s %s\\n" "$bq" "$bp"',
  '    [ -n "$bm" ] && printf "m2_max=%s\\n" "$bm"',
  '  fi',
  'elif [ -r /sys/fs/cgroup/memory/memory.limit_in_bytes ] || [ -r /sys/fs/cgroup/cpuacct/cpuacct.usage ]; then',
  '  printf "cg=1\\n"',
  '  c1_rel=$(cg_common "$(cg1_path cpu /proc/1/cgroup)" "$(cg1_path cpu /proc/self/cgroup)")',
  '  ca1_rel=$(cg_common "$(cg1_path cpuacct /proc/1/cgroup)" "$(cg1_path cpuacct /proc/self/cgroup)")',
  '  m1_rel=$(cg_common "$(cg1_path memory /proc/1/cgroup)" "$(cg1_path memory /proc/self/cgroup)")',
  '  c1_dir="/sys/fs/cgroup/cpu"; [ -n "$c1_rel" ] && [ "$c1_rel" != "/" ] && [ -r "/sys/fs/cgroup/cpu$c1_rel/cpu.cfs_quota_us" ] && c1_dir="/sys/fs/cgroup/cpu$c1_rel"',
  '  ca1_dir="/sys/fs/cgroup/cpuacct"; [ -n "$ca1_rel" ] && [ "$ca1_rel" != "/" ] && [ -r "/sys/fs/cgroup/cpuacct$ca1_rel/cpuacct.usage" ] && ca1_dir="/sys/fs/cgroup/cpuacct$ca1_rel"',
  '  m1_dir="/sys/fs/cgroup/memory"; [ -n "$m1_rel" ] && [ "$m1_rel" != "/" ] && [ -r "/sys/fs/cgroup/memory$m1_rel/memory.usage_in_bytes" ] && m1_dir="/sys/fs/cgroup/memory$m1_rel"',
  '  d="$c1_dir"; bq=""; bp=""',
  '  while :; do',
  '    if [ -r "$d/cpu.cfs_quota_us" ] && [ -r "$d/cpu.cfs_period_us" ]; then',
  '      read -r q < "$d/cpu.cfs_quota_us" 2>/dev/null; read -r p < "$d/cpu.cfs_period_us" 2>/dev/null',
  '      if [ -n "$q" ] && [ "$q" -gt 0 ] 2>/dev/null && [ -n "$p" ] && [ "$p" -gt 0 ] 2>/dev/null; then',
  '        if [ -z "$bq" ] || [ $((q * bp)) -lt $((bq * p)) ] 2>/dev/null; then bq="$q"; bp="$p"; fi',
  '      fi',
  '    fi',
  '    [ "$d" = "/sys/fs/cgroup/cpu" ] && break',
  '    d="${d%/*}"',
  '    [ "$d" = "/sys/fs/cgroup/cpu" ] && break',
  '  done',
  '  [ -n "$bq" ] && printf "c1_q=%s\\nc1_p=%s\\n" "$bq" "$bp"',
  '  [ -r "$ca1_dir/cpuacct.usage" ] && read -r v < "$ca1_dir/cpuacct.usage" 2>/dev/null && printf "c1_ns=%s\\n" "$v"',
  '  d="$m1_dir"; bm=""',
  '  while :; do',
  '    if [ -r "$d/memory.limit_in_bytes" ]; then',
  '      read -r m < "$d/memory.limit_in_bytes" 2>/dev/null',
  '      if [ -n "$m" ] && [ "$m" -gt 0 ] 2>/dev/null; then',
  '        if [ -z "$bm" ] || [ "$m" -lt "$bm" ] 2>/dev/null; then bm="$m"; fi',
  '      fi',
  '    fi',
  '    [ "$d" = "/sys/fs/cgroup/memory" ] && break',
  '    d="${d%/*}"',
  '    [ "$d" = "/sys/fs/cgroup/memory" ] && break',
  '  done',
  '  [ -n "$bm" ] && printf "m1_lim=%s\\n" "$bm"',
  '  [ -r "$m1_dir/memory.usage_in_bytes" ] && read -r v < "$m1_dir/memory.usage_in_bytes" 2>/dev/null && printf "m1_use=%s\\n" "$v"',
  '  [ -r "$m1_dir/memory.stat" ] && awk \'$1=="total_inactive_file"||$1=="total_cache"||$1=="total_rss"||$1=="inactive_file"||$1=="cache"||$1=="rss"{printf "m1_%s=%s\\n",$1,$2}\' "$m1_dir/memory.stat" 2>/dev/null',
  'fi',
  '[ -r /proc/stat ] && read -r pstat < /proc/stat 2>/dev/null && printf "pstat=%s\\n" "$pstat"',
  '[ -r /proc/meminfo ] && awk \'$1=="MemTotal:"||$1=="MemAvailable:"||$1=="MemFree:"||$1=="Buffers:"||$1=="Cached:"{gsub(":","",$1);printf "pm_%s=%s\\n",$1,$2}\' /proc/meminfo 2>/dev/null',
  'printf "ncpu=%s\\n" "$(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo 2>/dev/null || echo 1)"',
  'if df_out=$(df -kPT "$dir" 2>/dev/null); then',
  '  printf "%s\\n" "$df_out" | awk \'NR==2{m=$7; for(i=8;i<=NF;i++) m=m " " $i; printf "dftype=%s\\ndf=%s\\t%s\\t%s\\t%s\\t%s\\n",$2,$3,$4,$5,$6,m}\'',
  'else',
  '  df -kP "$dir" 2>/dev/null | awk \'NR==2{m=$6; for(i=7;i<=NF;i++) m=m " " $i; printf "df=%s\\t%s\\t%s\\t%s\\t%s\\n",$2,$3,$4,$5,m}\'',
  'fi',
].join('\n');

function toNum(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function parseProbeOutput(stdout, fallbackNowMs = Date.now()) {
  const kv = {};
  for (const rawLine of String(stdout ?? '').split(/\r?\n/)) {
    const idx = rawLine.indexOf('=');
    if (idx <= 0) continue;
    kv[rawLine.slice(0, idx).trim()] = rawLine.slice(idx + 1).trim();
  }

  // Prefer monotonic /proc/uptime (fits safely within JS MAX_SAFE_INTEGER and immune to NTP jumps);
  // fall back to nanosecond wall clock or local timestamp.
  let timeNs = null;
  if (kv.up && /^\d+(?:\.\d+)?$/.test(kv.up)) {
    timeNs = Math.round(Number(kv.up) * 1e9);
  } else if (kv.ts && /^\d{15,}$/.test(kv.ts)) {
    timeNs = Number(kv.ts);
  } else {
    timeNs = fallbackNowMs * 1e6;
  }

  const hostCores = Math.max(1, Math.floor(toNum(kv.ncpu) ?? 1));
  const cgVersion = kv.cg === '2' ? 2 : kv.cg === '1' ? 1 : 0;

  // CPU counter + effective core limit
  let cpu = null;
  if (cgVersion === 2) {
    const usageUs = toNum(kv.c2_us);
    let cores = hostCores;
    if (kv.c2_max) {
      const [quotaStr, periodStr] = kv.c2_max.split(/\s+/);
      const q = toNum(quotaStr), p = toNum(periodStr);
      if (q && p && q > 0 && p > 0) cores = Math.min(hostCores, q / p);
    }
    if (usageUs !== null) {
      cpu = { source: 'cgroup2', usageNs: usageUs * 1000, cores };
    }
  } else if (cgVersion === 1) {
    const usageNs = toNum(kv.c1_ns);
    const q = toNum(kv.c1_q), p = toNum(kv.c1_p);
    const cores = q && p && q > 0 && p > 0 ? Math.min(hostCores, q / p) : hostCores;
    if (usageNs !== null) {
      cpu = { source: 'cgroup1', usageNs, cores };
    }
  }
  if (!cpu && kv.pstat) {
    const nums = kv.pstat.replace(/^cpu\s+/, '').trim().split(/\s+/).map(Number).filter(Number.isFinite);
    if (nums.length >= 4) {
      const idle = nums[3] + (nums[4] ?? 0);
      const total = nums.reduce((a, b) => a + b, 0);
      cpu = { source: 'proc', total, busy: total - idle, cores: hostCores };
    }
  }

  // Memory (Working Set = usage - inactive_file for cgroups; MemTotal - MemAvailable for host)
  const hostMemTotal = toNum(kv.pm_MemTotal) ? toNum(kv.pm_MemTotal) * 1024 : null;
  const hostMemAvail = toNum(kv.pm_MemAvailable) !== null
    ? toNum(kv.pm_MemAvailable) * 1024
    : (toNum(kv.pm_MemFree) !== null
      ? ((toNum(kv.pm_MemFree) ?? 0) + (toNum(kv.pm_Buffers) ?? 0) + (toNum(kv.pm_Cached) ?? 0)) * 1024
      : null);

  let mem = null;
  if (cgVersion === 2 && toNum(kv.m2_cur) !== null) {
    const cur = toNum(kv.m2_cur);
    const rawMax = kv.m2_max === 'max' ? null : toNum(kv.m2_max);
    const limit = rawMax && (!hostMemTotal || rawMax < hostMemTotal) ? rawMax : hostMemTotal;
    const inactiveFile = toNum(kv.m2_inactive_file) ?? 0;
    const cache = toNum(kv.m2_file) ?? 0;
    const rss = toNum(kv.m2_anon) ?? Math.max(0, cur - cache);
    const workingSet = Math.max(0, cur - inactiveFile);
    if (limit && limit > 0) {
      mem = {
        source: 'cgroup2',
        used: workingSet,
        rawUsage: cur,
        limit,
        rss,
        cache,
        inactiveFile,
        pct: Math.min(100, Math.max(0, (workingSet / limit) * 100)),
      };
    }
  } else if (cgVersion === 1 && toNum(kv.m1_use) !== null) {
    const cur = toNum(kv.m1_use);
    const rawLim = toNum(kv.m1_lim);
    // Unbounded cgroup v1 limits report huge values near 2^63; clamp to hostMemTotal.
    const limit = rawLim && rawLim > 0 && (!hostMemTotal || rawLim <= hostMemTotal) ? rawLim : hostMemTotal;
    const inactiveFile = toNum(kv.m1_total_inactive_file) ?? toNum(kv.m1_inactive_file) ?? 0;
    const cache = toNum(kv.m1_total_cache) ?? toNum(kv.m1_cache) ?? 0;
    const rss = toNum(kv.m1_total_rss) ?? toNum(kv.m1_rss) ?? Math.max(0, cur - cache);
    const workingSet = Math.max(0, cur - inactiveFile);
    if (limit && limit > 0) {
      mem = {
        source: 'cgroup1',
        used: workingSet,
        rawUsage: cur,
        limit,
        rss,
        cache,
        inactiveFile,
        pct: Math.min(100, Math.max(0, (workingSet / limit) * 100)),
      };
    }
  }
  if (!mem && hostMemTotal && hostMemAvail !== null) {
    const used = Math.max(0, hostMemTotal - hostMemAvail);
    mem = {
      source: 'proc',
      used,
      rawUsage: used,
      limit: hostMemTotal,
      rss: null,
      cache: toNum(kv.pm_Cached) ? toNum(kv.pm_Cached) * 1024 : null,
      inactiveFile: null,
      pct: Math.min(100, Math.max(0, (used / hostMemTotal) * 100)),
    };
  }

  // Disk (from df -kPT / df -kP)
  let disk = null;
  if (kv.df) {
    const parts = kv.df.split('\t');
    if (parts.length >= 5) {
      const totalK = toNum(parts[0]);
      const usedK = toNum(parts[1]);
      const availK = toNum(parts[2]);
      const pctNum = toNum(String(parts[3]).replace('%', ''));
      const mount = parts[4];
      if (totalK && totalK > 0 && usedK !== null && availK !== null) {
        const pct = pctNum !== null ? pctNum : (usedK / totalK) * 100;
        const total = totalK * 1024;
        const fstype = kv.dftype || null;
        const sharedOverlay = (fstype === 'overlay' || fstype === 'overlayfs') && total >= SHARED_OVERLAY_MIN_BYTES;
        disk = {
          total,
          used: usedK * 1024,
          avail: availK * 1024,
          pct: Math.min(100, Math.max(0, pct)),
          mount,
          fstype,
          sharedOverlay,
        };
      }
    }
  }

  return { timeNs, hostCores, cgVersion, cpu, mem, disk };
}

export function computeCpuPercent(prevSample, currSample) {
  if (!prevSample?.cpu || !currSample?.cpu) return null;
  if (prevSample.cpu.source !== currSample.cpu.source) return null;
  if (currSample.cpu.source === 'proc') {
    const dTotal = currSample.cpu.total - prevSample.cpu.total;
    const dBusy = currSample.cpu.busy - prevSample.cpu.busy;
    if (dTotal <= 0 || dBusy < 0) return null;
    return Math.min(100, Math.max(0, (dBusy / dTotal) * 100));
  }
  const dtNs = currSample.timeNs - prevSample.timeNs;
  const dUsageNs = currSample.cpu.usageNs - prevSample.cpu.usageNs;
  const cores = currSample.cpu.cores || 1;
  if (dtNs <= 0 || dUsageNs < 0) return null;
  return Math.min(100, Math.max(0, (dUsageNs / (dtNs * cores)) * 100));
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const gib = 1024 ** 3;
  const mib = 1024 ** 2;
  const tib = 1024 ** 4;
  if (bytes >= tib) return `${(bytes / tib).toFixed(2)}T`;
  if (bytes >= gib * 100) return `${Math.round(bytes / gib)}G`;
  if (bytes >= gib) return `${(bytes / gib).toFixed(1)}G`;
  if (bytes >= mib) return `${Math.round(bytes / mib)}M`;
  return `${Math.round(bytes / 1024)}K`;
}

export function formatCores(cores) {
  if (!Number.isFinite(cores) || cores <= 0) return '';
  return Number.isInteger(cores) ? `${cores} 核` : `${cores.toFixed(1)} 核`;
}

export function metricLevel(pct) {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return 'normal';
  if (pct >= 90) return 'crit';
  if (pct >= 75) return 'warn';
  return 'normal';
}

export function diskAvailLevel(availBytes) {
  if (availBytes === null || availBytes === undefined || !Number.isFinite(availBytes)) return 'normal';
  const gib = 1024 ** 3;
  if (availBytes < 70 * gib) return 'crit';
  if (availBytes < 100 * gib) return 'warn';
  return 'normal';
}

export function formatMetricsSummary(snapshot, machine) {
  const cpuPct = snapshot?.cpuPct ?? null;
  const memPct = snapshot?.mem?.pct ?? null;
  const diskPct = snapshot?.disk?.pct ?? null;
  const showDiskAvail = Boolean(snapshot?.disk?.sharedOverlay);

  const fmtPct = v => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${Math.round(v)}%`);
  const availText = showDiskAvail ? formatBytes(snapshot.disk.avail) : null;
  const diskText = showDiskAvail ? (availText === '—' ? '—' : `remain ${availText}`) : fmtPct(diskPct);
  const diskLevel = showDiskAvail ? diskAvailLevel(snapshot.disk.avail) : metricLevel(diskPct);
  const items = [
    { key: 'cpu', label: 'CPU', text: fmtPct(cpuPct), level: metricLevel(cpuPct) },
    { key: 'mem', label: 'MEM', text: fmtPct(memPct), level: metricLevel(memPct) },
    { key: 'disk', label: 'DISK', text: diskText, level: diskLevel },
  ];

  const lines = [`远端空间：${machine}`];
  if (snapshot?.cpu) {
    const coreInfo = formatCores(snapshot.cpu.cores);
    const scope = snapshot.cpu.source === 'proc' ? '主机' : '容器配额';
    lines.push(`CPU：${fmtPct(cpuPct)}（${scope} ${coreInfo}）`);
  }
  if (snapshot?.mem) {
    const m = snapshot.mem;
    const detail = [`Working Set ${formatBytes(m.used)} / ${formatBytes(m.limit)}`];
    if (m.rss !== null) detail.push(`RSS ${formatBytes(m.rss)}`);
    if (m.cache !== null) detail.push(`Cache ${formatBytes(m.cache)}`);
    lines.push(`内存：${fmtPct(memPct)}（${detail.join(' · ')}）`);
  }
  if (snapshot?.disk) {
    const d = snapshot.disk;
    const fsNote = d.fstype === 'overlay' || d.fstype === 'overlayfs'
      ? ` · ${d.fstype}，可能为宿主机共享盘`
      : '';
    if (showDiskAvail) {
      lines.push(`磁盘：剩余 ${formatBytes(d.avail)}（已用 ${formatBytes(d.used)} / ${formatBytes(d.total)}，${fmtPct(diskPct)}，挂载 ${d.mount}${fsNote}）`);
    } else {
      lines.push(`磁盘：${fmtPct(diskPct)}（已用 ${formatBytes(d.used)} / ${formatBytes(d.total)}，剩余 ${formatBytes(d.avail)}，挂载 ${d.mount}${fsNote}）`);
    }
  }
  if (snapshot?.error) {
    lines.push(`状态：${snapshot.error}`);
  } else {
    lines.push(`每 ${Math.round(POLL_INTERVAL_MS / 1000)} 秒刷新 · 点击立即刷新`);
  }

  return { items, tooltip: lines.join('\n') };
}
