import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import './style.css';
import { Immersive, unsupportedReason } from './immersive.js';
import { sessionLabel } from '../../mods/session-agents/names.js';

const $ = id => document.getElementById(id);
let authenticated = false, authChanged = false, socket, retry, retryCount = 0, snapshot, spaceId, tabId, directTerminal;
let panes = [], activePane, noticeTimer, requestSerial = 0, generation = 0, attaching = false, attachQueue = [];
const pending = new Map(), channels = new Map();
const button = (label, className, action, title = label) => {
  const element = document.createElement('button'); element.textContent = label; element.className = className; element.title = title;
  element.addEventListener('click', action); return element;
};
const title = terminal => {
  if (!terminal) return 'Terminal';
  const program = terminal.foreground?.name || terminal.argv?.[0]?.split('/').at(-1) || 'Terminal';
  return sessionLabel({ address: terminal.address, app: terminal.status?.app,
    title: terminal.title, program: { name: program, key: terminal.status?.app || program } },
  { ...terminal, report: { app: terminal.status?.app } }, terminal.name || program);
};
const send = value => {
  if (!immersive.ready || socket?.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > 1024 * 1024) {
    notice('连接发送队列已满，正在重新连接。请检查终端后再输入。');
    socket.close(); return;
  }
  socket.send(JSON.stringify(value));
};
function notice(message) {
  $('notice').textContent = message; $('notice').hidden = false;
  clearTimeout(noticeTimer); noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 5000);
}

const immersive = new Immersive({
  active() {
    if (!authenticated) return;
    $('gate').hidden = true; $('workspace').hidden = false; $('workspace').inert = false;
    connect();
  },
  blocked(message) {
    disconnect();
    document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
    $('workspace').hidden = true; $('workspace').inert = true; $('gate').hidden = false;
    $('gate-message').textContent = message;
    updateGate();
  },
});

function updateGate() {
  const error = unsupportedReason();
  $('login-form').hidden = authenticated || !!error;
  $('enter').hidden = !authenticated || !!error;
  if (error) $('gate-message').textContent = error;
}
$('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.submitter; submit.disabled = true;
  try {
    const response = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: $('key').value }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    authenticated = true; authChanged = true; $('key').value = '';
    $('gate-message').textContent = '密钥验证通过。点击下方按钮进入全屏并启用键盘锁定。';
    updateGate(); $('enter').focus();
  } catch (error) { $('gate-message').textContent = error.message; }
  finally { submit.disabled = false; }
});
$('enter').addEventListener('click', () => immersive.enter());
$('logout').addEventListener('click', async () => {
  try {
    const response = await fetch('/api/logout', { method: 'POST' });
    if (!response.ok) throw new Error('退出登录失败，请重试');
    authenticated = false; authChanged = true;
    immersive.block('已退出登录。');
    if (document.fullscreenElement) await document.exitFullscreen();
  } catch (error) { notice(error.message); }
});

function connect() {
  if (!immersive.ready || !authenticated) return;
  clearTimeout(retry);
  $('connection').textContent = '连接中…';
  const ws = socket = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => { if (socket !== ws) return; retryCount = 0; $('connection').textContent = '● 已连接'; };
  ws.onmessage = event => {
    if (socket !== ws || !immersive.ready) return;
    if (event.data instanceof ArrayBuffer) {
      const channel = new DataView(event.data).getUint32(0, true), pane = channels.get(channel);
      const data = new Uint8Array(event.data, 4);
      if (pane) pane.term.write(data, () => { if (socket === ws && channels.get(channel) === pane) send({ type: 'credit', channel, bytes: data.byteLength }); });
      return;
    }
    const msg = JSON.parse(event.data);
    if (msg.type === 'workspace') { snapshot = msg.value; renderNavigation(); }
    else if (msg.type === 'attached') {
      const pane = pending.get(msg.request); pending.delete(msg.request); attaching = false;
      if (!pane || pane.disposed) send({ type: 'detach', channel: msg.channel });
      else {
        pane.channel = msg.channel; pane.queued = false; channels.set(msg.channel, pane);
        pane.state.textContent = 'LIVE';
        if (pane === activePane) { pane.term.focus(); send({ type: 'focus', channel: pane.channel, active: true }); }
      }
      attachNext();
    } else if (msg.type === 'detached') {
      const pane = channels.get(msg.channel);
      if (pane) { pane.channel = null; pane.state.textContent = '连接已结束'; channels.delete(msg.channel); }
    } else if (msg.type === 'error') {
      notice(msg.message);
      if (msg.request && pending.has(msg.request)) {
        attaching = false; pending.get(msg.request).state.textContent = '连接失败'; pending.delete(msg.request); attachNext();
      }
    }
  };
  ws.onclose = async event => {
    if (socket !== ws) return;
    socket = null; clearPanes(); pending.clear(); attaching = false;
    $('connection').textContent = '连接断开 · 正在重连';
    if (event.code === 4001) {
      authenticated = false; immersive.block('登录已过期，请重新输入密钥。'); return;
    }
    if (!immersive.ready) return;
    try {
      const result = await fetch('/api/session').then(r => r.json());
      if (!result.authenticated) { authenticated = false; immersive.block('登录已过期，请重新输入密钥。'); return; }
    } catch { /* Retry when the server returns. */ }
    if (immersive.ready) retry = setTimeout(connect, Math.min(15000, 1000 * 2 ** retryCount++));
  };
  ws.onerror = () => { $('connection').textContent = '连接失败'; };
}
function disconnect() {
  clearTimeout(retry); retry = null;
  clearPanes();
  const ws = socket; socket = null; ws?.close();
  pending.clear(); attaching = false;
}

