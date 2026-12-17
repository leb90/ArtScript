// Postgres (DATABASE_URL): the same answers as SQLite, plus what only a shared database has (several
// instances: migrations once, jobs run once, live changes heard by all). Runs when
// ART_TEST_DATABASE_URL points to a database the tests may write to; each test uses a schema of
// its own and drops it.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import pg from "pg";
import { compile } from "../src/compile.ts";
// @ts-ignore: runtime is plain JS
import { createApi, createHandler } from "../runtime/server.js";

const URL_ = process.env.ART_TEST_DATABASE_URL;
const skip = URL_ ? false : "set ART_TEST_DATABASE_URL to a Postgres database to run these";
const servers: ReturnType<typeof createServer>[] = [];
const apis: { close: () => Promise<void> }[] = [];
const schemas: string[] = [];
after(async () => {
  servers.forEach((s) => s.close());
  await Promise.all(apis.map((a) => a.close()));
  if (!URL_ || !schemas.length) return;
  const c = new pg.Client({ connectionString: URL_ });
  await c.connect();
  for (const s of schemas) await c.query(`DROP SCHEMA IF EXISTS "${s}" CASCADE`);
  await c.end();
});

const fresh = () => { const s = `t_${randomBytes(6).toString("hex")}`; schemas.push(s); return s; };
const load = async (code: string) => import(`data:text/javascript,${encodeURIComponent(code)}`) as Promise<{ fns: object; jobs: object }>;

// An app on SQLite (a new folder) or on Postgres (a schema; the same one to restart it).
async function start(src: string, db: "sqlite" | { schema: string }) {
  const r = compile([{ file: "a.art", src }]);
  assert.deepEqual(r.diagnostics, []);
  const mod = await load(r.server!.fns);
  const options = db === "sqlite" ? { databaseUrl: "" } : { databaseUrl: URL_, pgSchema: db.schema };
  const api = await createApi(r.server!, mkdtempSync(join(tmpdir(), "art-pg-")), mod.fns, mod.jobs, options);
  apis.push(api);
  const server = createServer(async (req, res) => { if (!(await api(req, res))) res.writeHead(404).end(); });
  server.on("upgrade", (req, socket, head) => { if (!api.upgrade(req, socket, head)) socket.destroy(); });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, ok));
  const base = `http://localhost:${(server.address() as AddressInfo).port}/api`;
  let cookie = "";
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { api, base, call, as: (c: string) => { cookie = c; }, cookie: () => cookie };
}

// Runs a scenario on SQLite and on Postgres: both must answer the same.
async function same(src: string, scenario: (app: Awaited<ReturnType<typeof start>>) => Promise<unknown>) {
  const lite = await scenario(await start(src, "sqlite"));
  const post = await scenario(await start(src, { schema: fresh() }));
  assert.deepEqual(post, lite);
  return post;
}
const strip = (rows: any[]) => rows.map(({ id, owner, ...r }) => r);

const PRODUCTS = `model P {
  id: ID
  name: String
  price: Number
  active: Bool
  tag: String?
  sku: String unique
}

api ps: P
`;

