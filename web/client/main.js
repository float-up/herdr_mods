import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import './style.css';
import { Immersive, unsupportedReason } from './immersive.js';
import { sessionLabel } from '../../mods/session-agents/names.js';
import { agentGroups } from './navigation.js';
import { initSidebar } from './sidebar.js';
import { icon } from './icons.js';
import { FeatureUI } from './features.js';

const $ = id => document.getElementById(id);
let authenticated = false, authChanged = false, socket, retry, retryCount = 0, snapshot, spaceId, tabId, directTerminal;
let panes = [], activePane, noticeTimer, requestSerial = 0, generation = 0, attaching = false, attachQueue = [];
const pending = new Map(), channels = new Map();
const foldedGroups = new Set();
let navigationGroups = [];
let connectedProfile;
initSidebar();
for (const [id, name] of [['logout', 'logout'], ['help', 'keyboard'], ['refresh', 'refresh']]) $(id).append(icon(name));
$('quick-switch').prepend(icon('search'));
$('quick-switch').querySelector('kbd').textContent = /Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
$('quick-switch').addEventListener('click', showPicker);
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
    const profile = $('connection-profile').value || 'local';
    if (connectedProfile && connectedProfile !== profile) {
      if (featureUI.files.dirty() || !featureUI.notes.edit.hidden) {
        immersive.block('切换连接前，请返回原连接保存或放弃未保存的文件与便签。'); return;
      }
      featureUI.files.editor?.destroy(); featureUI.files.editor = null; featureUI.files.file = null;
      featureUI.files.node.hidden = true; featureUI.changes.close();
      snapshot = null; spaceId = tabId = directTerminal = null; foldedGroups.clear();
      for (const id of ['spaces', 'agents', 'tabs']) $(id).replaceChildren();
    }
    connectedProfile = profile;
    $('gate').hidden = true; $('workspace').hidden = false; $('workspace').inert = false;
    document.documentElement.classList.toggle('limited-mode', immersive.mode === 'limited');
    $('mode-label').textContent = immersive.mode === 'limited' ? '受限模式' : '沉浸模式';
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
function featureContext() {
  const terminal = snapshot?.terminals.find(t => t.address === (directTerminal || activePane?.address));
  const space = snapshot?.spaces.find(s => s.id === spaceId);
  const address = terminal?.address || '';
  const on = address.includes('/') ? address.slice(0, address.lastIndexOf('/')) : terminal ? null : space?.machine || null;
  const root = terminal?.foreground?.cwd || terminal?.cwd || space?.folder;
  if (!root?.startsWith('/')) throw new Error('当前会话没有可用目录');
  return { root, on, space: space?.id, tab: tabId };
}
const featureUI = new FeatureUI({ send, connected: () => immersive.ready && socket?.readyState === WebSocket.OPEN, context: featureContext, notice });