function renderNavigation() {
  if (!snapshot) return;
  const spaces = snapshot.spaces;
  if (!spaces.some(s => s.id === spaceId)) spaceId = spaces[0]?.id;
  const selected = spaces.find(s => s.id === spaceId);
  if (!selected?.tabs.some(t => t.id === tabId)) tabId = selected?.tabs[0]?.id;
  $('space-count').textContent = spaces.length;
  $('spaces').replaceChildren();
  let machine;
  for (const space of spaces) {
    if (machine !== (space.machine ?? 'local')) {
      machine = space.machine ?? 'local';
      const heading = document.createElement('div'); heading.className = 'machine'; heading.textContent = space.machine || snapshot.host;
      $('spaces').append(heading);
    }
    $('spaces').append(button(`◇  ${space.name}`, `nav-row ${space.id === spaceId && !directTerminal ? 'selected' : ''}`, () => {
      spaceId = space.id; tabId = space.tabs[0]?.id; directTerminal = null; renderNavigation();
    }, `${space.machine || '本机'} · ${space.folder}`));
  }
  const agents = snapshot.terminals.filter(t => t.status?.app || t.reported);
  $('agent-count').textContent = agents.length;
  $('agents').replaceChildren();
  for (const terminal of agents) {
    const item = button(title(terminal), `nav-row agent ${directTerminal === terminal.address ? 'selected' : ''}`, () => selectTerminal(terminal.address), `${title(terminal)} · ${terminal.address}`);
    const status = document.createElement('span'); status.className = `status ${['working', 'done', 'blocked', 'error'].includes(terminal.status?.state) ? terminal.status.state : ''}`;
    item.prepend(status); $('agents').append(item);
  }
  $('tabs').replaceChildren();
  for (const tab of selected?.tabs ?? []) {
    const first = collectTerminals(tab.root)[0];
    const label = /^\d+$/.test(tab.name) ? title(snapshot.terminals.find(t => t.address === first)) : tab.name;
    const item = button(label, `tab ${tab.id === tabId && !directTerminal ? 'selected' : ''}`, () => { tabId = tab.id; directTerminal = null; renderNavigation(); });
    item.setAttribute('role', 'tab'); item.setAttribute('aria-selected', String(tab.id === tabId && !directTerminal)); $('tabs').append(item);
  }
  if (directTerminal) $('tabs').append(button(title(snapshot.terminals.find(t => t.address === directTerminal)), 'tab selected', () => {}));
  $('location').textContent = directTerminal ? snapshot.terminals.find(t => t.address === directTerminal)?.foreground?.cwd || directTerminal : selected?.folder || '未找到工作空间';
  $('host').textContent = selected?.machine || snapshot.host;
  if (snapshot.errors.length) $('connection').textContent = '部分机器不可用';
  renderTerminals(selected?.tabs.find(t => t.id === tabId)?.root);
}