test("postgres: where, search, sort, limit/offset, count and errors answer as with SQLite", { skip }, async () => {
  const out = await same(PRODUCTS, async ({ call }) => {
    const rows = [
      { name: "Mesa", price: 10, active: true, tag: "wood", sku: "a1" },
      { name: "silla", price: 5.5, active: false, tag: null, sku: "a2" },
      { name: "50% off", price: 20, active: true, tag: "sale", sku: "a3" },
      { name: "a_b", price: 10, active: false, tag: null, sku: "a4" },
      { name: "SILLÓN", price: -1, active: true, tag: "wood", sku: "a5" },
      { name: "back\\slash", price: 0, active: true, tag: "x", sku: "a6" },
    ];
    for (const r of rows) assert.equal((await call("POST", "/ps", r)).status, 201);
    const list = async (q: object) => strip((await call("GET", `/ps?q=${encodeURIComponent(JSON.stringify(q))}`)).body);
    return {
      all: await list({}),
      active: await list({ where: { active: true } }),
      noTag: await list({ where: { tag: null } }),
      ten: await list({ where: { price: 10 } }),
      tenPointZero: await list({ where: { price: 10.0, active: false } }),
      percent: await list({ search: "50%" }),
      underscore: await list({ search: "a_b" }),
      backslash: await list({ search: "k\\s" }),
      caseless: await list({ search: "SILLA" }),
      byPrice: await list({ sort: "price" }),
      byPriceDown: await list({ sort: "-price" }),
      byTag: await list({ sort: "tag" }),
      byTagDown: await list({ sort: "-tag" }),
      page: await list({ sort: "name", limit: 2, offset: 1 }),
      count: (await call("GET", "/ps/_count")).body,
      countWhere: (await call("GET", `/ps/_count?q=${encodeURIComponent(JSON.stringify({ where: { tag: "wood" } }))}`)).body,
      badField: await call("GET", `/ps?q=${encodeURIComponent(JSON.stringify({ where: { nope: 1 } }))}`),
      invalid: (await call("POST", "/ps", { name: "x", price: "1", active: true, sku: "zz" })).status,
      taken: await call("POST", "/ps", { name: "Otra", price: 1, active: true, sku: "a1" }),
      missing: (await call("GET", "/ps/nope")).status,
    };
  }) as any;
  assert.deepEqual(out.active.map((r: any) => r.name), ["Mesa", "50% off", "SILLÓN", "back\\slash"]);
  assert.deepEqual(out.percent.map((r: any) => r.name), ["50% off"]);
  assert.deepEqual(out.underscore.map((r: any) => r.name), ["a_b"], "_ is a character, not a wildcard");
  assert.deepEqual(out.byTag.map((r: any) => r.tag).slice(0, 2), [null, null], "empty values first going up");
  assert.equal(out.taken.status, 409);
});

const NOTES = `model User {
  id: ID
  email: Email
  password: String
  role: String = "user"
}

model Note {
  id: ID
  owner: ID
  text: String
  done: Bool = false
}

api users: User
api notes: Note private

auth users

server fn stats() {
  if !me {
    fail("log in", 401)
  }
  let mine = db.notes.list({ where: { owner: me.id } })
  let open = 0
  for n in mine {
    if !n.done {
      open += 1
    }
  }
  return { all: db.notes.count({ where: { owner: me.id } }), open, missing: db.notes.get("nope"), first: mine.length > 0 ? db.notes.get(mine[0].id)?.text : null }
}

server fn finishAll() {
  if !me {
    fail("log in", 401)
  }
  for n in db.notes.list({ where: { owner: me.id, done: false } }) {
    db.notes.update(n.id, { done: true })
  }
  return db.notes.count({ where: { owner: me.id, done: true } })
}
`;

test("postgres: accounts, sessions, private rows and server fns answer as with SQLite", { skip }, async () => {
  await same(NOTES, async ({ call, as, cookie }) => {
    const ana = await call("POST", "/_auth/signup", { email: "ana@x.co", password: "12345678" });
    const anaCookie = cookie();
    await call("POST", "/notes", { text: "uno" });
    await call("POST", "/notes", { text: "dos", done: true });
    const beto = await call("POST", "/_auth/signup", { email: "beto@x.co", password: "12345678" });
    const betoNotes = (await call("GET", "/notes")).body.length;
    const twice = (await call("POST", "/_auth/signup", { email: "ana@x.co", password: "12345678" })).status;
    as(anaCookie);
    const stats = (await call("POST", "/_fn/stats", { args: [] })).body;
    const finished = (await call("POST", "/_fn/finishAll", { args: [] })).body;
    const me = (await call("GET", "/_auth/me")).body;
    const wrong = (await call("POST", "/_auth/login", { email: "ana@x.co", password: "nope-nope" })).status;
    await call("POST", "/_auth/logout");
    const after = (await call("GET", "/notes")).status;
    return { roles: [ana.body.role, beto.body.role], hasPassword: "password" in ana.body, betoNotes, twice, stats, finished, me: me.email, wrong, after };
  });
});

