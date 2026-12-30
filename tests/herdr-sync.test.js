import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  applySyncedUiPrefs,
  buildLocalHandoff,
  extractSyncedUiPrefs,
  formatHandoffs,
  hashUiPrefs,
  parseSyncOutput,
} from '../mods/cloud-sync/model.js';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const SYNC_BIN = path.join(REPO_ROOT, 'bin', 'herdr-sync');

function makeSharedStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    read: (k) => map.get(k),
    write: (k, v) => map.set(k, v),
  };
}

function createFakeServer() {
  const state = {
    unionId: 'ou_test_user',
    revision: 0,
    machines: new Map(), // name -> record
    uiPrefs: {
      machinesOrder: [],
      machineAliases: {},
      spaceColors: {},
      agentsSpaceOrder: [],
      updatedAtMs: 0,
    },
    handoffs: new Map(), // deviceId -> record
    updatedAtMs: 0,
    syncCalls: [],
  };

  const validToken = 'hs_test_secret_token_1234';

  function buildProfile() {
    return {
      unionId: state.unionId,
      revision: state.revision,
      machines: [...state.machines.values()].sort((a, b) => a.name.localeCompare(b.name)),
      uiPrefs: state.uiPrefs,
      handoffs: [...state.handoffs.values()],
      updatedAtMs: state.updatedAtMs,
    };
  }

  const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    if (req.headers.authorization !== `Bearer ${validToken}`) {
      return send(401, { error: 'unauthorized' });
    }

    if (req.method === 'GET' && req.url === '/api/herdr/me') {
      return send(200, {
        unionId: state.unionId,
        name: 'Test User',
        email: 'test@example.com',
        authKind: 'token',
        deviceId: '',
        deviceName: '',
      });
    }

    if (req.method === 'GET' && req.url === '/api/herdr/profile') {
      return send(200, buildProfile());
    }

    if (req.method === 'POST' && req.url === '/api/herdr/sync') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      state.syncCalls.push(body);
      let changed = false;

      if (!body.pullOnly) {
        for (const inc of Array.isArray(body.machines) ? body.machines : []) {
          if (!inc?.name) continue;
          const cur = state.machines.get(inc.name);
          const incTs = Number(inc.updatedAtMs || 0);
          const curTs = Number(cur?.updatedAtMs || 0);
          if (!cur || incTs > curTs || (incTs === curTs && Number(inc.deletedAtMs || 0) > Number(cur.deletedAtMs || 0))) {
            state.machines.set(inc.name, { ...inc });
            changed = true;
          }
        }
        if (body.uiPrefs && Number(body.uiPrefs.updatedAtMs || 0) > Number(state.uiPrefs.updatedAtMs || 0)) {
          state.uiPrefs = {
            machinesOrder: Array.isArray(body.uiPrefs.machinesOrder) ? body.uiPrefs.machinesOrder : [],
            machineAliases: body.uiPrefs.machineAliases || {},
            spaceColors: body.uiPrefs.spaceColors || {},
            agentsSpaceOrder: Array.isArray(body.uiPrefs.agentsSpaceOrder) ? body.uiPrefs.agentsSpaceOrder : [],
            updatedAtMs: Number(body.uiPrefs.updatedAtMs),
          };
          changed = true;
        }
        if (body.handoff?.deviceId) {
          const curH = state.handoffs.get(body.handoff.deviceId);
          if (!curH || Number(body.handoff.updatedAtMs || 0) >= Number(curH.updatedAtMs || 0)) {
            state.handoffs.set(body.handoff.deviceId, { ...body.handoff });
            changed = true;
          }
        }
      }

      if (changed) {
        state.revision += 1;
        state.updatedAtMs = Date.now();
      }
      return send(200, { profile: buildProfile(), changed });
    }

    return send(404, { error: 'not found' });
  });

  return { server, state, token: validToken };
}