function updateGate() {
  const error = unsupportedReason();
  $('login-form').hidden = authenticated || !isSecureContext;
  $('enter').hidden = !authenticated || !!error;
  $('enter-limited').hidden = !authenticated || !isSecureContext;
  if (error) $('gate-message').textContent = isSecureContext ? '当前浏览器可使用普通窗口 / 手机受限模式。' : error;
}
$('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.submitter; submit.disabled = true;
  try {
    const response = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: $('key').value, vaultKey: $('vault-key').value }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    authenticated = true; authChanged = true; $('key').value = ''; $('vault-key').value = '';
    $('gate-message').textContent = '密钥验证通过。选择沉浸模式或受限模式。';
    await loadProfiles(); updateGate(); ($('enter').hidden ? $('enter-limited') : $('enter')).focus();
  } catch (error) { $('gate-message').textContent = error.message; }
  finally { submit.disabled = false; }
});
$('enter').addEventListener('click', () => immersive.enter());
$('enter-limited').addEventListener('click', () => immersive.enterLimited());
async function loadProfiles() {
  const response = await fetch('/api/profiles');
  if (!response.ok) return;
  const data = await response.json();
  $('connection-profile').replaceChildren(...data.profiles.map(profile => { const option = document.createElement('option'); option.value = profile.id; option.textContent = profile.name; return option; }));
  $('profile-picker').hidden = data.profiles.length < 2;
}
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
  const profile = $('connection-profile').value;
  const ws = socket = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws${profile ? `?profile=${encodeURIComponent(profile)}` : ''}`);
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
    if (msg.type === 'feature') { featureUI.receive(msg); return; }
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
    socket = null; featureUI.disconnect(); clearPanes(); pending.clear(); attaching = false;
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
  featureUI.disconnect();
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
  const spaceScroll = $('spaces').scrollTop, agentScroll = $('agents').scrollTop;
  const focusedGroup = document.activeElement?.closest?.('.agent-group')?.dataset.group;
  const focusedWasHeader = document.activeElement?.classList.contains('agent-group-header');
  $('spaces').replaceChildren();
  let machine;
  for (const space of spaces) {
    if (machine !== (space.machine ?? 'local')) {
      machine = space.machine ?? 'local';
      const heading = document.createElement('div'); heading.className = 'machine'; heading.textContent = space.machine || snapshot.host; heading.prepend(icon('server'));
      $('spaces').append(heading);
    }
    const row = button('', `nav-row ${space.id === spaceId ? 'selected' : ''}`, () => {
      spaceId = space.id; tabId = space.tabs[0]?.id; directTerminal = null; renderNavigation();
    }, `${space.machine || '本机'} · ${space.folder}`);
    const label = document.createElement('span'); label.className = 'row-label'; label.textContent = space.name;
    const count = document.createElement('span'); count.className = 'row-count'; count.textContent = space.tabs.length;
    row.append(icon('folder'), label, count); $('spaces').append(row);
  }
  navigationGroups = agentGroups(spaces, snapshot.terminals);
  const liveIds = new Set(navigationGroups.map(g => g.id));
  for (const id of foldedGroups) if (!liveIds.has(id)) foldedGroups.delete(id);
  $('agent-count').textContent = navigationGroups.reduce((total, group) => total + group.agents.length, 0);
  $('agents').replaceChildren();
  for (const group of navigationGroups) {
    const section = document.createElement('section'); section.className = 'agent-group'; section.dataset.group = group.id;
    const name = group.space?.name || '未归属空间';
    const machine = group.space?.machine || group.machine || snapshot.host;
    section.setAttribute('aria-label', `${name} · ${machine}`);
    const heading = button('', 'agent-group-header', () => {
      if (foldedGroups.has(group.id)) foldedGroups.delete(group.id); else foldedGroups.add(group.id);
      renderNavigation();
    }, `${name} · ${machine}`);
    heading.setAttribute('aria-expanded', String(!foldedGroups.has(group.id)));
    const label = document.createElement('span'); label.className = 'group-name'; label.textContent = name;
    const host = document.createElement('small'); host.textContent = machine;
    const count = document.createElement('span'); count.className = 'row-count'; count.textContent = group.agents.length;
    heading.append(icon('chevron'), label, host, count); section.append(heading);
    const list = document.createElement('div'); list.hidden = foldedGroups.has(group.id);
    for (const { terminal } of group.agents) {
      const selectedAgent = directTerminal === terminal.address || !directTerminal && activePane?.address === terminal.address;
      const state = terminal.status?.state;
      const item = button('', `nav-row agent ${selectedAgent ? 'selected' : ''}`, () => selectTerminal(terminal.address), `${title(terminal)} · ${terminal.address}`);
      const status = document.createElement('span'); status.className = `status ${['working', 'done', 'blocked', 'error'].includes(state) ? state : ''}`;
      const label = document.createElement('span'); label.className = 'row-label'; label.textContent = title(terminal);
      const badge = document.createElement('span'); badge.className = `agent-state ${state || 'idle'}`;
      badge.textContent = { working: '进行中', done: '已完成', blocked: '待处理', error: '出错' }[state] || '';
      item.append(status, label, badge); list.append(item);
    }
    section.append(list); $('agents').append(section);
    if (focusedWasHeader && focusedGroup === group.id) heading.focus({ preventScroll: true });
  }
  if (!navigationGroups.length) {
    const empty = document.createElement('div'); empty.className = 'nav-empty'; empty.textContent = '暂无 Agent 会话'; $('agents').append(empty);
  }
  $('spaces').scrollTop = spaceScroll; $('agents').scrollTop = agentScroll;
  $('tabs').replaceChildren();
  for (const tab of selected?.tabs ?? []) {
    const first = collectTerminals(tab.root)[0];
    const label = /^\d+$/.test(tab.name) ? title(snapshot.terminals.find(t => t.address === first)) : tab.name;
    const item = button(label, `tab ${tab.id === tabId && !directTerminal ? 'selected' : ''}`, () => { tabId = tab.id; directTerminal = null; renderNavigation(); });
    item.prepend(icon('terminal')); item.setAttribute('role', 'tab'); item.setAttribute('aria-selected', String(tab.id === tabId && !directTerminal)); $('tabs').append(item);
  }
  if (directTerminal) $('tabs').append(button(title(snapshot.terminals.find(t => t.address === directTerminal)), 'tab selected', () => {}));
  $('location').textContent = directTerminal ? snapshot.terminals.find(t => t.address === directTerminal)?.foreground?.cwd || directTerminal : selected?.folder || '未找到工作空间';
  $('host').textContent = selected?.machine || snapshot.host;
  if (snapshot.errors.length) $('connection').textContent = '部分机器不可用';
  renderTerminals(selected?.tabs.find(t => t.id === tabId)?.root);
}

function collectTerminals(node) { return !node ? [] : node.type === 'terminal' ? [node.terminal] : (node.children ?? []).flatMap(collectTerminals); }
function selectTerminal(address) {
  const group = navigationGroups.find(g => g.agents.some(a => a.terminal.address === address));
  if (group?.space) {
    spaceId = group.space.id;
    tabId = group.agents.find(a => a.terminal.address === address)?.tab?.id || group.space.tabs[0]?.id;
  }
  directTerminal = address; renderNavigation(); $('picker').close();
}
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
    if (innerWidth <= 680) document.documentElement.classList.remove('show-mobile-sidebar');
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
  if (immersive.mode === 'limited') return false;
  if (handled.has(event)) return true;
  const mod = /Mac/.test(navigator.platform) ? event.metaKey : event.ctrlKey;
  const inTerminal = event.target?.closest?.('.xterm');
  const key = event.key.toLowerCase();
  try {
    if (featureUI.key(event, mod)) { handled.add(event); event.preventDefault(); event.stopPropagation(); return true; }
  } catch (error) { notice(error.message); event.preventDefault(); return true; }
  if (event.target?.closest?.('#files-panel, #code-search-dialog, #notes-dialog')) return false;
  let action;
  if (mod && key === 'w') action = () => requestTerminalClose();
  else if (mod && key === 'k' && !event.shiftKey) action = showPicker;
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
// In limited mode browser shortcut chords never enter xterm/CodeMirror handlers.
document.addEventListener('keydown', event => {
  if (immersive.mode === 'limited' && (event.metaKey || event.ctrlKey && ['w','t','n','l','r','p','f','s','k'].includes(event.key.toLowerCase()))) event.stopImmediatePropagation();
}, true);
let closingTerminal;
function requestTerminalClose() {
  if (!activePane) return;
  closingTerminal = activePane.address;
  const terminal = snapshot?.terminals.find(t => t.address === closingTerminal);
  $('close-terminal-message').textContent = `结束 ${title(terminal)}（${closingTerminal}）？这会结束终端及其依赖进程${terminal?.status?.app ? '，包括正在运行的 Agent' : ''}，桌面端也会受影响。`;
  if (!$('close-terminal-dialog').open) $('close-terminal-dialog').showModal();
}
$('close-terminal').onclick = requestTerminalClose;
$('cancel-terminal-close').onclick = () => $('close-terminal-dialog').close();
$('confirm-terminal-close').onclick = async () => {
  const terminal = closingTerminal; $('confirm-terminal-close').disabled = true;
  try { await featureUI.rpc('terminal.end', { terminal }); $('close-terminal-dialog').close(); }
  catch (error) { notice(error.message); }
  finally { $('confirm-terminal-close').disabled = false; }
};
$('toggle-sidebar').onclick = () => document.documentElement.classList.toggle('show-mobile-sidebar');
$('mobile-picker').onclick = showPicker;
for (const key of document.querySelectorAll('[data-key]')) key.onclick = () => {
  const data = { escape: '\x1b', tab: '\t', up: '\x1b[A', down: '\x1b[B', 'ctrl-c': '\x03', enter: '\r' }[key.dataset.key];
  if (activePane?.channel) { send({ type: 'input', channel: activePane.channel, data }); activePane.term.focus(); }
};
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
fetch('/api/config').then(r => r.json()).then(config => { $('vault-key-label').hidden = $('vault-key').hidden = !config.vault; }).catch(() => {});
fetch('/api/session').then(r => r.json()).then(async result => { if (!authChanged) { authenticated = result.authenticated; if (authenticated) await loadProfiles(); updateGate(); } }).catch(() => { if (!authChanged) $('gate-message').textContent = '无法连接服务，请稍后重试。'; });
