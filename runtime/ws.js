// A small WebSocket server (RFC 6455) for `live` data: the handshake on an HTTP upgrade, text
// messages both ways, ping/pong, and closing. No dependencies, so the same code runs in `art dev`,
// `node dist/server.js` and a Vercel Function. Messages from clients are small JSON (what each
// `data ... live` shows), so a message larger than `maxPayload` closes the connection.
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

// Answers the upgrade and returns the connection, or null (and a 400) when it isn't a WebSocket.
export function acceptWebSocket(req, socket, head, { maxPayload = 64 * 1024 } = {}) {
  const key = req.headers["sec-websocket-key"];
  if (String(req.headers.upgrade ?? "").toLowerCase() !== "websocket" || typeof key !== "string" || req.headers["sec-websocket-version"] !== "13") {
    rejectUpgrade(socket, 400, "Bad Request");
    return null;
  }
  const accept = createHash("sha1").update(key + GUID).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay?.(true);
  socket.setTimeout?.(0);
  return new WebSocketConnection(socket, head, maxPayload);
}

// Ends an upgrade request with a plain HTTP answer.
export function rejectUpgrade(socket, status, text) {
  if (socket.destroyed) return;
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

const frame = (opcode, payload) => {
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, n]) : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
  return Buffer.concat([head, payload]);
};

// Events: "message" (text), "close" (code). `send(text)`, `close(code, reason)`.
export class WebSocketConnection extends EventEmitter {
  constructor(socket, head, maxPayload) {
    super();
    this.socket = socket;
    this.maxPayload = maxPayload;
    this.buf = Buffer.alloc(0);
    this.parts = [];
    this.partsSize = 0;
    this.open = true;
    this.lastSeen = Date.now();
    socket.on("data", (d) => this.read(d));
    socket.on("close", () => this.closed(1006));
    socket.on("error", () => this.closed(1006));
    if (head?.length) this.read(head);
  }

  send(text) {
    if (!this.open) return;
    this.socket.write(frame(0x1, Buffer.from(String(text))));
  }

  ping() {
    if (this.open) this.socket.write(frame(0x9, Buffer.alloc(0)));
  }

  close(code = 1000, reason = "") {
    if (!this.open) return;
    this.open = false;
    const r = Buffer.from(String(reason).slice(0, 120));
    const body = Buffer.alloc(2 + r.length);
    body.writeUInt16BE(code);
    r.copy(body, 2);
    this.socket.write(frame(0x8, body));
    this.socket.end(); // the close frame goes out first; a client that never answers is cut later
    setTimeout(() => this.socket.destroy(), 2000).unref?.();
    this.emit("close", code);
  }

  closed(code) {
    if (!this.open) return;
    this.open = false;
    this.socket.destroy();
    this.emit("close", code);
  }

  read(data) {
    this.lastSeen = Date.now();
    this.buf = this.buf.length ? Buffer.concat([this.buf, data]) : data;
    while (this.open && this.buf.length >= 2) {
      const b0 = this.buf[0], b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0, opcode = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f, at = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        at = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(this.maxPayload)) return this.close(1009, "message too big");
        len = Number(big);
        at = 10;
      }
      // Clients always mask what they send (RFC 6455 5.1).
      if (!masked) return this.close(1002, "unmasked frame");
      if (len > this.maxPayload || this.partsSize + len > this.maxPayload) return this.close(1009, "message too big");
      if (this.buf.length < at + 4 + len) return;
      const mask = this.buf.subarray(at, at + 4);
      const payload = Buffer.from(this.buf.subarray(at + 4, at + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buf = this.buf.subarray(at + 4 + len);
      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        return this.close(code === 1005 || code === 1006 || code < 1000 ? 1000 : code);
      }
      if (opcode === 0x9) { this.socket.write(frame(0xa, payload)); continue; }
      if (opcode === 0xa) continue; // pong: lastSeen is enough
      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        if (opcode !== 0x0 && this.parts.length) return this.close(1002, "expected a continuation");
        if (opcode === 0x0 && !this.parts.length) return this.close(1002, "nothing to continue");
        this.parts.push(payload);
        this.partsSize += payload.length;
        if (fin) {
          const text = Buffer.concat(this.parts).toString("utf8");
          this.parts = [];
          this.partsSize = 0;
          this.emit("message", text);
        }
        continue;
      }
      return this.close(1002, "unknown opcode");
    }
  }
}
