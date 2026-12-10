import { randomBytes } from 'crypto';
import { appHome, exec } from 'herdr';
import { editorLanguageFor } from './syntax.js';

// One local process per changed text snapshot, with a hard exec deadline. The
// source travels only over authenticated loopback, never argv, disk or SSH.
let active = null;
export async function loadSyntax(text, path, cx, current) {
  while (active && Date.now() < active.expires) {
    await cx.sleep(40);
    if (!current()) return null;
  }
  if (!current()) return null;
  const pending = runSyntax(text, path, cx, current);
  // A destroyed Mod's task can stop at its next cx callback. The lease also
  // clears that abandoned slot after the host's process timeout.
  const slot = { expires: Date.now() + 16000 };
  active = slot;
  try { return await pending; }
  finally { if (active === slot) active = null; }
}

async function runSyntax(text, path, cx, current) {
  const token = randomBytes(16).toString('hex');
  const port = 49152 + (parseInt(token.slice(0, 4), 16) % 16384);
  let finished = false;
  const process = exec(`${appHome()}/bin/herdr-syntax`, [String(port), token], { timeout: 15000 })
    .then(result => { finished = true; return result; }, error => { finished = true; throw error; });
  // Attach immediately even if cancellation happens before the first request.
  process.catch(() => {});
  const body = JSON.stringify([editorLanguageFor(path), text]);
  for (let i = 0; i < 25 && current(); i++) {
    await cx.sleep(40);
    if (finished) break;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/${token}`, { method: 'POST', body });
      if (!response.ok) throw new Error(`语法解析失败 (${response.status})`);
      const spans = await response.json();
      const result = await process;
      if (result.code !== 0) throw new Error('语法解析未完成');
      if (!Array.isArray(spans) || spans.length > 60000) throw new Error('语法解析结果无效');
      let end = 0;
      return spans.map(([start, next, kind]) => {
        if (!Number.isInteger(start) || !Number.isInteger(next) || start < end || next <= start || next > text.length || typeof kind !== 'string') {
          throw new Error('语法解析位置无效');
        }
        end = next;
        return { start, end: next, kind };
      });
    } catch (error) {
      if (finished) throw new Error(`无法加载原生语法高亮：${error.message ?? error}`);
    }
  }
  if (!current()) { await process.catch(() => {}); return null; }
  const result = await process;
  throw new Error(`无法启动语法解析器 (${result.code})；请重新运行安装器`);
}
