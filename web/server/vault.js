import { scrypt, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
const derive = promisify(scrypt);
const AAD = Buffer.from('herdr-web-connections:v1');
const LIMIT = 2 * 1024 * 1024;
export function validateProfiles(data) {
  if (data?.version !== 1 || !Array.isArray(data.profiles) || data.profiles.length < 1 || data.profiles.length > 64) throw new Error('连接档案格式无效');
  const ids = new Set();
  const str = (value, max = 512) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\0\r\n]/.test(value);
  for (const p of data.profiles) {
    if (!str(p.id, 128) || !/^[\w.-]+$/.test(p.id) || ids.has(p.id) || !str(p.name, 128)) throw new Error('连接档案 ID 无效');
    ids.add(p.id);
    if (p.transport === 'ssh') {
      if (!str(p.host) || !/^[a-zA-Z0-9._:\[\]-]+$/.test(p.host) || p.host.startsWith('-')) throw new Error('SSH 主机名无效');
      if (p.user && (!str(p.user, 128) || !/^[\w.-]+$/.test(p.user))) throw new Error('SSH 用户名无效');
      if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535) throw new Error('SSH 端口无效');
      if (p.proxyJump && (!str(p.proxyJump) || !/^[\w.@,:\[\]-]+$/.test(p.proxyJump) || p.proxyJump.startsWith('-'))) throw new Error('跳板机参数无效');
      if (p.identityFile && (!str(p.identityFile, 4096) || !p.identityFile.startsWith('/'))) throw new Error('密钥文件路径必须是部署机器上的绝对路径');
    } else if (p.transport === 'ssh-config') {
      if (!str(p.alias, 256) || !/^[\w.-]+$/.test(p.alias) || p.alias.startsWith('-')) throw new Error('SSH 别名无效');
    } else if (p.transport !== 'local') throw new Error('只支持 SSH、ssh-config 或 local 档案');
    if (p.session && (!str(p.session, 128) || !/^[\w.-]+$/.test(p.session))) throw new Error('core session 无效');
  }
  return data;
}
export async function encryptVault(data, password) {
  validateProfiles(data);
  if (typeof password !== 'string' || password.length < 16 || password.length > 4096) throw new Error('档案密钥至少 16 字符');
  const salt = randomBytes(16), iv = randomBytes(12);
  const key = await derive(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv); cipher.setAAD(AAD);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
    return JSON.stringify({ format: 'herdr-web-vault', version: 1, kdf: 'scrypt-32768-8-1', salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') });
  } finally { key.fill(0); }
}
export async function decryptVault(raw, password) {
  if (Buffer.byteLength(raw) > LIMIT || typeof password !== 'string' || password.length < 16 || password.length > 4096) throw new Error('档案或密钥无效');
  let value; try { value = JSON.parse(raw); } catch { throw new Error('档案格式无效'); }
  if (value.format !== 'herdr-web-vault' || value.version !== 1 || value.kdf !== 'scrypt-32768-8-1') throw new Error('不支持的档案格式');
  const bytes = (name, length) => { const data = Buffer.from(value[name] || '', 'base64'); if (data.length !== length) throw new Error('档案损坏'); return data; };
  const salt = bytes('salt', 16), iv = bytes('iv', 12), tag = bytes('tag', 16);
  const key = await derive(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, iv); cipher.setAAD(AAD); cipher.setAuthTag(tag);
    const plain = Buffer.concat([cipher.update(Buffer.from(value.ciphertext || '', 'base64')), cipher.final()]);
    try { return validateProfiles(JSON.parse(plain.toString('utf8'))); } finally { plain.fill(0); }
  } catch { throw new Error('档案密钥错误或文件已被篡改'); }
  finally { key.fill(0); }
}
export async function readVault(path, password) {
  const file = await readFile(path); if (file.length > LIMIT) throw new Error('档案过大');
  return decryptVault(file.toString(), password);
}
export async function writeVault(path, data, password) {
  const raw = await encryptVault(data, password); await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, raw, { flag: 'wx', mode: 0o600 });
}
export function connectionCommand(profile, hc = 'hc') {
  validateProfiles({ version: 1, profiles: [profile] });
  if (profile.transport === 'local') return { executable: hc, args: ['connect', ...(profile.session ? ['--session', profile.session] : [])] };
  // Match the core's Unix installation lookup; noninteractive SSH PATH often omits ~/.local/bin.
  const remote = `sh -c 'p=$(command -v herdr-core) || p=$HOME/.local/bin/herdr-core; [ -x "$p" ] || p=$HOME/.local/bin/hc; exec "$p" connect${profile.session ? ` --session ${profile.session}` : ''}'`;
  if (profile.transport === 'ssh-config') return { executable: 'ssh', expectedCoreId: profile.coreId, args: ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10', '-o', 'ForwardAgent=no', '--', profile.alias, remote] };
  const args = ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2', '-o', 'ForwardAgent=no', '-p', String(profile.port)];
  if (profile.user) args.push('-l', profile.user);
  if (profile.proxyJump) args.push('-J', profile.proxyJump);
  if (profile.identityFile) args.push('-i', profile.identityFile);
  // Remote command contains only constant words and a validated session token.
  args.push('--', profile.host, remote);
  return { executable: 'ssh', args, expectedCoreId: profile.coreId };
}