function createFakeDevice(rootDir, label, initialMachines = []) {
  const dir = path.join(rootDir, label);
  const appHome = path.join(dir, 'herdr-app');
  const syncCfg = path.join(dir, 'herdr-sync', 'config.json');
  const dbPath = path.join(dir, 'hc-machines.json');
  const logPath = path.join(dir, 'hc-calls.jsonl');
  const hcBin = path.join(dir, 'fake-hc');

  fs.mkdirSync(appHome, { recursive: true });
  fs.writeFileSync(dbPath, JSON.stringify({ machines: initialMachines }, null, 2));
  fs.writeFileSync(logPath, '');

  const script = `#!/usr/bin/env python3
import json, os, sys
DB = ${JSON.stringify(dbPath)}
LOG = ${JSON.stringify(logPath)}
args = sys.argv[1:]
with open(LOG, "a", encoding="utf-8") as lf:
    lf.write(json.dumps(args) + "\\n")
with open(DB, "r", encoding="utf-8") as df:
    data = json.load(df)
machines = data.get("machines", [])

if args[:2] == ["machine", "ls"]:
    print(json.dumps({"machines": machines}))
    sys.exit(0)

if args[:2] == ["machine", "add"]:
    rest = args[2:]
    via = ""
    name = ""
    session = None
    target = ""
    i = 0
    while i < len(rest):
        if rest[i] == "--via":
            via = rest[i + 1]; i += 2
        elif rest[i] == "--name":
            name = rest[i + 1]; i += 2
        elif rest[i] == "--session":
            session = rest[i + 1]; i += 2
        elif rest[i] == "--json":
            i += 1
        else:
            target = rest[i]; i += 1
    if via:
        rec = {"name": name, "target": via, "via": True, "session": session, "temporary": False}
    else:
        rec = {"name": name or target, "target": target or name, "via": False, "session": session, "temporary": False}
    if rec["name"] == "cloudide-fail":
        sys.stderr.write("ssh config missing\\n")
        sys.exit(1)
    machines = [m for m in machines if m.get("name") != rec["name"]]
    machines.append(rec)
    with open(DB, "w", encoding="utf-8") as df:
        json.dump({"machines": machines}, df)
    print(json.dumps(rec))
    sys.exit(0)

if args[:2] == ["machine", "rm"]:
    name = args[2]
    machines = [m for m in machines if m.get("name") != name]
    with open(DB, "w", encoding="utf-8") as df:
        json.dump({"machines": machines}, df)
    print(json.dumps({"removed": name}))
    sys.exit(0)

sys.stderr.write(f"unsupported fake hc args: {args}\\n")
sys.exit(2)
`;
  fs.writeFileSync(hcBin, script, { mode: 0o755 });

  return {
    dir,
    appHome,
    syncCfg,
    dbPath,
    logPath,
    hcBin,
    env: {
      ...process.env,
      HERDR_SYNC_CONFIG: syncCfg,
      HERDR_APP_HOME: appHome,
      HC_BIN: hcBin,
    },
    readMachines() {
      return JSON.parse(fs.readFileSync(dbPath, 'utf8')).machines;
    },
    writeMachines(list) {
      fs.writeFileSync(dbPath, JSON.stringify({ machines: list }, null, 2));
    },
    readCalls() {
      return fs
        .readFileSync(logPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
    async run(args) {
      return execFileAsync(SYNC_BIN, args, { env: this.env });
    },
  };
}

test('model whitelist extracts only allowed shared keys and excludes private state', () => {
  const store = makeSharedStore({
    'machines.order': ['__local__', 'cloudide-a', 'cloudide-a', ''],
    'machine.aliases': { 'cloudide-a': ' 搜索机 ', empty: '   ' },
    'space.colors': { sp1: 'blue', sp2: 'green' },
    'agents.spaceOrder': ['sp1', 'sp2'],
    'new-menu.agents': ['secret-agent'],
    'herdr.modsUpdater.state.v1': { latestCommit: 'abc' },
    'herdr.machineReconnect.v1': { hosts: ['x'] },
    'done-inbox.items': [{ title: 'private' }],
    'file-search.recent-files.v1': ['/Users/me/secret.txt'],
  });

  const extracted = extractSyncedUiPrefs(store.read);
  assert.deepEqual(extracted, {
    machinesOrder: ['__local__', 'cloudide-a'],
    machineAliases: { 'cloudide-a': '搜索机' },
    spaceColors: { sp1: 'blue', sp2: 'green' },
    agentsSpaceOrder: ['sp1', 'sp2'],
  });

  const h1 = hashUiPrefs(extracted);
  const h2 = hashUiPrefs({
    spaceColors: { sp2: 'green', sp1: 'blue' },
    agentsSpaceOrder: ['sp1', 'sp2'],
    machineAliases: { 'cloudide-a': '搜索机' },
    machinesOrder: ['__local__', 'cloudide-a'],
  });
  assert.equal(h1, h2);
});

test('applySyncedUiPrefs applies updates, preserves unrelated keys, and guards loops', () => {
  const store = makeSharedStore({
    'done-inbox.items': ['keep-me'],
    'machines.order': ['__local__'],
  });
  const writes = [];
  const trackedWrite = (k, v) => {
    writes.push([k, v]);
    store.write(k, v);
  };

  const cloud = {
    machinesOrder: ['__local__', 'cloudide-ws1'],
    machineAliases: { 'cloudide-ws1': '样本机' },
    spaceColors: { sp1: 'amber' },
    agentsSpaceOrder: ['sp1'],
    updatedAtMs: 1798540000000,
  };

  const first = applySyncedUiPrefs(cloud, store.read, trackedWrite, '');
  assert.equal(first.applied, true);
  assert.deepEqual(store.read('done-inbox.items'), ['keep-me']);
  assert.deepEqual(store.read('machine.aliases'), { 'cloudide-ws1': '样本机' });
  assert.deepEqual(store.read('machines.order'), ['__local__', 'cloudide-ws1']);

  // Calling again with same cloud prefs does not rewrite.
  writes.length = 0;
  const second = applySyncedUiPrefs(cloud, store.read, trackedWrite, first.hash);
  assert.equal(second.applied, false);
  assert.equal(writes.length, 0);

  // Even if local diverged later, loop guard prevents re-applying identical cloud snapshot.
  store.write('machines.order', ['__local__', 'local-change']);
  const guarded = applySyncedUiPrefs(cloud, store.read, trackedWrite, first.hash);
  assert.equal(guarded.applied, false);
  assert.equal(guarded.reason, 'already-applied');
  assert.deepEqual(store.read('machines.order'), ['__local__', 'local-change']);
});

test('formatHandoffs labels current device and puts other devices first by recency', () => {
  const now = 1_798_540_120_000;
  const items = formatHandoffs(
    [
      { deviceId: 'dev_a', deviceName: 'MacBook', machine: 'cloudide-1', spaceId: 'sp1', tabId: 't1', updatedAtMs: now - 60_000 },
      { deviceId: 'dev_b', deviceName: 'Studio', machine: '', spaceId: 'sp2', tabId: 't2', updatedAtMs: now - 10_000 },
      { deviceId: 'dev_c', deviceName: 'Laptop', machine: 'ssh-box', spaceId: 'sp3', tabId: 't3', updatedAtMs: now - 5_000 },
    ],
    'dev_b',
    now,
  );
  assert.deepEqual(
    items.map((x) => [x.deviceId, x.displayDevice, x.isCurrentDevice, x.locationLabel]),
    [
      ['dev_c', 'Laptop', false, 'ssh-box'],
      ['dev_a', 'MacBook', false, 'cloudide-1'],
      ['dev_b', 'Studio (本机)', true, '本机'],
    ],
  );
  assert.equal(items[0].relativeTime, '刚刚');
  assert.equal(items[1].relativeTime, '1 分钟前');

  const local = buildLocalHandoff(
    { space: 'sp9', tab: 'tab4', pane: 'p1' },
    [{ id: 'sp9', machine: 'cloudide-9' }],
    { deviceId: 'dev_b', deviceName: 'Studio' },
    now,
  );
  assert.deepEqual(local, {
    deviceId: 'dev_b',
    deviceName: 'Studio',
    machine: 'cloudide-9',
    spaceId: 'sp9',
    tabId: 'tab4',
    paneId: 'p1',
    updatedAtMs: now,
  });

  const parsed = parseSyncOutput('{"ok":true,"revision":7,"added":["a"],"removed":[],"errors":[],"warnings":[],"handoffs":[]}');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.revision, 7);
  assert.deepEqual(parsed.added, ['a']);
});

test('herdr-sync CLI end-to-end across Device A and Device B', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-sync-test-'));
  const { server, state, token } = createFakeServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const devA = createFakeDevice(tmpRoot, 'device-a', [
      { name: 'cloudide-ws1', target: 'cloudide-ws1', via: false, session: null, temporary: false },
      { name: 'devbox-via', target: 'ssh -p 2222 user@10.0.0.9', via: true, session: 'main', temporary: false },
      { name: 'ephemeral-tmp', target: 'tmp-box', via: false, session: null, temporary: true },
    ]);
    const devB = createFakeDevice(tmpRoot, 'device-b', []);

    // Device A unrelated shared keys must NEVER be synced; whitelisted keys MUST be synced.
    fs.writeFileSync(
      path.join(devA.appHome, 'shared.json'),
      JSON.stringify({
        'machines.order': ['__local__', 'cloudide-ws1', 'devbox-via'],
        'machine.aliases': { 'cloudide-ws1': '搜索样本机' },
        'space.colors': { spA: 'blue' },
        'agents.spaceOrder': ['spA'],
        'done-inbox.items': ['private-inbox'],
        'file-search.recent-files.v1': ['/secret/file.py'],
      }),
    );

    // 1. Login on both devices and verify 0600 config mode
    const loginA = await devA.run(['login', '--url', baseUrl, '--token', token, '--device-name', 'MacBook-A', '--device-id', 'dev_a', '--json']);
    assert.equal(JSON.parse(loginA.stdout).ok, true);
    const modeA = fs.statSync(devA.syncCfg).mode & 0o777;
    assert.equal(modeA, 0o600);

    const loginB = await devB.run(['login', '--url', baseUrl, '--token', token, '--device-name', 'Studio-B', '--device-id', 'dev_b', '--json']);
    assert.equal(JSON.parse(loginB.stdout).ok, true);

    // 2. Device A pushes 2 non-temporary machines + UI prefs + handoff
    const handoffA = JSON.stringify({
      machine: 'cloudide-ws1',
      spaceId: 'spA',
      tabId: 'tabA',
      paneId: 'paneA',
    });
    const syncA1 = JSON.parse((await devA.run(['sync', '--handoff-json', handoffA, '--json'])).stdout);
    assert.equal(syncA1.ok, true);
    assert.equal(syncA1.changed, true);
    assert.equal(state.machines.size, 2);
    assert.equal(state.machines.has('ephemeral-tmp'), false);
    assert.equal(state.machines.get('cloudide-ws1').kind, 'cloudide');
    assert.equal(state.machines.get('devbox-via').kind, 'via');
    assert.deepEqual(state.uiPrefs.machineAliases, { 'cloudide-ws1': '搜索样本机' });
    assert.equal(state.handoffs.get('dev_a').spaceId, 'spA');

    // Device B offline shared.json has an unrelated key that MUST be preserved
    fs.writeFileSync(
      path.join(devB.appHome, 'shared.json'),
      JSON.stringify({ 'herdr.modsUpdater.state.v1': { keep: true } }),
    );

    // 3. Device B dry-run plans additions without modifying hc or shared.json
    const dryB = JSON.parse((await devB.run(['sync', '--dry-run', '--json'])).stdout);
    assert.equal(dryB.dryRun, true);
    assert.deepEqual(dryB.plannedAdd, ['cloudide-ws1', 'devbox-via']);
    assert.equal(devB.readMachines().length, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(devB.appHome, 'shared.json'), 'utf8'))['machine.aliases'], undefined);

    // 3b. Device B real sync adds both machines via fake hc, applies offline shared.json, gets handoff
    const syncB1 = JSON.parse((await devB.run(['sync', '--write-shared-offline', '--json'])).stdout);
    assert.equal(syncB1.ok, true);
    assert.deepEqual(syncB1.added, ['cloudide-ws1', 'devbox-via']);
    assert.equal(syncB1.sharedUpdated, true);
    assert.deepEqual(devB.readMachines().map((m) => m.name).sort(), ['cloudide-ws1', 'devbox-via']);

    const viaCall = devB.readCalls().find((c) => c[0] === 'machine' && c[1] === 'add' && c.includes('--via'));
    assert.ok(viaCall);
    assert.ok(viaCall.includes('ssh -p 2222 user@10.0.0.9'));
    assert.ok(viaCall.includes('--session'));
    assert.ok(viaCall.includes('main'));

    const sharedB = JSON.parse(fs.readFileSync(path.join(devB.appHome, 'shared.json'), 'utf8'));
    assert.deepEqual(sharedB['herdr.modsUpdater.state.v1'], { keep: true });
    assert.deepEqual(sharedB['machine.aliases'], { 'cloudide-ws1': '搜索样本机' });
    assert.equal(sharedB['done-inbox.items'], undefined);
    assert.equal(sharedB['file-search.recent-files.v1'], undefined);
    assert.equal(syncB1.handoffs.find((h) => h.deviceId === 'dev_a').tabId, 'tabA');

    // 4. Device A removes cloudide-ws1 -> syncs tombstone -> Device B removes it & does NOT resurrect
    devA.writeMachines(devA.readMachines().filter((m) => m.name !== 'cloudide-ws1'));
    const syncA2 = JSON.parse((await devA.run(['sync', '--json'])).stdout);
    assert.equal(syncA2.ok, true);
    assert.ok(state.machines.get('cloudide-ws1').deletedAtMs > 0);

    const syncB2 = JSON.parse((await devB.run(['sync', '--json'])).stdout);
    assert.equal(syncB2.ok, true);
    assert.deepEqual(syncB2.removed, ['cloudide-ws1']);
    assert.deepEqual(devB.readMachines().map((m) => m.name), ['devbox-via']);

    // Second sync on B does NOT resurrect cloudide-ws1
    const syncB3 = JSON.parse((await devB.run(['sync', '--json'])).stdout);
    assert.equal(syncB3.ok, true);
    assert.deepEqual(syncB3.added, []);
    assert.ok(state.machines.get('cloudide-ws1').deletedAtMs > 0);

    // 5. Partial add failure (cloudide-fail) records error with actionable hint without crashing sync
    state.machines.set('cloudide-fail', {
      id: 'm_fail',
      name: 'cloudide-fail',
      alias: '',
      kind: 'cloudide',
      target: 'cloudide-fail',
      viaCommand: '',
      session: '',
      pinned: false,
      updatedAtMs: Date.now() + 1000,
      deletedAtMs: 0,
    });
    const syncBPartial = JSON.parse((await devB.run(['sync', '--json'])).stdout);
    assert.equal(syncBPartial.ok, true);
    assert.equal(syncBPartial.errors.length, 1);
    assert.equal(syncBPartial.errors[0].name, 'cloudide-fail');
    assert.match(syncBPartial.errors[0].hint, /cloudide-cli/);
    state.machines.delete('cloudide-fail');

    // 6. Active herdr-app.sock blocks direct shared.json clobber unless --force-shared-file
    const sockFile = path.join(devB.appHome, 'herdr-app.sock');
    fs.writeFileSync(sockFile, 'fake-sock');
    state.uiPrefs = {
      machinesOrder: ['__local__', 'devbox-via'],
      machineAliases: { 'devbox-via': '跳板机' },
      spaceColors: {},
      agentsSpaceOrder: [],
      updatedAtMs: Date.now() + 5000,
    };
    const syncBBlocked = JSON.parse((await devB.run(['sync', '--write-shared-offline', '--json'])).stdout);
    assert.equal(syncBBlocked.sharedUpdated, false);
    assert.ok(syncBBlocked.warnings.some((w) => w.includes('herdr-app.sock')));
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(devB.appHome, 'shared.json'), 'utf8'))['machine.aliases']['devbox-via'],
      undefined,
    );

    // --force-shared-file overrides active socket protection and preserves unrelated keys
    const syncBForce = JSON.parse((await devB.run(['sync', '--force-shared-file', '--json'])).stdout);
    assert.equal(syncBForce.sharedUpdated, true);
    const sharedBForced = JSON.parse(fs.readFileSync(path.join(devB.appHome, 'shared.json'), 'utf8'));
    assert.deepEqual(sharedBForced['herdr.modsUpdater.state.v1'], { keep: true });
    assert.equal(sharedBForced['machine.aliases']['devbox-via'], '跳板机');

    // --shared-in never writes shared.json directly even without sock, returning cloud uiPrefs instead
    fs.unlinkSync(sockFile);
    state.uiPrefs = {
      machinesOrder: ['__local__', 'devbox-via'],
      machineAliases: { 'devbox-via': '云端跳板机' },
      spaceColors: {},
      agentsSpaceOrder: [],
      updatedAtMs: Date.now() + 10000,
    };
    const syncBSharedIn = JSON.parse(
      (await devB.run(['pull', '--shared-in', JSON.stringify({ 'machines.order': ['__local__'] }), '--json'])).stdout,
    );
    assert.equal(syncBSharedIn.sharedUpdated, false);
    assert.deepEqual(syncBSharedIn.uiPrefs.machineAliases, { 'devbox-via': '云端跳板机' });
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(devB.appHome, 'shared.json'), 'utf8'))['machine.aliases']['devbox-via'],
      '跳板机',
    );

    // status --json reports state without leaking raw bearer token
    const statusB = JSON.parse((await devB.run(['status', '--json'])).stdout);
    assert.equal(statusB.ok, true);
    assert.equal(statusB.configured, true);
    assert.equal(statusB.token, undefined);
    assert.notEqual(statusB.tokenMasked, token);
    assert.ok(statusB.lastRevision >= 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