const ACCOUNTS = `model User {
  id: ID
  email: Email unique
  password: String min=8 max=100
  name: String
  owner: ID
}

api users: User private

auth users
`;

test("postgres: in a private accounts api each account owns itself and password rules see the typed one, as with SQLite", { skip }, async () => {
  const seen = await same(ACCOUNTS, async ({ call, as, cookie }) => {
    const ana = (await call("POST", "/_auth/signup", { email: "ana@x.co", password: "12345678", name: "Ana", owner: "x" })).body;
    const anaCookie = cookie();
    const own = (await call("GET", `/users/${ana.id}`)).status;
    const renamed = (await call("PATCH", `/users/${ana.id}`, { name: "Anita" })).status;
    const long = (await call("PATCH", `/users/${ana.id}`, { password: "x".repeat(101) })).status;
    await call("POST", "/_auth/signup", { email: "bo@x.co", password: "12345678", name: "Bo" });
    const boSees = (await call("GET", "/users")).body.map((u: any) => u.name);
    const boReadsAna = (await call("GET", `/users/${ana.id}`)).status;
    as(anaCookie);
    const anaSees = (await call("GET", "/users")).body.map((u: any) => u.name);
    return { owns: ana.owner === ana.id, own, renamed, long, boSees, boReadsAna, anaSees };
  });
  assert.deepEqual(seen, { owns: true, own: 200, renamed: 200, long: 400, boSees: ["Bo"], boReadsAna: 404, anaSees: ["Anita"] });
});

const CRM = `model Company {
  id: ID
  name: String
}

model Contact {
  id: ID
  name: String
  company: Company cascade
}

model Deal {
  id: ID
  contact: Contact
}

api companies: Company
api contacts: Contact
api deals: Deal
`;

test("postgres: deletes cascade, or nothing is deleted, as with SQLite", { skip }, async () => {
  await same(CRM, async ({ call }) => {
    const acme = (await call("POST", "/companies", { name: "Acme" })).body;
    const globex = (await call("POST", "/companies", { name: "Globex" })).body;
    const ana = (await call("POST", "/contacts", { name: "Ana", company: acme.id })).body;
    await call("POST", "/contacts", { name: "Beto", company: acme.id });
    await call("POST", "/contacts", { name: "Caro", company: globex.id });
    await call("POST", "/deals", { contact: ana.id });
    const blocked = await call("DELETE", `/companies/${acme.id}`); // Ana has a deal: nothing goes
    const kept = (await call("GET", "/contacts")).body.map((c: any) => c.name);
    const ok = (await call("DELETE", `/companies/${globex.id}`)).status;
    const left = (await call("GET", "/contacts")).body.map((c: any) => [c.name, c.company.name]);
    return { blocked: blocked.status, field: blocked.body.field, kept, ok, left };
  });
});

test("postgres: models migrate once across restarts; a required field without default stops", { skip }, async () => {
  const schema = fresh();
  const v1 = await start("model Item {\n  id: ID\n  title: String\n  old: String\n}\n\napi items: Item\n", { schema });
  await v1.call("POST", "/items", { title: "Uno", old: "x" });
  const v2src = 'model Item {\n  id: ID\n  name: String was="title"\n  stock: Number = 3\n}\n\napi items: Item\n';
  const v2 = await start(v2src, { schema });
  assert.deepEqual(strip((await v2.call("GET", "/items")).body), [{ name: "Uno", stock: 3 }]);
  // Started again with the same models: one query, and the data is there.
  const again = await start(v2src, { schema });
  assert.equal((await again.call("GET", "/items")).body.length, 1);
  const v3 = compile([{ file: "a.art", src: "model Item {\n  id: ID\n  name: String\n  stock: Number\n  sku: String\n}\n\napi items: Item\n" }]);
  await assert.rejects(createApi(v3.server!, mkdtempSync(join(tmpdir(), "art-pg-")), {}, {}, { databaseUrl: URL_, pgSchema: schema }), /rows without 'sku'/);
  // Instances starting together on an empty schema set it up once, without errors.
  const many = fresh();
  await Promise.all([1, 2, 3].map(() => start(v2src, { schema: many })));
});

