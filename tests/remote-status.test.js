import test from 'node:test';
import assert from 'node:assert/strict';
import {
  POLL_INTERVAL_MS, PROBE_SCRIPT,
  shouldPollRemote, parseProbeOutput, computeCpuPercent, formatBytes, formatMetricsSummary, metricLevel, diskAvailLevel,
} from '../mods/remote-status/metrics.js';

test('shouldPollRemote enforces lazy polling only when an SSH space is active and focused', () => {
  const sshSpace = { id: 's-ssh', active: true, machine: 'devbox' };
  const localSpace = { id: 's-local', active: true, machine: null };
  const activeWin = { visible: true, active: true };

  assert.equal(shouldPollRemote(sshSpace, { space: 's-ssh', pane: 'p1', terminal: 'devbox/t1' }, activeWin), true);
  assert.equal(shouldPollRemote(localSpace, { space: 's-local', pane: 'p1', terminal: 't1' }, activeWin), false);
  assert.equal(shouldPollRemote({ ...sshSpace, active: false }, { space: 's-ssh' }, activeWin), false);
  assert.equal(shouldPollRemote(sshSpace, { space: 's-ssh' }, { visible: true, active: false }), false);
  assert.equal(shouldPollRemote(sshSpace, { space: 's-ssh' }, { visible: false, active: true }), false);
  assert.equal(shouldPollRemote(sshSpace, { space: 'other-space' }, activeWin), false);
  assert.equal(shouldPollRemote(sshSpace, { space: 's-ssh', pane: null, terminal: 't5' }, activeWin), false);
  assert.equal(shouldPollRemote(sshSpace, { space: 's-ssh', pane: null, terminal: 'devbox/t5' }, activeWin), true);
});

test('parseProbeOutput and computeCpuPercent handle cgroup v1 containers accurately', () => {
  const sample1Out = [
    'ts=1700000000000000000',
    'cg=1',
    'c1_q=4800000',
    'c1_p=100000',
    'c1_ns=1000000000000',
    'm1_lim=137438953472',
    'm1_use=34060406784',
    'm1_total_inactive_file=8172949504',
    'm1_total_cache=18149277696',
    'm1_total_rss=14331617280',
    'pm_MemTotal=527701388',
    'pm_MemAvailable=327870348',
    'ncpu=128',
    'df=527322552\t437200988\t90105180\t83%\t/workspace/project',
  ].join('\n');

  const sample2Out = [
    'ts=1700000002000000000', // +2s
    'cg=1',
    'c1_q=4800000',
    'c1_p=100000',
    // +14.4s CPU across 48 cores over 2s wall = 14.4 / 96 = 15%
    'c1_ns=1014400000000',
    'm1_lim=137438953472',
    'm1_use=34060406784',
    'm1_total_inactive_file=8172949504',
    'm1_total_cache=18149277696',
    'm1_total_rss=14331617280',
    'pm_MemTotal=527701388',
    'ncpu=128',
    'df=527322552\t437200988\t90105180\t83%\t/workspace/project',
  ].join('\n');

  const s1 = parseProbeOutput(sample1Out);
  const s2 = parseProbeOutput(sample2Out);
  assert.equal(s1.cpu.source, 'cgroup1');
  assert.equal(s1.cpu.cores, 48);
  assert.equal(s1.mem.source, 'cgroup1');
  assert.equal(s1.mem.limit, 137438953472);
  assert.equal(s1.mem.used, 34060406784 - 8172949504);
  assert.ok(Math.abs(s1.mem.pct - 18.8356) < 0.01);
  assert.equal(s1.disk.pct, 83);
  assert.equal(s1.disk.mount, '/workspace/project');

  const cpuPct = computeCpuPercent(s1, s2);
  assert.ok(Math.abs(cpuPct - 15) < 0.001);

  const summary = formatMetricsSummary({ cpu: s2.cpu, mem: s2.mem, disk: s2.disk, cpuPct }, 'devbox');
  assert.deepEqual(summary.items, [
    { key: 'cpu', label: 'CPU', text: '15%', level: 'normal' },
    { key: 'mem', label: 'MEM', text: '19%', level: 'normal' },
    { key: 'disk', label: 'DISK', text: '83%', level: 'warn' },
  ]);
  assert.match(summary.tooltip, /容器配额 48 核/);
  assert.match(summary.tooltip, /Working Set 24\.1G \/ 128G/);
  assert.match(summary.tooltip, /\/workspace\/project/);
});

test('parseProbeOutput and computeCpuPercent support cgroup v2 containers', () => {
  const s1 = parseProbeOutput([
    'up=100.00',
    'cg=2',
    'c2_max=800000 100000',
    'c2_us=50000000',
    'm2_max=17179869184', // 16 GiB
    'm2_cur=15032385536', // 14 GiB
    'm2_inactive_file=1073741824', // 1 GiB -> 13 GiB working set (81.25%)
    'm2_file=2147483648',
    'm2_anon=12884901888',
    'pm_MemTotal=67108864',
    'ncpu=32',
    'df=104857600\t96468992\t8388608\t92%\t/data/my space',
  ].join('\n'));
  const s2 = parseProbeOutput([
    'up=102.00',
    'cg=2',
    'c2_max=800000 100000',
    'c2_us=58000000', // +8s over 2s * 8 cores = 50%
    'm2_max=17179869184',
    'm2_cur=15032385536',
    'm2_inactive_file=1073741824',
    'ncpu=32',
    'df=104857600\t96468992\t8388608\t92%\t/data/my space',
  ].join('\n'));

  assert.equal(s1.cpu.cores, 8);
  assert.equal(computeCpuPercent(s1, s2), 50);
  assert.equal(Math.round(s1.mem.pct), 81);
  assert.equal(s1.disk.mount, '/data/my space');
  assert.equal(metricLevel(s1.disk.pct), 'crit');
});

