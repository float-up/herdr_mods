// Shared search process lifecycle. Callers own UI state and platform resources;
// all process IO, sleeping and clock access are injected (no GPUI/Node globals).
export const SEARCH_DEBOUNCE_MS = 800;
export const POLL_INTERVAL_MS = 180;
export const WORKER_TIMEOUT_MS = 40000;
export const STARTUP_TIMEOUT_MS = 10000;

export function workerArgs(source, id, options) {
  return ['-c', source, 'run', id, JSON.stringify(options)];
}

export function rpcArgs(source, id, command) {
  if (command !== 'poll' && command !== 'stop') throw new Error('Invalid search command');
  return ['-c', source, id, command];
}

export function parseRpc(result) {
  if (result.code !== 0) throw new Error(result.stderr || result.stdout || '无法连接搜索进程');
  if (result.timed_out || result.truncated) throw new Error('搜索响应超时或不完整');
  return JSON.parse(result.stdout);
}

export async function launchSearch(job, run) {
  try {
    const result = await run();
    if (result.code !== 0) job.failure = result.stderr || result.stdout || '搜索进程异常退出';
  } catch (error) { job.failure = String(error); }
  finally { job.exited = true; }
}

/** One serialized poll. Null means its owner changed during an await: discard it.
 * Native waits 180 ms every time; Web can subtract elapsed time since last poll.
 */
export async function pollSearch(job, { current, sleep, call, now = Date.now, elapsed = false }) {
  if (!current()) return null;
  if (job.polling) throw new Error('搜索正在获取结果');
  job.polling = true;
  try {
    const wait = elapsed ? Math.max(0, POLL_INTERVAL_MS - (now() - (job.lastPoll ?? 0))) : POLL_INTERVAL_MS;
    if (wait) await sleep(wait);
    if (!current()) return null;
    if (job.failure) throw new Error(job.failure);
    const batch = await call(job, 'poll');
    job.lastPoll = now();
    if (!current()) return null;
    if (batch.pending && (job.exited || now() - job.started > STARTUP_TIMEOUT_MS)) {
      throw new Error('搜索进程未就绪或连接已中断；请重试');
    }
    return batch;
  } finally { job.polling = false; }
}

/** Cancellation may arrive before the SSH worker starts. Always bounded.
 * Native has only RPC/lease cleanup; Web additionally closes its exec connection.
 */
export async function cancelSearch(job, { call, sleep, attempts = 10, delay = 100, release }) {
  try {
    for (let attempt = 0; attempt < attempts && !job.exited; attempt++) {
      if (!(await call(job, 'stop')).pending) break;
      if (!sleep) break;
      await sleep(delay);
    }
  } catch { /* Worker lease/exec timeout bounds unavailable transports. */ }
  finally { await release?.(); }
}