test("postgres: uploaded files are kept in the database when there is no bucket", { skip }, async () => {
  const { base, call } = await start("model P {\n  id: ID\n  photo: File\n}\n\napi ps: P\n", { schema: fresh() });
  const bytes = Buffer.from([0, 1, 2, 250, 255, 10]);
  const up = await (await fetch(`${base}/_files`, { method: "POST", headers: { "content-type": "image/png", "x-file-name": "a.png" }, body: bytes })).json();
  assert.equal(up.size, 6);
  const row = await call("POST", "/ps", { photo: up });
  assert.equal(row.status, 201);
  const got = await fetch(`http://${new URL(base).host}${up.url}`);
  assert.equal(got.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), bytes);
});

test("postgres: a due job runs once among instances; /api/_jobs runs it; text with NUL is a 400", { skip }, async () => {
  const schema = fresh();
  const src = 'model Tick {\n  id: ID\n  at: Number\n  note: String = ""\n}\n\napi ticks: Tick\n\nserver job tick every "1h" {\n  db.ticks.create({ at: Date.now() })\n}\n';
  const a = await start(src, { schema });
  const b = await start(src, { schema });
  const c = new pg.Client({ connectionString: URL_ });
  await c.connect();
  await c.query(`UPDATE "${schema}"._jobs SET last = 0`);
  const [ra, rb] = await Promise.all([a.call("GET", "/_jobs"), b.call("GET", "/_jobs")]);
  assert.deepEqual([...ra.body.ran, ...rb.body.ran], ["tick"], "one of them ran it");
  assert.equal((await a.call("GET", "/ticks")).body.length, 1);
  assert.deepEqual((await b.call("GET", "/_jobs")).body.ran, [], "not due again for an hour");
  await c.end();
  const bad = await a.call("POST", "/ticks", { at: 1, note: "a\u0000b" });
  assert.equal(bad.status, 400);
});

test("postgres: live changes reach the streams of every instance", { skip }, async () => {
  const schema = fresh();
  const src = 'model Msg {\n  id: ID\n  text: String\n}\n\napi msgs: Msg\n\npage Chat {\n  data msgs = api.msgs.list() live\n  for m in msgs {\n    text m.text\n  }\n}\n';
  const a = await start(src, { schema });
  const b = await start(src, { schema });
  const ctl = new AbortController();
  const stream = await fetch(`${a.base}/_events`, { signal: ctl.signal });
  const reader = stream.body!.getReader();
  await reader.read(); // ": live"
  await new Promise((ok) => setTimeout(ok, 300)); // the LISTEN connection is up
  await b.call("POST", "/msgs", { text: "hola" });
  let got = "";
  const deadline = Date.now() + 5000;
  while (!got.includes("data: msgs") && Date.now() < deadline) got += new TextDecoder().decode((await reader.read()).value);
  ctl.abort();
  assert.match(got, /data: msgs/);
});

test("postgres: a WebSocket on one instance hears the rows another instance writes, by its where", { skip }, async () => {
  const schema = fresh();
  const src = 'model Line {\n  id: ID\n  room: String\n  text: String\n}\n\napi lines: Line\n\npage Chat {\n  data lines = api.lines.list({ where: { room: "a" } }) live\n  for l in lines {\n    text l.text\n  }\n}\n';
  const a = await start(src, { schema });
  const b = await start(src, { schema });
  const { body } = await a.call("POST", "/_live", {});
  const ws = new WebSocket(`${a.base.replace("http", "ws")}/_live?t=${body.pass}`);
  const heard: string[][] = [];
  ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.t === "ch") heard.push(m.k); };
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  ws.send(JSON.stringify({ t: "sub", k: "d1", s: [{ a: "lines", w: { room: "a" } }] }));
  await new Promise((ok) => setTimeout(ok, 300)); // the LISTEN connection is up
  await b.call("POST", "/lines", { room: "b", text: "otra sala" });
  await b.call("POST", "/lines", { room: "a", text: "hola" });
  const deadline = Date.now() + 5000;
  while (!heard.length && Date.now() < deadline) await new Promise((ok) => setTimeout(ok, 20));
  await new Promise((ok) => setTimeout(ok, 200));
  ws.close();
  assert.deepEqual(heard, [["d1"]], "only the row of room a, written on the other instance");
});

