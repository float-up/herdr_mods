import { REMOTE_WRITE_PY } from '../../mods/code-search-files/file-save.js';
import { WORKER_TIMEOUT_MS, workerArgs, rpcArgs, parseRpc, launchSearch, pollSearch, cancelSearch } from '../../mods/code-search/task.js';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { Notes } from './notes.js';
import { posix } from 'node:path';
import { GIT_READ_FLAGS, parseStatusZ, parseNumstatZ, buildChangeEntries, parseNameStatusZ, buildBranchEntries, parseForEachRef, pickBaseCandidates, parseDiffRows, buildUntrackedDiffRows } from '../../mods/git-changes/model.js';
import { parseBlamePorcelain, parseRemoteInfo, buildCommitUrl, extractReviewRefFromHistory, buildReviewUrl } from '../../mods/code-search-files/git-info.js';
const [filesSource, worker, rpcSource] = await Promise.all([
  readFile(new URL('./files.py', import.meta.url), 'utf8'),
  readFile(new URL('../../mods/code-search/worker.py', import.meta.url), 'utf8'),
  readFile(new URL('../../mods/code-search/rpc.py', import.meta.url), 'utf8'),
]);
const saving = new Map();
const defaultNotes = new Notes();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function text(value, max = 4096) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw new Error('参数无效');
  return value;
}
export function target(value) {
  if (!value || !text(value.root).startsWith('/')) throw new Error('请选择有效工作目录');
  const on = value.on == null ? null : text(value.on, 256);
  return { root: posix.normalize(value.root), on };
}
function filePath(value) {
  if (!text(value).startsWith('/')) throw new Error('文件必须是绝对路径');
  return posix.normalize(value);
}
export async function execute(core, argv, { root, on }, input, timeout = 12) {
  const result = await core.call('machine.exec', { argv, cwd: root, on, timeout,
    ...(input === undefined ? {} : { input: Buffer.from(input).toString('base64') }) });
  return { ...result, stdout: Buffer.from(result.stdout, 'base64').toString('utf8'), stderr: Buffer.from(result.stderr, 'base64').toString('utf8') };
}
const checked = result => {
  if (result.timed_out || result.truncated) throw new Error(result.timed_out ? '命令超时，请缩小范围' : '输出过大，已拒绝不完整结果');
  if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || '命令执行失败');
  return result.stdout;
};
export async function fileOperation(core, context, op, params) {
  const payload = { op, path: filePath(params.path), hidden: !!params.hidden };
  if (op === 'save') {
    payload.text = text(params.text, 1024 * 1024);
    if (Buffer.byteLength(payload.text) > 1024 * 1024) throw new Error('保存内容超过 1 MiB');
    if (!/^[a-f0-9]{64}$/.test(params.expected)) throw new Error('缺少文件版本，请重新打开');
    payload.expected = params.expected; payload.force = params.force === true;
  }
  const run = async () => {
    const argv = op === 'save' ? ['python3', '-c', REMOTE_WRITE_PY, 'stdin'] : ['python3', '-c', filesSource];
    const result = await execute(core, argv, context, JSON.stringify(payload));
    if (result.truncated || result.timed_out) checked(result);
    const value = JSON.parse(result.stdout);
    if (value.error) throw Object.assign(new Error(value.error), { code: value.code });
    return value;
  };
  if (op !== 'save') return run();
  const key = JSON.stringify([context.on, payload.path]), previous = saving.get(key) || Promise.resolve();
  const job = previous.catch(() => {}).then(run); saving.set(key, job);
  try { return await job; } finally { if (saving.get(key) === job) saving.delete(key); }
}
async function git(core, context, args, optional = false) {
  const result = await execute(core, ['git', ...GIT_READ_FLAGS, ...args], context);
  return optional && result.code !== 0 ? '' : checked(result);
}
export async function changes(core, context, params) {
  const root = (await git(core, context, ['rev-parse', '--show-toplevel'])).trim();
  context = { ...context, root };
  const status = parseStatusZ(await git(core, context, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all']));
  const branch = (await git(core, context, ['branch', '--show-current'])).trim();
  const [head, refs] = await Promise.all([
    git(core, context, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], true),
    git(core, context, ['for-each-ref', '--format=%(refname:short)\t%(objectname)', 'refs/heads', 'refs/remotes']),
  ]);
  const candidates = pickBaseCandidates(branch, head, parseForEachRef(refs));
  const base = candidates.includes(params.base) ? params.base : candidates[0];
  if (params.mode === 'branch') {
    if (!base) throw new Error('未找到基线分支，请先创建 main/master 或配置 origin/HEAD');
    const mergeBase = (await git(core, context, ['merge-base', base, 'HEAD'])).trim();
    const [names, stats] = await Promise.all([
      git(core, context, ['diff', '--no-renames', '--name-status', '-z', mergeBase, '--']),
      git(core, context, ['diff', '--no-renames', '--numstat', '-z', mergeBase, '--']),
    ]);
    return { root, branch, base, candidates, mergeBase, entries: buildBranchEntries(parseNameStatusZ(names), parseNumstatZ(stats), status) };
  }
  const [staged, unstaged] = await Promise.all([
    git(core, context, ['diff', '--no-renames', '--numstat', '-z', '--cached', '--']),
    git(core, context, ['diff', '--no-renames', '--numstat', '-z', '--']),
  ]);
  return { root, branch, base, candidates, entries: buildChangeEntries(status, parseNumstatZ(staged), parseNumstatZ(unstaged)) };
}
export async function diff(core, context, params) {
  const path = text(params.path);
  if (!path || posix.isAbsolute(path) || path.split('/').includes('..')) throw new Error('无效 Git 路径');
  if (params.untracked) {
    const file = await fileOperation(core, context, 'read', { path: posix.join(context.root, path) });
    return buildUntrackedDiffRows(file.text);
  }
  const extra = params.section === 'staged' ? ['--cached'] : [];
  if (params.mergeBase) {
    if (!/^[a-f0-9]{40,64}$/.test(params.mergeBase)) throw new Error('无效基线');
    extra.push(params.mergeBase);
  }
  return parseDiffRows(await git(core, context, ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--unified=3', ...extra, '--', path]));
}
export async function blame(core, context, params) {
  const path = filePath(params.path);
  const scoped = { ...context, root: posix.dirname(path) };
  const line = Math.max(1, Math.min(1000000, Math.trunc(Number(params.line) || 1)));
  const raw = await git(core, scoped, ['blame', '--porcelain', '-L', `${line},${line}`, '--', posix.basename(path)]);
  const parsed = parseBlamePorcelain(raw);
  const remote = parseRemoteInfo(await git(core, scoped, ['remote', 'get-url', 'origin'], true));
  const info = Object.values(parsed.lines || {})[0];
  let commitUrl = null, reviewUrl = null;
  if (info?.committed && remote) {
    commitUrl = buildCommitUrl(remote, info.sha);
    const message = await git(core, scoped, ['show', '-s', '--format=%B', info.sha], true);
    let ref = extractReviewRefFromHistory(message, '', remote);
    if (!ref) ref = extractReviewRefFromHistory('', await git(core, scoped, ['log', '--ancestry-path', '--merges', '--reverse', '-n', '5', '--format=%B%x1e', `${info.sha}..HEAD`], true), remote);
    if (ref) reviewUrl = buildReviewUrl(remote, ref.number, ref.kind);
  }
  return { line, info, commitUrl, reviewUrl };
}
export class Features {
  constructor(coreFactory, notes = defaultNotes) { this.coreFactory = coreFactory; this.notes = notes; this.connections = new Set(); this.search = null; this.closed = false; }
  async withCore(action) {
    if (this.closed || this.connections.size >= 6) throw new Error('请求过多，请稍后再试');
    const core = this.coreFactory(); this.connections.add(core);
    try { await core.ready; return await action(core); } finally { this.connections.delete(core); core.close(); }
  }
  async searchRpc(task, command) {
    const control = task.control ??= this.coreFactory();
    await control.ready;
    return parseRpc(await execute(control, ['python3', ...rpcArgs(rpcSource, task.id, command)], task.context, undefined, 3));
  }
  async call(op, params) {
    if (this.closed) throw new Error('连接已关闭');
    if (op === 'terminal.end') {
      const terminal = text(params.terminal, 256);
      return this.withCore(core => core.call('terminal.kill', { terminal }));
    }
    if (['notes.list', 'notes.save', 'notes.remove'].includes(op)) return this.notes.call(op, params);
    if (op === 'search.stop') { this.stopSearch(); return {}; }
    const context = target(params.target);
    if (op === 'search.start') {
      this.stopSearch();
      const query = text(params.query, params.mode === 'files' ? 256 : 4096);
      if (!query.trim()) return { token: null };
      const core = this.coreFactory(), token = randomBytes(16).toString('hex');
      const task = { core, token, id: token, context, started: Date.now() }; this.search = task;
      void launchSearch(task, async () => {
        await core.ready;
        if (this.search !== task) return { code: 0 };
        const options = { root: context.root, query, mode: params.mode === 'files' ? 'files' : 'text' };
        for (const key of ['case', 'regex', 'word', 'hidden', 'ignored']) options[key] = !!params[key];
        for (const key of ['include', 'exclude']) options[key] = text(params[key] || '').split(/[;\n]/).map(s => s.trim()).filter(Boolean).slice(0, 64);
        // Separate connection: cancelling closes this exec and kills its rg process tree.
        return execute(core, ['python3', ...workerArgs(worker, token, options)], context, undefined, WORKER_TIMEOUT_MS / 1000);
      });
      task.timer = setTimeout(() => { if (this.search === task) this.stopSearch(); }, 43000);
      return { token };
    }
    if (op === 'search.poll') {
      const task = this.search;
      if (!task || task.token !== params.token) return { done: true, rows: [], reason: 'cancelled' };
      let value;
      try { value = await pollSearch(task, {
        current: () => this.search === task, sleep, elapsed: true,
        call: (job, command) => this.searchRpc(job, command),
      }); } catch (error) { if (this.search === task) this.stopSearch(); throw error; }
      if (!value) return { done: true, rows: [], reason: 'cancelled' };
      if (value.done && this.search === task) { clearTimeout(task.timer); this.search = null; task.control?.close(); task.core.close(); }
      return value;
    }
    return this.withCore(async core => {
      if (['files.list', 'files.read', 'files.save'].includes(op)) return fileOperation(core, context, op.split('.')[1], params);
      if (op === 'git.changes') return changes(core, context, params);
      if (op === 'git.diff') return diff(core, context, params);
      if (op === 'git.blame') return blame(core, context, params);
      throw new Error('未知功能');
    });
  }
  stopSearch() {
    const task = this.search; if (!task) return;
    clearTimeout(task.timer); this.search = null;
    // Ask the worker to kill/wait rg and unlink its socket, then close its exec connection.
    // The worker can still be booting when cancellation arrives.
    if (task.control?.closed) task.control = null;
    void cancelSearch(task, {
      call: (job, command) => this.searchRpc(job, command),
      sleep, attempts: 4, delay: 180,
      release: () => { task.control?.close(); task.core.close(); },
    });
  }
  close() { this.closed = true; this.stopSearch(); for (const core of this.connections) core.close(); }
}