function collectTerminals(node) { return !node ? [] : node.type === 'terminal' ? [node.terminal] : (node.children ?? []).flatMap(collectTerminals); }
function selectTerminal(address) { directTerminal = address; renderNavigation(); $('picker').close(); }
let renderedKey;
function renderTerminals(root) {
  if (directTerminal) root = { type: 'terminal', terminal: directTerminal };
  const key = JSON.stringify(root);
  if (renderedKey === key && panes.length) {
    for (const pane of panes) {
      const terminal = snapshot.terminals.find(t => t.address === pane.address);
      pane.label.textContent = title(terminal);
      // Recovered core terminals get a new process; reattach after their restarted event.
      if (!pane.channel && !pane.queued && terminal?.pid && terminal.pid !== pane.pid) {
        pane.pid = terminal.pid; pane.queued = true; attachQueue.push(pane);
      }
    }
    attachNext(); return;
  }
  clearPanes(); renderedKey = key;
  if (!root) {
    const empty = document.createElement('div'); empty.className = 'empty';
    empty.append(document.createTextNode('选择一个终端，继续你的工作。'));
    empty.append(button('浏览所有会话', 'primary', showPicker)); $('terminal-area').append(empty); return;
  }
  let count = 0;
  function build(node) {
    if (node.type === 'terminal' && count++ < 8) return createPane(node.terminal);
    if (node.type === 'mod' || node.type === 'terminal') {
      const message = document.createElement('div'); message.className = 'empty';
      message.textContent = node.type === 'mod' ? `原生模块 ${node.mod} 尚未迁移到网页端。可从左侧切换 Agent 或按 ⌘/Ctrl K 选择终端。` : '当前页面最多同时连接 8 个终端。';
      return message;
    }
    const box = document.createElement('div'); box.className = `split ${node.type === 'column' ? 'vertical' : ''}`;
    for (const child of node.children ?? []) { const el = build(child); el.style.flex = `${Number(child.weight) > 0 ? child.weight : 1} 1 0`; box.append(el); }
    return box;
  }
  $('terminal-area').append(build(root));
  const renderGeneration = generation;
  requestAnimationFrame(() => {
    if (renderGeneration !== generation || !immersive.ready) return;
    for (const pane of panes) { pane.fit.fit(); pane.queued = true; attachQueue.push(pane); }
    attachNext();
  });
}

function createPane(address) {
  const element = document.createElement('section'); element.className = 'terminal-pane';
  const header = document.createElement('div'); header.className = 'pane-header';
  const label = document.createElement('span'); label.textContent = title(snapshot.terminals.find(t => t.address === address));
  const state = document.createElement('span'); state.className = 'pane-state'; state.textContent = '连接中';
  header.append(label, state);
  const mount = document.createElement('div'); mount.className = 'terminal-mount';
  const find = document.createElement('form'); find.className = 'find'; find.hidden = true;
  const input = document.createElement('input'); input.placeholder = '在终端中查找'; input.setAttribute('aria-label', '在终端中查找');
  const previous = button('↑', '', () => search.findPrevious(input.value)); previous.type = 'button';
  const next = button('↓', '', () => search.findNext(input.value)); next.type = 'button';
  const close = button('×', '', () => { find.hidden = true; term.focus(); }); close.type = 'button';
  find.append(input, previous, next, close);
  element.append(header, mount, find);
  const term = new Terminal({ cursorBlink: true, fontSize: 13, fontFamily: '"SF Mono", Menlo, Consolas, monospace', scrollback: 5000, allowProposedApi: false,
    theme: { background: '#121416', foreground: '#d4d7dd', cursor: '#d4d7dd', selectionBackground: '#414d66', black: '#24272c', red: '#e68183', green: '#a3c88c', yellow: '#e5c68e', blue: '#87a9e8', magenta: '#c49ce0', cyan: '#8bc9c7', white: '#d4d7dd' } });
  const fit = new FitAddon(), search = new SearchAddon(); term.loadAddon(fit); term.loadAddon(search);
  const pane = { element, term, fit, search, address, state, label, find, input, generation,
    pid: snapshot.terminals.find(t => t.address === address)?.pid, request: String(++requestSerial) };
  panes.push(pane);
  // xterm must be opened on a connected DOM node.
  $('terminal-area').append(element); term.open(mount);
  term.onData(data => {
    if (!pane.channel || pane.disposed) return;
    // Keep large bracketed pastes ordered without splitting a UTF-16 surrogate pair.
    for (let offset = 0; offset < data.length;) {
      let end = Math.min(data.length, offset + 12000);
      if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
      send({ type: 'input', channel: pane.channel, data: data.slice(offset, end) });
      offset = end;
    }
  });
  term.onBinary(data => { if (pane.channel && !pane.disposed) send({ type: 'input', channel: pane.channel, encoding: 'base64', data: btoa(data) }); });
  term.onResize(({ cols, rows }) => { if (pane.channel) send({ type: 'resize', channel: pane.channel, cols, rows }); });
  term.attachCustomKeyEventHandler(event => !handleKey(event, pane));
  const focus = () => {
    if (activePane && activePane !== pane) { activePane.element.classList.remove('focused'); if (activePane.channel) send({ type: 'focus', channel: activePane.channel, active: false }); }
    activePane = pane; element.classList.add('focused');
    if (pane.channel) send({ type: 'focus', channel: pane.channel, active: document.hasFocus() });
  };
  element.addEventListener('focusin', focus);
  header.addEventListener('click', () => term.focus());
  pane.observer = new ResizeObserver(() => { if (!pane.disposed && immersive.ready) fit.fit(); }); pane.observer.observe(mount);
  find.addEventListener('submit', event => { event.preventDefault(); search.findNext(input.value); });
  input.addEventListener('input', () => search.findNext(input.value, { incremental: true }));
  input.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); find.hidden = true; term.focus(); } });
  if (!activePane) focus();
  return element;
}
function attachNext() {
  if (attaching || !immersive.ready) return;
  const pane = attachQueue.shift();
  if (!pane) return;
  if (pane.disposed) { attachNext(); return; }
  attaching = true; pending.set(pane.request, pane);
  send({ type: 'attach', request: pane.request, terminal: pane.address, cols: pane.term.cols, rows: pane.term.rows });
}
function clearPanes() {
  generation++; renderedKey = undefined;
  for (const pane of panes) {
    pane.disposed = true; if (pane.channel) send({ type: 'detach', channel: pane.channel });
    pane.observer.disconnect(); pane.term.dispose();
  }
  panes = []; activePane = null; attachQueue = []; channels.clear();
  $('terminal-area').replaceChildren();
}