test("postgres: on Vercel without DATABASE_URL the app says what it needs", { skip }, async () => {
  const r = compile([{ file: "a.art", src: PRODUCTS }]);
  const saved = { VERCEL: process.env.VERCEL, DATABASE_URL: process.env.DATABASE_URL };
  process.env.VERCEL = "1";
  delete process.env.DATABASE_URL;
  try {
    const handler = createHandler(r.server!, {}, new URL(`file://${mkdtempSync(join(tmpdir(), "art-vercel-"))}/`));
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((ok) => server.listen(0, ok));
    const res = await fetch(`http://localhost:${(server.address() as AddressInfo).port}/api/ps`);
    assert.equal(res.status, 500);
    assert.match(await res.text(), /set DATABASE_URL/);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test("postgres: server helpers that use db are awaited, and their fail ends the server fn, as with SQLite", { skip }, async () => {
  const src = `model Box {
  id: ID
  name: String unique
  n: Number
}

model Log {
  id: ID
  box: String
  change: Number
  after: Number
}

api boxes: Box readonly
api logs: Log readonly

fn add(name, change) {
  let b = db.boxes.list({ where: { name } })[0] ?? null
  let after = (b?.n ?? 0) + change
  if after < 0 {
    fail("not enough in " + name)
  }
  if b {
    db.boxes.update(b.id, { n: after })
  } else {
    db.boxes.create({ name, n: after })
  }
  log(name, change, after)
  return after
}

fn log(box, change, after) {
  db.logs.create({ box, change, after })
}

server fn move(from, to, amount) {
  add(from, -amount)
  return add(to, amount)
}

server fn fill(name, amount) {
  return add(name, amount)
}
`;
  const seen = await same(src, async ({ call }) => {
    const filled = (await call("POST", "/_fn/fill", { args: ["a", 10] })).body;
    const moved = (await call("POST", "/_fn/move", { args: ["a", "b", 4] })).body;
    const short = await call("POST", "/_fn/move", { args: ["a", "b", 50] });
    const boxes = (await call("GET", "/boxes")).body.map((b: any) => [b.name, b.n]).sort();
    const logs = (await call("GET", "/logs")).body.map((l: any) => [l.box, l.change, l.after]);
    return { filled, moved, short: [short.status, short.body?.message], boxes, logs };
  });
  assert.deepEqual(seen, {
    filled: 10,
    moved: 4,
    short: [400, "not enough in a"],
    boxes: [["a", 6], ["b", 4]],
    logs: [["a", 10, 10], ["a", -4, 6], ["b", 4, 4]],
  });
});

const SEATS = `model Seat {
  id: ID
  room: String unique
  who: String
}

api seats: Seat

model Save {
  id: ID
  tag: String
  data: String
  extra: String?
}

api saves: Save
`;

test("postgres: a unique value asked for by several requests at the same moment goes to one of them, as with SQLite", { skip }, async () => {
  const out = await same(SEATS, async ({ call }) => {
    const tries = await Promise.all(Array.from({ length: 8 }, (_, i) => call("POST", "/seats", { room: "R1", who: `p${i}` })));
    const lost = tries.find((t) => t.status === 409);
    const a = (await call("POST", "/seats", { room: "A", who: "a" })).body;
    const b = (await call("POST", "/seats", { room: "B", who: "b" })).body;
    const moves = await Promise.all([call("PATCH", `/seats/${a.id}`, { room: "C" }), call("PATCH", `/seats/${b.id}`, { room: "C" })]);
    const rows = (await call("GET", "/seats")).body;
    return {
      statuses: tries.map((t) => t.status).sort(),
      lost: lost && { error: lost.body.error, field: lost.body.field, message: lost.body.message },
      inR1: rows.filter((r: any) => r.room === "R1").length,
      moves: moves.map((m) => m.status).sort(),
      inC: rows.filter((r: any) => r.room === "C").length,
    };
  });
  assert.deepEqual(out, {
    statuses: [201, 409, 409, 409, 409, 409, 409, 409],
    lost: { error: "CONFLICT", field: "room", message: 'room "R1" is already used' },
    inR1: 1,
    moves: [200, 409],
    inC: 1,
  });
});

test("postgres: a value too long to index is stored and found; its field stops being indexed, also after a restart", { skip }, async () => {
  const schema = fresh();
  const big = "x".repeat(700_000);
  const app = await start(SEATS, { schema });
  const c = new pg.Client({ connectionString: URL_ });
  await c.connect();
  try {
    const indexes = async (table = "api_saves") => (await c.query("SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 ORDER BY 1", [schema, table])).rows.map((r) => r.indexname);
    assert.ok((await indexes()).includes("idx_saves_data$t"));
    const made = await app.call("POST", "/saves", { tag: "a", data: big });
    assert.equal(made.status, 201, JSON.stringify(made.body).slice(0, 300));
    assert.equal((await app.call("PATCH", `/saves/${made.body.id}`, { extra: big })).status, 200);
    const where = async (w: object) => (await app.call("GET", `/saves?q=${encodeURIComponent(JSON.stringify({ where: w }))}`)).body.map((r: any) => r.tag);
    assert.deepEqual(await where({ tag: "a" }), ["a"]);
    // a value past the index limit that doesn't compress, short enough for a query string
    const mid = randomBytes(1500).toString("hex");
    assert.equal((await app.call("POST", "/saves", { tag: "m", data: mid })).status, 201);
    assert.deepEqual(await where({ data: mid }), ["m"], "a long value is still found, without an index");
    const now = await indexes();
    assert.ok(!now.includes("idx_saves_data$t") && !now.includes("idx_saves_extra$t"), now.join());
    assert.ok(now.includes("idx_saves_tag$t"), "the other fields keep theirs");
    // another start (a new function instance, a new version of the models) doesn't bring it back
    const again = await start(SEATS + "\nmodel Other {\n  id: ID\n}\n\napi others: Other\n", { schema });
    assert.equal((await again.call("POST", "/saves", { tag: "b", data: big + "y" })).status, 201);
    assert.ok(!(await indexes()).includes("idx_saves_data$t"));
    const seats = await indexes("api_seats");
    assert.ok(seats.includes("idx_seats_room$t$u") && !seats.includes("idx_seats_room$t"), `unique fields get a unique index: ${seats.join()}`);
  } finally {
    await c.end();
  }
});

test("postgres: a field made unique over rows that already repeat a value keeps working, with a warning", { skip }, async () => {
  const schema = fresh();
  const plain = SEATS.replace("room: String unique", "room: String");
  const before = await start(plain, { schema });
  for (const who of ["a", "b"]) assert.equal((await before.call("POST", "/seats", { room: "R1", who })).status, 201);
  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (m: string) => warned.push(String(m));
  try {
    const after = await start(SEATS, { schema });
    assert.match(warned.join("\n"), /seats\.room is unique, but some rows share a value/);
    assert.equal((await after.call("POST", "/seats", { room: "R1", who: "c" })).status, 409, "the check before the write still applies");
    assert.equal((await after.call("POST", "/seats", { room: "R2", who: "d" })).status, 201);
  } finally {
    console.warn = warn;
  }
});

test("postgres: two sign-ups with the same email at the same moment make one account, as with SQLite", { skip }, async () => {
  const out = await same(NOTES, async ({ call }) => {
    const tries = await Promise.all(Array.from({ length: 5 }, () => call("POST", "/_auth/signup", { email: "same@x.co", password: "12345678" })));
    const lost = tries.find((t) => t.status === 409);
    return { statuses: tries.map((t) => t.status).sort(), message: lost?.body.message };
  }) as { statuses: number[]; message?: string };
  assert.equal(out.statuses.filter((s: number) => s === 409).length, 4, JSON.stringify(out));
  assert.equal(out.message, "email 'same@x.co' is already registered");
});
