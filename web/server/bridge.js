import { Core, KIND } from './core.js';
import { readWorkspace } from './workspace.js';
import { StringDecoder } from 'node:string_decoder';
import { Features } from './features.js';

export function bridge(ws, { coreFactory = () => new Core(), expires, notes }) {
  const core = coreFactory();
  const features = new Features(coreFactory, notes);
  const streams = new Map();
  const eventDecoder = new StringDecoder('utf8');
  let eventsChannel, eventText = '', refreshTimer, publishTimer, refreshing = false, dirty = false, closed = false;
  let current, pendingMessages = 0;
  let attaching = false;
  const send = value => {
    if (ws.readyState !== 1) return;
    if (ws.bufferedAmount > 2 * 1024 * 1024) return ws.close(1013, 'Client is too slow');
    ws.send(JSON.stringify(value));
  };
  const expiryTimer = setTimeout(() => ws.close(4001, 'Session expired'), Math.max(0, expires - Date.now()));
  const heartbeat = setInterval(() => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  }, 30000);
  ws.on('pong', () => { ws.isAlive = true; });

  async function refresh() {
    if (closed) return;
    if (refreshing) { dirty = true; return; }
    refreshing = true;
    try { current = await readWorkspace(core); send({ type: 'workspace', value: current }); }
    catch (error) { send({ type: 'error', message: error.message }); }
    finally {
      refreshing = false;
      if (dirty) { dirty = false; scheduleRefresh(); }
    }
  }
  function scheduleRefresh() {
    if (closed || refreshTimer) return;
    refreshTimer = setTimeout(() => { refreshTimer = null; void refresh(); }, 150);
  }
  function event(item) {
    if (item.method === 'heartbeat') return;
    const change = item.params;
    if (item.method === 'missed' || !current || change?.type === 'doc') { scheduleRefresh(); return; }
    if (item.method !== 'event' || !change?.terminal) return;
    // Apply fact events in memory; don't reread every machine's document on cursor/title updates.
    const index = current.terminals.findIndex(t => t.address === change.terminal);
    if (['created', 'restarted'].includes(change.type)) {
      if (index >= 0) current.terminals[index] = change.data;
      else current.terminals.push(change.data);
    } else if (['removed', 'finished'].includes(change.type)) {
      if (index >= 0) current.terminals.splice(index, 1);
    } else if (index >= 0) {
      const terminal = current.terminals[index];
      if (change.type === 'foreground') terminal.foreground = change.data;
      else if (change.type === 'turn') terminal.turn = change.data.turn;
      else Object.assign(terminal, change.data);
    }
    if (!publishTimer) publishTimer = setTimeout(() => {
      publishTimer = null;
      if (current) send({ type: 'workspace', value: current });
    }, 150);
  }

  core.on('closed', () => { if (!closed) ws.close(1011, 'Core disconnected'); });
  core.on('frame', (channel, kind, payload) => {
    if (channel === eventsChannel) {
      if (kind !== KIND.DATA) return;
      try {
        eventText += eventDecoder.write(payload);
        if (eventText.length > 2 * 1024 * 1024) throw new Error('Event too large');
        for (;;) {
          const end = eventText.indexOf('\n');
          if (end < 0) break;
          const item = JSON.parse(eventText.slice(0, end));
          eventText = eventText.slice(end + 1);
          event(item);
        }
        core.credit(channel, payload.length);
      } catch { ws.close(1011, 'Invalid core event'); }
      return;
    }
    const stream = streams.get(channel);
    if (!stream) return;
    if (kind === KIND.DATA) {
      stream.unacked += payload.length;
      if (stream.unacked > 512 * 1024 || ws.bufferedAmount > 2 * 1024 * 1024) return ws.close(1013, 'Client is too slow');
      // Channel + bytes. Credit is returned only AFTER xterm parses these bytes.
      const header = Buffer.alloc(4); header.writeUInt32LE(channel);
      if (ws.readyState === 1) ws.send(Buffer.concat([header, payload]));
    } else if (kind === KIND.CLOSE) {
      streams.delete(channel);
      send({ type: 'detached', channel, reason: payload.toString() });
      scheduleRefresh();
    }
  });

  const ready = (async () => {
    await core.ready;
    await core.call('events.subscribe', {}, result => { eventsChannel = result.channel; });
    await refresh();
  })();
  ready.catch(error => { send({ type: 'error', message: error.message }); ws.close(1011, 'Cannot connect to core'); });

  ws.on('message', async (data, binary) => {
    if (++pendingMessages > 64) { pendingMessages--; ws.close(1008, 'Too many pending messages'); return; }
    let msg;
    try {
      if (binary) throw new Error('Expected JSON control message');
      msg = JSON.parse(data.toString());
      await ready;
      if (closed) return;
      if (msg.type === 'feature') {
        if (typeof msg.id !== 'string' || msg.id.length > 80) throw new Error('Invalid request ID');
        try {
          const value = await features.call(msg.op, msg.params || {});
          send({ type: 'feature', id: msg.id, value });
        } catch (error) { send({ type: 'feature', id: msg.id, error: error.message, code: error.code }); }
        return;
      }
      if (msg.type === 'refresh') { scheduleRefresh(); return; }
      if (msg.type === 'attach') {
        if (attaching || streams.size >= 8) throw new Error('At most eight terminal panes can be attached');
        if (typeof msg.terminal !== 'string' || msg.terminal.length > 256 || typeof msg.request !== 'string' || msg.request.length > 128) throw new Error('Invalid terminal');
        size(msg);
        attaching = true;
        try {
          await core.call('terminal.attach', { terminal: msg.terminal, cols: msg.cols, rows: msg.rows,
            history: 1500, display: { bg: '#121416', fg: '#d4d7dd' } }, result => {
            streams.set(result.channel, { unacked: 0 });
            send({ type: 'attached', channel: result.channel, request: msg.request, terminal: result.terminal.address });
          });
        } finally { attaching = false; }
        return;
      }
      const stream = streams.get(msg.channel);
      if (!stream) return; // Old credit/input after tab switch is harmless.
      if (msg.type === 'detach') {
        streams.delete(msg.channel);
        core.send(msg.channel, KIND.CLOSE);
      } else if (msg.type === 'input') {
        if (typeof msg.data !== 'string' || Buffer.byteLength(msg.data) > 64 * 1024) throw new Error('Input is too large');
        core.send(msg.channel, KIND.DATA, Buffer.from(msg.data, msg.encoding === 'base64' ? 'base64' : 'utf8'));
      } else if (msg.type === 'credit') {
        if (!Number.isInteger(msg.bytes) || msg.bytes < 1 || msg.bytes > stream.unacked) throw new Error('Invalid output credit');
        stream.unacked -= msg.bytes;
        core.credit(msg.channel, msg.bytes);
      } else if (msg.type === 'resize') {
        size(msg);
        const data = Buffer.alloc(4); data.writeUInt16LE(msg.cols); data.writeUInt16LE(msg.rows, 2);
        core.send(msg.channel, KIND.RESIZE, data);
      } else if (msg.type === 'focus') {
        core.send(msg.channel, KIND.FOCUS, Buffer.from([msg.active === true ? 1 : 0]));
      } else throw new Error('Unknown operation');
    } catch (error) { send({ type: 'error', message: error.message, request: msg?.request }); }
    finally { pendingMessages--; }
  });
  ws.on('close', () => {
    closed = true;
    clearTimeout(expiryTimer); clearTimeout(refreshTimer); clearTimeout(publishTimer); clearInterval(heartbeat);
    core.close();
    features.close();
  });
  ws.on('error', () => ws.terminate());
}

function size({ cols, rows }) {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 1 || cols > 1000 || rows > 500) throw new Error('Invalid terminal size');
}
