// The WebSocket of live data (runtime/ws.js, /api/_live): the protocol, the one-time pass, and
// that a page only hears about rows its user may read.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { compile } from "../src/compile.ts";
// @ts-ignore: runtime is plain JS
import { createApi } from "../runtime/server.js";
// @ts-ignore: runtime is plain JS
import { acceptWebSocket } from "../runtime/ws.js";

const servers: ReturnType<typeof createServer>[] = [];
const stops: (() => void)[] = [];
after(() => {
  for (const s of stops) s();
  for (const s of servers) { s.closeAllConnections(); s.close(); }
});

async function listen(server: ReturnType<typeof createServer>) {
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, ok));
  return (server.address() as AddressInfo).port;
}

// A raw client: the handshake, then frames written by hand (to send what a browser never would).
async function rawClient(port: number) {
  const sock = connect(port, "127.0.0.1");
  stops.push(() => sock.destroy());
  await new Promise((ok) => sock.once("connect", ok));
  sock.write("GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n");
  let buf: Buffer = Buffer.alloc(0);
  sock.on("data", (d: Buffer) => { buf = Buffer.concat([buf, d]); });
  const wait = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); };
  await wait(() => buf.includes("\r\n\r\n"));
  const head = buf.subarray(0, buf.indexOf("\r\n\r\n") + 4).toString();
  buf = buf.subarray(buf.indexOf("\r\n\r\n") + 4);
  const frame = (opcode: number, payload: Buffer, { fin = true, masked = true } = {}) => {
    const mask = Buffer.from([1, 2, 3, 4]);
    const body = Buffer.from(payload.map((b, i) => (masked ? b ^ mask[i & 3] : b)));
    const len = payload.length < 126 ? Buffer.from([payload.length | (masked ? 0x80 : 0)]) : Buffer.from([126 | (masked ? 0x80 : 0), payload.length >> 8, payload.length & 255]);
    sock.write(Buffer.concat([Buffer.from([(fin ? 0x80 : 0) | opcode]), len, masked ? mask : Buffer.alloc(0), body]));
  };
  // The frames the server sent: [opcode, payload]
  const frames = () => {
    const out: [number, Buffer][] = [];
    let b = buf;
    while (b.length >= 2) {
      let len = b[1] & 0x7f, at = 2;
      if (len === 126) { len = b.readUInt16BE(2); at = 4; }
      if (b.length < at + len) break;
      out.push([b[0] & 0x0f, b.subarray(at, at + len)]);
      b = b.subarray(at + len);
    }
    return out;
  };
  return { head, frame, frames, wait, sock };
}

