const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_MAX_PAYLOAD = 2 * 1024 * 1024;
const MAX_BACKPRESSURE = 8 * 1024 * 1024;

function acceptKey(key) {
  return crypto.createHash('sha1').update(String(key).trim() + WS_GUID).digest('base64');
}

function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload ?? ''), 'utf8');
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

class WsConnection extends EventEmitter {
  constructor(socket, { maxPayload = DEFAULT_MAX_PAYLOAD, pingIntervalMs = 25000 } = {}) {
    super();
    this.socket = socket;
    this.maxPayload = maxPayload;
    this.closed = false;
    this.alive = true;
    this._buffer = Buffer.alloc(0);
    this._fragOpcode = 0;
    this._fragChunks = [];
    this._fragBytes = 0;

    socket.setNoDelay(true);
    socket.on('data', chunk => this._onData(chunk));
    socket.on('error', () => this.terminate());
    socket.on('close', () => this._finalize());

    if (pingIntervalMs > 0) {
      this._heartbeat = setInterval(() => {
        if (this.closed) return;
        if (!this.alive) { this.terminate(); return; }
        this.alive = false;
        this.ping();
      }, pingIntervalMs);
      this._heartbeat.unref();
    }
  }

  _sendRaw(opcode, payload) {
    if (this.closed || this.socket.destroyed) return false;
    const frame = encodeFrame(opcode, payload);
    if (this.socket.writableLength + frame.length > MAX_BACKPRESSURE) {
      this.terminate();
      return false;
    }
    try {
      this.socket.write(frame);
      return true;
    } catch {
      this.terminate();
      return false;
    }
  }

  sendText(text) {
    return this._sendRaw(0x1, Buffer.from(String(text), 'utf8'));
  }

  sendJson(value) {
    return this.sendText(JSON.stringify(value));
  }

  ping(payload = Buffer.alloc(0)) {
    return this._sendRaw(0x9, payload);
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const reasonBuf = Buffer.from(String(reason || ''), 'utf8').subarray(0, 120);
    const body = Buffer.alloc(2 + reasonBuf.length);
    body.writeUInt16BE(code, 0);
    reasonBuf.copy(body, 2);
    this._sendRaw(0x8, body);
    this.closed = true;
    try { this.socket.end(); } catch {}
    const timer = setTimeout(() => { try { this.socket.destroy(); } catch {} }, 1000);
    timer.unref();
  }

  terminate() {
    if (this.closed && this.socket.destroyed) return;
    this.closed = true;
    try { this.socket.destroy(); } catch {}
  }

  _finalize() {
    clearInterval(this._heartbeat);
    const wasClosed = this._finalized;
    this._finalized = true;
    this.closed = true;
    if (!wasClosed) this.emit('close');
  }

  _onData(chunk) {
    if (this.closed) return;
    if (this._buffer.length + chunk.length > this.maxPayload + 65536) {
      this.close(1009, 'Message too big');
      return;
    }
    this._buffer = this._buffer.length ? Buffer.concat([this._buffer, chunk]) : chunk;

    while (!this.closed && this._buffer.length >= 2) {
      const b0 = this._buffer[0];
      const b1 = this._buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const rsv = b0 & 0x70;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;

      if (rsv !== 0 || !masked) {
        this.close(1002, 'Protocol error');
        return;
      }
      if (length === 126) {
        if (this._buffer.length < offset + 2) return;
        length = this._buffer.readUInt16BE(offset);
        offset += 2;
      } else if (length === 127) {
        if (this._buffer.length < offset + 8) return;
        const big = this._buffer.readBigUInt64BE(offset);
        if (big > BigInt(this.maxPayload)) {
          this.close(1009, 'Message too big');
          return;
        }
        length = Number(big);
        offset += 8;
      }
      if (length > this.maxPayload) {
        this.close(1009, 'Message too big');
        return;
      }
      const frameEnd = offset + 4 + length;
      if (this._buffer.length < frameEnd) return;

      const mask = this._buffer.subarray(offset, offset + 4);
      const payload = Buffer.allocUnsafe(length);
      for (let i = 0; i < length; i++) {
        payload[i] = this._buffer[offset + 4 + i] ^ mask[i & 3];
      }
      this._buffer = this._buffer.subarray(frameEnd);
      this.alive = true;

      if (opcode === 0x8) {
        this.close(1000);
        return;
      }
      if (opcode === 0x9) {
        if (length > 125) { this.close(1002, 'Control frame too big'); return; }
        this._sendRaw(0xA, payload);
        continue;
      }
      if (opcode === 0xA) {
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (this._fragOpcode) { this.close(1002, 'Unexpected new frame'); return; }
        if (fin) {
          this._deliver(opcode, payload);
        } else {
          this._fragOpcode = opcode;
          this._fragChunks = [payload];
          this._fragBytes = payload.length;
        }
      } else if (opcode === 0x0) {
        if (!this._fragOpcode) { this.close(1002, 'Unexpected continuation'); return; }
        this._fragBytes += payload.length;
        if (this._fragBytes > this.maxPayload) { this.close(1009, 'Message too big'); return; }
        this._fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this._fragChunks, this._fragBytes);
          const op = this._fragOpcode;
          this._fragOpcode = 0;
          this._fragChunks = [];
          this._fragBytes = 0;
          this._deliver(op, full);
        }
      } else {
        this.close(1002, 'Unsupported opcode');
        return;
      }
    }
  }

  _deliver(opcode, payload) {
    if (opcode === 0x1) this.emit('message', payload.toString('utf8'), false);
    else this.emit('message', payload, true);
  }
}

function upgradeWebSocket(req, socket, head, options = {}) {
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  const key = req.headers['sec-websocket-key'];
  const version = String(req.headers['sec-websocket-version'] || '');
  if (upgrade !== 'websocket' || !key || version !== '13') {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return null;
  }
  const accept = acceptKey(key);
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  const conn = new WsConnection(socket, options);
  if (head && head.length) conn._onData(head);
  return conn;
}

module.exports = { WsConnection, upgradeWebSocket, acceptKey, encodeFrame };
