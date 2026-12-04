import { Core } from './core.js';
import { writeVault, readVault, validateProfiles, connectionCommand } from './vault.js';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const [command, file, ...args] = process.argv.slice(2);
const key = process.env.HERDR_VAULT_KEY || process.env.HERDR_WEB_KEY;
if (!['export', 'pack', 'check'].includes(command) || !file) {
  console.log('Usage: npm run connections -- export <vault-file> [machine-name ...]\n       npm run connections -- pack <vault-file> <profiles.json>\n       npm run connections -- check <vault-file>\nKey: HERDR_VAULT_KEY (or HERDR_WEB_KEY from web/.env). Files are never overwritten.');
  process.exitCode = 1;
} else if (command === 'pack') {
  const data = validateProfiles(JSON.parse(await readFile(args[0], 'utf8')));
  await writeVault(resolve(file), data, key); console.log(`Encrypted ${data.profiles.length} connections. No plaintext files created.`);
} else if (command === 'export') {
  const core = new Core({ executable: process.env.HERDR_WEB_HC || 'hc' });
  try {
    await core.ready; const { machines } = await core.call('machine.list');
    const selected = machines.filter(m => !m.temporary && (!args.length || args.includes(m.name)));
    if (!selected.length || args.some(name => !selected.some(m => m.name === name))) throw new Error('指定连接不存在');
    const profiles = [];
    for (const m of selected) {
      if (m.via) throw new Error(`连接 ${m.name} 使用自定义 --via 命令，请用 pack 显式配置可迁移 SSH/local 目标；没有导出文件`);
      // Resolve aliases using OpenSSH without connecting; never read private key contents.
      let target = m.target, port;
      const colonPort = /^(.*):(\d+)$/.exec(target);
      if (colonPort && !target.includes(']:')) { target = colonPort[1]; port = colonPort[2]; }
      const { stdout } = await exec('ssh', ['-G', ...(port ? ['-p', port] : []), '--', target], { timeout: 10000, maxBuffer: 256 * 1024 });
      const config = new Map(stdout.split('\n').map(line => { const at = line.indexOf(' '); return [line.slice(0, at), line.slice(at + 1)]; }));
      if (config.get('proxycommand') && config.get('proxycommand') !== 'none') {
        profiles.push({ id: m.name, name: m.name, coreId: m.id, transport: 'ssh-config', alias: target, session: m.session || 'default',
          migration: { hostname: config.get('hostname'), user: config.get('user'), port: config.get('port'), proxyCommand: config.get('proxycommand'),
            requirement: '部署机器需配置同名 SSH Host、安装 ProxyCommand 依赖并自行登录；档案不会执行或自动安装保存的命令。也可在目标空间使用 local 档案。' } });
        console.log(`${m.name}: saved as ssh-config; deployment needs its SSH alias and ProxyCommand login.`);
        continue;
      }
      profiles.push({ id: m.name, name: m.name, coreId: m.id, transport: 'ssh', host: config.get('hostname'), user: config.get('user'), port: Number(config.get('port') || 22), session: m.session || 'default', ...(config.get('proxyjump') && config.get('proxyjump') !== 'none' ? { proxyJump: config.get('proxyjump') } : {}) });
    }
    await writeVault(resolve(file), { version: 1, profiles }, key);
    console.log(`Encrypted ${profiles.length} connections. SSH keys and host trust remain on the deployment machine.`);
  } finally { core.close(); }
} else {
  const data = await readVault(resolve(file), key);
  for (const profile of data.profiles) {
    const core = new Core(connectionCommand(profile, process.env.HERDR_WEB_HC || 'hc'));
    try { await core.ready; const result = await core.call('doc.get', { name: 'herdr-app' }); console.log(`${profile.name}: connected; ${result.value?.spaces?.length || 0} spaces`); }
    catch (error) { console.error(`${profile.name}: connection failed (${error.message})`); process.exitCode = 1; }
    finally { core.close(); }
  }
}