test("ws: handshake, text both ways, fragments, ping and the limits", async () => {
  const got: string[] = [];
  const closes: number[] = [];
  const server = createServer();
  server.on("upgrade", (req, socket, head) => {
    const c = acceptWebSocket(req, socket, head, { maxPayload: 1000 });
    if (!c) return;
    stops.push(() => socket.destroy());
    c.on("message", (t: string) => { got.push(t); c.send(`eco: ${t}`); });
    c.on("close", (code: number) => closes.push(code));
  });
  const port = await listen(server);

  // A real client (Node's WebSocket, as a browser's)
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const answers: string[] = [];
  ws.onmessage = (e) => answers.push(String(e.data));
  await new Promise((ok) => (ws.onopen = ok));
  ws.send("hola");
  for (let i = 0; i < 100 && !answers.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(answers, ["eco: hola"]);
  ws.close(1000);
  await new Promise((ok) => (ws.onclose = ok));

  // By hand: the accept key of RFC 6455's example, a message in two fragments, a ping
  const a = await rawClient(port);
  assert.match(a.head, /^HTTP\/1\.1 101 /);
  assert.match(a.head, /Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/);
  a.frame(0x1, Buffer.from("par"), { fin: false });
  a.frame(0x0, Buffer.from("tido"));
  a.frame(0x9, Buffer.from("p"));
  await a.wait(() => a.frames().length >= 2);
  assert.deepEqual(a.frames().map(([op, p]) => [op, p.toString()]), [[0x1, "eco: partido"], [0xa, "p"]]);
  assert.ok(got.includes("partido"));

  // A frame a client sent without its mask closes the connection (1002)
  const b = await rawClient(port);
  b.frame(0x1, Buffer.from("x"), { masked: false });
  await b.wait(() => b.frames().some(([op]) => op === 0x8));
  assert.equal(b.frames().find(([op]) => op === 0x8)![1].readUInt16BE(0), 1002);

  // So does a message larger than the limit (1009)
  const c = await rawClient(port);
  c.frame(0x1, Buffer.alloc(1500, 97));
  await c.wait(() => c.frames().some(([op]) => op === 0x8));
  assert.equal(c.frames().find(([op]) => op === 0x8)![1].readUInt16BE(0), 1009);

  // And a request that isn't a WebSocket gets a 400
  const plain = await fetch(`http://127.0.0.1:${port}/ws`, { headers: { upgrade: "websocket", connection: "upgrade" } }).catch((e) => e);
  assert.ok(plain instanceof Error || plain.status === 400);
});

const NOTES = 'model User {\n  id: ID\n  email: Email unique\n  password: String min=8\n}\n\nmodel Note {\n  id: ID\n  owner: ID\n  text: String\n}\n\nmodel Secret {\n  id: ID\n  text: String\n}\n\napi users: User\napi notes: Note private\napi secrets: Secret login\n\nauth users\n\nserver fn lastNote() {\n  return db.notes.list({ limit: 1 })\n}\n\npage Home {\n  data notes = api.notes.list() live\n  for n in notes {\n    text n.text\n  }\n}\n';

async function notesApp() {
  const r = compile([{ file: "a.art", src: NOTES }]);
  assert.deepEqual(r.diagnostics, []);
  const { fns } = await import(`data:text/javascript,${encodeURIComponent(r.server!.fns)}`);
  const api = await createApi(r.server!, mkdtempSync(join(tmpdir(), "art-ws-")), fns);
  stops.push(() => api.stop());
  const server = createServer(async (req, res) => { if (!(await api(req, res))) res.writeHead(404).end(); });
  server.on("upgrade", (req, socket, head) => { if (!api.upgrade(req, socket, head)) socket.destroy(); });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  // A visitor with its own cookie
  const visitor = async (email?: string) => {
    let cookie = "";
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${base}/api/${path}`, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const set = res.headers.get("set-cookie");
      if (set) cookie = set.split(";")[0];
      return { status: res.status, headers: res.headers, body: res.status === 204 ? null : await res.json() };
    };
    if (email) await call("POST", "_auth/signup", { email, password: "12345678" });
    const heard: string[][] = [];
    const open = async () => {
      const { body } = await call("POST", "_live", {});
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/_live?t=${body.pass}`);
      ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.t === "ch") heard.push(m.k); };
      await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
      stops.push(() => ws.close());
      return { ws, pass: body.pass as string };
    };
    return { call, open, heard };
  };
  return { base, visitor };
}

const settle = (ms = 200) => new Promise((r) => setTimeout(r, ms));

test("ws: a page hears about rows its user may read, and nothing else", async () => {
  const { visitor } = await notesApp();
  const ana = await visitor("ana@x.co");
  const bea = await visitor("bea@x.co");
  const anon = await visitor();
  const [wa, wb, wn] = [await ana.open(), await bea.open(), await anon.open()];
  for (const { ws } of [wa, wb]) ws.send(JSON.stringify({ t: "sub", k: "notes", s: [{ a: "notes", w: null }] }));
  // An anonymous page can't follow apis that need an account
  wn.ws.send(JSON.stringify({ t: "sub", k: "secrets", s: [{ a: "secrets", w: null }] }));
  wn.ws.send(JSON.stringify({ t: "sub", k: "notes", s: [{ a: "notes", w: null }] }));
  await settle();
  await bea.call("POST", "notes", { text: "de Bea" });
  await ana.call("POST", "secrets", { text: "x" });
  await settle();
  assert.deepEqual(bea.heard, [["notes"]], "Bea hears about her own note");
  assert.deepEqual(ana.heard, [], "Ana doesn't hear about Bea's private note");
  assert.deepEqual(anon.heard, [], "nor does an anonymous page, of notes or secrets");
});

test("ws: the pass works once, and a server fn says which apis it read", async () => {
  const { base, visitor } = await notesApp();
  const ana = await visitor("ana@x.co");
  const { pass } = await ana.open();
  const again = new WebSocket(`${base.replace("http", "ws")}/api/_live?t=${pass}`);
  const failed = await new Promise<boolean>((ok) => { again.onopen = () => ok(false); again.onerror = () => ok(true); });
  assert.equal(failed, true, "a used pass is refused");
  const r = await ana.call("POST", "_fn/lastNote", { args: [] });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("x-art-reads"), "notes");
});
