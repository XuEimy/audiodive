// Minimal WebSocket server side (RFC 6455) so audiodive needs no npm packages.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export function acceptUpgrade(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return null; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  const conn = new WSConn(socket);
  if (head && head.length) conn._data(head);
  return conn;
}

class WSConn extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.frags = [];
    this.fragOp = 0;
    this.closed = false;
    socket.on('data', d => this._data(d));
    socket.on('close', () => this._closed());
    socket.on('error', () => this._closed());
  }
  _closed() { if (!this.closed) { this.closed = true; this.emit('close'); } }
  _data(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0;
      const op = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      let mask = null;
      if (masked) { if (b.length < off + 4) return; mask = b.subarray(off, off + 4); off += 4; }
      if (b.length < off + len) return;
      const payload = Buffer.from(b.subarray(off, off + len));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buf = b.subarray(off + len);
      if (op === 0x8) { this.close(); return; }
      if (op === 0x9) { this._frame(0xA, payload); continue; }
      if (op === 0xA) continue;
      if (op === 0x0) {
        this.frags.push(payload);
        if (fin) { this._deliver(this.fragOp, Buffer.concat(this.frags)); this.frags = []; }
        continue;
      }
      if (!fin) { this.fragOp = op; this.frags = [payload]; continue; }
      this._deliver(op, payload);
    }
  }
  _deliver(op, p) {
    if (op === 0x1) this.emit('text', p.toString('utf8'));
    else if (op === 0x2) this.emit('binary', p);
  }
  _frame(op, payload) {
    if (this.closed) return;
    const n = payload.length;
    let h;
    if (n < 126) { h = Buffer.alloc(2); h[1] = n; }
    else if (n < 65536) { h = Buffer.alloc(4); h[1] = 126; h.writeUInt16BE(n, 2); }
    else { h = Buffer.alloc(10); h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); }
    h[0] = 0x80 | op;
    try { this.socket.write(Buffer.concat([h, payload])); } catch { this._closed(); }
  }
  send(data) {
    if (typeof data === 'string') this._frame(0x1, Buffer.from(data, 'utf8'));
    else this._frame(0x2, Buffer.isBuffer(data) ? data : Buffer.from(data));
  }
  json(obj) { this.send(JSON.stringify(obj)); }
  close() {
    if (this.closed) return;
    this._frame(0x8, Buffer.alloc(0));
    try { this.socket.end(); } catch {}
    this._closed();
  }
}
