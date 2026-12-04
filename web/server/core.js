import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

// herdr-core generation 1: schema/README.md in herdrdev/herdr-core.
export const KIND = { DATA: 0, CREDIT: 1, CLOSE: 2, RESIZE: 3, FOCUS: 4, AUTOMATIC_INPUT: 6 };
export const MAX_FRAME = 16 * 1024 * 1024;

export function frame(channel, kind, payload = Buffer.alloc(0)) {
  const header = Buffer.alloc(9);
  header.writeUInt32LE(channel, 0);
  header[4] = kind;
  header.writeUInt32LE(payload.length, 5);
  return Buffer.concat([header, payload]);
}

export class FrameDecoder {
  buffer = Buffer.alloc(0);
  push(chunk, receive) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 9) {
      const size = this.buffer.readUInt32LE(5);
      if (size > MAX_FRAME) throw new Error('Core frame exceeds 16 MiB');
      if (this.buffer.length < 9 + size) return;
      const channel = this.buffer.readUInt32LE(0), kind = this.buffer[4];
      const payload = this.buffer.subarray(9, 9 + size);
      this.buffer = this.buffer.subarray(9 + size);
      receive(channel, kind, payload);
    }
  }
}

export class Core extends EventEmitter {
  constructor({ executable = 'hc', args = ['connect'], env = process.env, expectedCoreId } = {}) {
    super();
    this.pending = new Map();
    this.serial = 0;
    this.decoder = new FrameDecoder();
    this.plain = Buffer.alloc(0);
    // Do not pass the web login secret or a parent terminal identity to hc.
    const childEnv = Object.fromEntries(Object.entries(env).filter(([key]) =>
      !key.startsWith('HERDR_WEB_') && !key.startsWith('HERDR_VAULT_') && key !== 'HC_TERMINAL_ID'));
    this.child = spawn(executable, args, { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stderr.on('data', () => {}); // Do not log core paths or terminal data.
    this.child.on('error', error => this.close(error));
    this.child.on('exit', () => this.close(new Error('Herdr Core connection closed')));
    this.child.stdin.on('error', error => this.close(error));
    this.child.stdout.on('data', data => {
      try { this.receive(data); } catch (error) { this.close(error); }
    });
    this.ready = this.call('hello', { generation: 1, framed: true }, result => {
      if (result.generation !== 1 || !result.framed) throw new Error('Core does not support protocol generation 1');
      if (expectedCoreId && result.core?.id !== expectedCoreId) throw new Error('远端 Core 身份与连接档案不一致，请核对目标后重新导出');
      this.hello = result;
      this.framed = true;
    });
    this.ready.catch(() => {});
  }

  receive(data) {
    if (!this.framed) {
      this.plain = Buffer.concat([this.plain, data]);
      const end = this.plain.indexOf(10);
      if (end < 0) {
        if (this.plain.length > 1024 * 1024) throw new Error('Core handshake too large');
        return;
      }
      this.reply(JSON.parse(this.plain.subarray(0, end).toString()));
      data = this.plain.subarray(end + 1);
      this.plain = Buffer.alloc(0);
      if (!this.framed) throw new Error('Core handshake rejected');
    }
    this.decoder.push(data, (channel, kind, payload) => {
      if (channel === 0 && kind === KIND.DATA) this.reply(JSON.parse(payload.toString()));
      else this.emit('frame', channel, kind, payload);
    });
  }

  reply(message) {
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) {
      const error = new Error(message.error.message || 'Core request failed');
      error.kind = message.error.data?.kind;
      pending.reject(error);
    } else {
      try {
        // Register a new channel before parsing stream frames in the SAME chunk.
        pending.accept?.(message.result);
        pending.resolve(message.result);
      } catch (error) { pending.reject(error); }
    }
  }

  call(method, params = {}, accept) {
    if (this.closed) return Promise.reject(new Error('Core is disconnected'));
    if (this.pending.size >= 64) return Promise.reject(new Error('Too many pending core requests'));
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Core request timed out: ${method}`));
        // A late attach could otherwise leave an unowned viewer taking input.
        this.close(new Error('Core request timed out'));
      }, method === 'machine.exec' ? Math.min(65000, ((params.timeout || 12) + 5) * 1000) : 15000);
      this.pending.set(id, { resolve, reject, accept, timer });
      const data = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      if (this.framed) this.send(0, KIND.DATA, data);
      else this.child.stdin.write(Buffer.concat([data, Buffer.from('\n')]));
    });
  }

  send(channel, kind, payload) {
    if (this.closed) return;
    if (this.child.stdin.writableLength > 1024 * 1024) {
      this.close(new Error('Core input queue is full'));
      return;
    }
    this.child.stdin.write(frame(channel, kind, payload));
  }

  credit(channel, bytes) {
    const data = Buffer.alloc(4);
    data.writeUInt32LE(bytes);
    this.send(channel, KIND.CREDIT, data);
  }

  close(error = new Error('Core connection disposed')) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.child.stdin.destroy();
    this.child.kill(); // Only this hc connect bridge; never stop core or its terminals.
    this.emit('closed', error);
  }
}