const handled = new WeakSet();
function handleKey(event, pane = activePane) {
  if (!immersive.ready || event.type !== 'keydown' || event.isComposing) return false;
  if (handled.has(event)) return true;
  const mod = /Mac/.test(navigator.platform) ? event.metaKey : event.ctrlKey;
  const inTerminal = event.target?.closest?.('.xterm');
  const key = event.key.toLowerCase();
  let action;
  if (mod && key === 'k' && !event.shiftKey) action = showPicker;
  else if (mod && key === 'f') action = () => { if (pane) { pane.find.hidden = false; pane.input.focus(); pane.input.select(); } };
  else if (event.ctrlKey && event.shiftKey && ['[', ']', '{', '}'].includes(key)) action = () => {
    const tabs = snapshot?.spaces.find(s => s.id === spaceId)?.tabs ?? [];
    if (tabs.length) { const next = (tabs.findIndex(t => t.id === tabId) + (['[', '{'].includes(key) ? -1 : 1) + tabs.length) % tabs.length; tabId = tabs[next].id; directTerminal = null; renderNavigation(); }
  };
  else if (pane && inTerminal && (event.metaKey || event.ctrlKey && event.shiftKey) && key === 'c' && pane.term.hasSelection()) action = () => navigator.clipboard.writeText(pane.term.getSelection()).catch(() => notice('无法访问剪贴板'));
  else if (pane && inTerminal && (event.metaKey || event.ctrlKey && event.shiftKey) && key === 'v') action = async () => {
    try { const text = await navigator.clipboard.readText(); if (immersive.ready && !pane.disposed) pane.term.paste(text); } catch { notice('请允许浏览器读取剪贴板'); }
  };
  // Reserved browser actions have no destructive terminal equivalent in this release.
  else if (mod && ['w', 'n', 't', 'r', 'l', 'p', 's'].includes(key)) action = () => notice('该快捷键尚未提供网页操作；按 ⌘/Ctrl K 切换现有会话。');
  if (!action) return false;
  handled.add(event); event.preventDefault(); event.stopPropagation(); action(); return true;
}
document.addEventListener('keydown', event => handleKey(event), true);
for (const name of ['focus', 'blur']) window.addEventListener(name, () => { if (activePane?.channel) send({ type: 'focus', channel: activePane.channel, active: name === 'focus' }); });
$('refresh').addEventListener('click', () => send({ type: 'refresh' }));
$('help').addEventListener('click', () => $('help-dialog').showModal());
document.querySelectorAll('.close-dialog').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
document.querySelectorAll('dialog').forEach(dialog => dialog.addEventListener('close', () => activePane?.term.focus()));
function showPicker() { if (!$('picker').open) $('picker').showModal(); $('session-query').value = ''; renderPicker(); $('session-query').focus(); }
function renderPicker() {
  const query = $('session-query').value.toLowerCase(); $('session-results').replaceChildren();
  for (const terminal of snapshot?.terminals.filter(t => `${title(t)} ${t.address} ${t.foreground?.cwd || t.cwd}`.toLowerCase().includes(query)).slice(0, 100) ?? []) {
    $('session-results').append(button(`${title(terminal)}  ·  ${terminal.address}`, 'session-result', () => selectTerminal(terminal.address)));
  }
}
$('session-query').addEventListener('input', renderPicker);
$('session-query').addEventListener('keydown', event => { if (event.key === 'Enter') document.querySelector('#session-results button')?.click(); });
updateGate();
fetch('/api/session').then(r => r.json()).then(result => { if (!authChanged) { authenticated = result.authenticated; updateGate(); } }).catch(() => { if (!authChanged) $('gate-message').textContent = '无法连接服务，请稍后重试。'; });