test('parseProbeOutput falls back to /proc/stat and /proc/meminfo on non-cgroup Linux hosts', () => {
  const s1 = parseProbeOutput([
    'pstat=cpu  100 0 50 850 0 0 0 0 0 0',
    'pm_MemTotal=16777216',
    'pm_MemAvailable=4194304',
    'ncpu=4',
  ].join('\n'));
  const s2 = parseProbeOutput([
    'pstat=cpu  160 0 90 950 0 0 0 0 0 0', // +100 busy, +100 idle -> 50%
    'pm_MemTotal=16777216',
    'pm_MemAvailable=4194304',
    'ncpu=4',
  ].join('\n'));

  assert.equal(s1.cpu.source, 'proc');
  assert.equal(computeCpuPercent(s1, s2), 50);
  assert.equal(s1.mem.source, 'proc');
  assert.equal(Math.round(s1.mem.pct), 75);
  assert.equal(metricLevel(75), 'warn');
  assert.equal(formatBytes(12 * 1024 ** 3), '12.0G');
  assert.equal(formatBytes(256 * 1024 ** 2), '256M');
});

test('unbounded cgroup v1 memory limit falls back to host MemTotal and empty snapshot renders dashes', () => {
  const s = parseProbeOutput([
    'cg=1',
    'm1_lim=9223372036854771712',
    'm1_use=4294967296',
    'm1_total_inactive_file=0',
    'pm_MemTotal=16777216', // 16 GiB
    'ncpu=8',
  ].join('\n'));
  assert.equal(s.mem.limit, 16777216 * 1024);
  assert.equal(Math.round(s.mem.pct), 25);

  const empty = formatMetricsSummary(null, 'devbox');
  assert.deepEqual(empty.items.map(i => i.text), ['—', '—', '—']);
});

test('parseProbeOutput prefers monotonic /proc/uptime over wall-clock ts', () => {
  const s = parseProbeOutput([
    'ts=1796200000000000000',
    'up=1234.56',
    'ncpu=4',
  ].join('\n'));
  assert.equal(s.timeNs, 1234560000000);
});

test('shared-host cgroup v2 sample, large overlay disk remaining display, and 3s refresh interval are formatted accurately', () => {
  assert.equal(POLL_INTERVAL_MS, 3000);
  const s1 = parseProbeOutput([
    'up=27834190.00',
    'cg=2',
    'c2_us=6029000000',
    'c2_max=4800000 100000',
    'm2_cur=492904448',
    'm2_max=206158430208',
    'm2_anon=196186112',
    'm2_file=46100480',
    'm2_inactive_file=13328384',
    'pm_MemTotal=2376812484',
    'pm_MemAvailable=1185623120',
    'ncpu=48',
    'dftype=overlay',
    'df=3574859848\t2745421740\t647770476\t81%\t/',
  ].join('\n'));
  const s2 = parseProbeOutput([
    'up=27834193.00',
    'cg=2',
    // +14.4s CPU over 3s across 48 cores => 14.4 / 144 = 10%
    'c2_us=6043400000',
    'c2_max=4800000 100000',
    'm2_cur=492904448',
    'm2_max=206158430208',
    'm2_anon=196186112',
    'm2_file=46100480',
    'm2_inactive_file=13328384',
    'pm_MemTotal=2376812484',
    'pm_MemAvailable=1185623120',
    'ncpu=48',
    'dftype=overlay',
    'df=3574859848\t2745421740\t647770476\t81%\t/',
  ].join('\n'));

  assert.equal(s2.cpu.source, 'cgroup2');
  assert.equal(s2.cpu.cores, 48);
  assert.equal(s2.mem.source, 'cgroup2');
  assert.equal(s2.mem.limit, 206158430208);
  assert.equal(s2.disk.fstype, 'overlay');
  assert.equal(s2.disk.sharedOverlay, true);
  assert.ok(Math.abs(computeCpuPercent(s1, s2) - 10) < 0.001);

  const summary = formatMetricsSummary(
    { cpu: s2.cpu, mem: s2.mem, disk: s2.disk, cpuPct: computeCpuPercent(s1, s2) },
    'dev-container',
  );
  assert.deepEqual(summary.items[2], { key: 'disk', label: 'DISK', text: 'remain 618G', level: 'normal' });
  assert.equal(diskAvailLevel(110 * 1024 ** 3), 'normal');
  assert.equal(diskAvailLevel(80 * 1024 ** 3), 'warn');
  assert.equal(diskAvailLevel(60 * 1024 ** 3), 'crit');
  assert.match(summary.tooltip, /容器配额 48 核/);
  assert.match(summary.tooltip, /\/ 192G/);
  assert.match(summary.tooltip, /磁盘：剩余 618G/);
  assert.match(summary.tooltip, /overlay，可能为宿主机共享盘/);
  assert.match(summary.tooltip, /每 3 秒刷新/);
  assert.match(PROBE_SCRIPT, /\/proc\/1\/cgroup/);
  assert.match(PROBE_SCRIPT, /\/proc\/self\/cgroup/);

  // Smaller dedicated overlay volumes (< 1 TiB) keep percentage display.
  const dedicatedOverlay = parseProbeOutput([
    'cg=1',
    'ncpu=16',
    'dftype=overlay',
    'df=263113732\t243599096\t19498252\t93%\t/',
  ].join('\n'));
  assert.equal(dedicatedOverlay.disk.sharedOverlay, false);
  const dedicatedSummary = formatMetricsSummary({ disk: dedicatedOverlay.disk }, 'devbox');
  assert.deepEqual(dedicatedSummary.items[2], { key: 'disk', label: 'DISK', text: '93%', level: 'crit' });
});
