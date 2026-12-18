// `data ... live`: over a WebSocket each page says what its live data read, and only the data a
// change concerns reload; without a WebSocket the event stream names the apis that changed.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import { compile } from "../src/compile.ts";
import { parse } from "../src/parser.ts";
import { printProgram } from "../src/printer.ts";
// @ts-ignore: runtime is plain JS
import { $api, $data, $server, effect, root, setApiBase } from "../runtime/runtime.js";
// @ts-ignore: runtime is plain JS
import { createApi } from "../runtime/server.js";

const SRC = 'model Msg {\n  id: ID\n  text: String\n}\n\napi msgs: Msg\n\npage Chat {\n  data msgs = api.msgs.list() live\n\n  for m in msgs {\n    text m.text\n  }\n}\n';

const servers: ReturnType<typeof createServer>[] = [];
const apis: { stop?: () => void }[] = [];
const roots: (() => void)[] = [];
afterEach(() => { for (const d of roots.splice(0)) d(); });
after(() => {
  for (const a of apis) a.stop?.();
  for (const s of servers) { s.closeAllConnections(); s.close(); }
});

// An app's api behind a server; `upgrade: false` is a host where WebSockets don't get through.
async function start(src: string, { upgrade = true } = {}) {
  const r = compile([{ file: "a.art", src }]);
  assert.deepEqual(r.diagnostics, []);
  const { fns } = await import(`data:text/javascript,${encodeURIComponent(r.server!.fns)}`);
  const api = await createApi(r.server!, mkdtempSync(join(tmpdir(), "art-live-")), fns);
  apis.push(api);
  const upgrades: string[] = [];
  const server = createServer(async (req, res) => { if (!(await api(req, res))) res.writeHead(404).end(); });
  if (upgrade) server.on("upgrade", (req, socket, head) => { upgrades.push(req.url ?? ""); if (!api.upgrade(req, socket, head)) socket.destroy(); });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, ok));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  setApiBase(base);
  const write = (path: string, body: unknown, method = "POST") => fetch(`${base}/api/${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  return { base, upgrades, write };
}

const until = async (ok: () => boolean, ms = 2000) => { for (let i = 0; i < ms / 10 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)); };
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));

test("live: syntax, and it compiles to a live $data", () => {
  assert.equal(printProgram(parse(SRC, "t")), SRC);
  const r = compile([{ file: "a.art", src: SRC }]);
  assert.deepEqual(r.diagnostics, []);
  assert.match(r.js!, /\$\.\$data\(\(\) => [^\n]*\.list\(\), \[\], true\)/);
  assert.equal(r.server!.live, true);
});

test("live: over a WebSocket, another client's write reloads only the data it concerns", async () => {
  const src = 'model Line {\n  id: ID\n  room: String\n  text: String\n}\n\napi lines: Line\n';
  const { upgrades, write } = await start(src);
  const loads = { a: 0, b: 0, one: 0 };
  let a: { text: string }[] = [], b: { text: string }[] = [];
  let one = null as { text: string } | null;
  const first = await write("lines", { room: "b", text: "primera" });
  roots.push(root(() => {
    const ra = $data(() => { loads.a++; return $api("lines").list({ where: { room: "a" } }); }, [], true);
    const rb = $data(() => { loads.b++; return $api("lines").list({ where: { room: "b" } }); }, [], true);
    const r1 = $data(() => { loads.one++; return $api("lines").get(first.id); }, null, true);
    effect(() => { a = ra.v; b = rb.v; one = r1.v; });
  }));
  await until(() => upgrades.length > 0 && b.length === 1);
  await settle(300); // the socket is open and each data said what it reads
  assert.match(upgrades[0], /^\/api\/_live\?t=[0-9a-f]+$/, "it opened /api/_live with a pass");
  const before = { ...loads };
  await write("lines", { room: "a", text: "hola" });
  await until(() => a.length === 1);
  await settle();
  assert.deepEqual(a.map((l) => l.text), ["hola"]);
  assert.equal(loads.a, before.a + 1, "the room a list reloaded once");
  assert.equal(loads.b, before.b, "the room b list didn't");
  assert.equal(loads.one, before.one, "nor the other row");
  await write(`lines/${first.id}`, { text: "editada" }, "PATCH");
  await until(() => one?.text === "editada");
  await settle();
  assert.equal(one?.text, "editada");
  assert.deepEqual(b.map((l) => l.text), ["editada"], "the list it is in reloaded too");
  assert.equal(loads.a, before.a + 1, "room a didn't");
  // a row that moves out of a list (its old values matched) reloads that list
  await write(`lines/${first.id}`, { room: "c" }, "PATCH");
  await until(() => b.length === 0);
  assert.deepEqual(b, []);
});

test("live: a server fn in a live data reloads when the apis it read change", async () => {
  const src = 'model Line {\n  id: ID\n  text: String\n}\n\nmodel Other {\n  id: ID\n  n: Number\n}\n\napi lines: Line\napi others: Other\n\nserver fn countLines() {\n  return db.lines.count()\n}\n';
  const { write } = await start(src);
  let n = -1, loads = 0;
  roots.push(root(() => {
    const c = $data(() => { loads++; return ($server() as { countLines: () => Promise<number> }).countLines(); }, null, true);
    effect(() => { n = c.v ?? -1; });
  }));
  await until(() => n === 0);
  await settle(400);
  const before = loads;
  await write("others", { n: 1 });
  await settle(300);
  assert.equal(loads, before, "a change to an api it didn't read doesn't reload it");
  await write("lines", { text: "x" });
  await until(() => n === 1);
  assert.equal(n, 1);
  assert.equal(loads, before + 1);
});

test("server fn ... quiet: a call from an action doesn't reload the page's data", async () => {
  const src = SRC + '\nserver fn ping(n) quiet {\n  return n + 1\n}\n\nserver fn pong(n) {\n  return n + 1\n}\n';
  assert.equal(printProgram(parse(src, "t")), src);
  const r = compile([{ file: "a.art", src }]);
  assert.deepEqual(r.diagnostics, []);
  assert.match(r.js!, /\$\.\$server\(\["ping"\]\)/);
  await start(src);
  const server = $server(["ping"]) as { ping: (n: number) => Promise<number>; pong: (n: number) => Promise<number> };
  let runs = 0;
  roots.push(root(() => {
    const msgs = $data(() => { runs++; return $api("msgs").list(); }, []);
    effect(() => { msgs.v; });
  }));
  await settle();
  assert.equal(runs, 1);
  assert.equal(await server.ping(1), 2);
  await settle();
  assert.equal(runs, 1, "quiet: nothing was read again");
  assert.equal(await server.pong(1), 2);
  await settle();
  assert.equal(runs, 2);
});

test("live: where WebSockets don't get through, the event stream still reloads the data", async () => {
  const { upgrades, write } = await start(SRC, { upgrade: false });
  let seen: { text: string }[] = [];
  roots.push(root(() => {
    const msgs = $data(() => $api("msgs").list(), [], true);
    effect(() => { seen = msgs.v; });
  }));
  await settle(2500); // two failed tries, then the stream
  await write("msgs", { text: "hola" });
  await until(() => seen.length === 1, 4000);
  assert.deepEqual(upgrades, []);
  assert.deepEqual(seen.map((m) => m.text), ["hola"]);
});
