// Auth (signup/login/logout/me), login/private apis and server fns: language, server and end to end.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { check } from "../src/checker.ts";
import { compile } from "../src/compile.ts";
import { parse } from "../src/parser.ts";
import { printProgram } from "../src/printer.ts";
// @ts-ignore: runtime is plain JS
import { createApi } from "../runtime/server.js";
import { all, mountApp } from "./helpers.ts";

const NOTES = readFileSync("examples/notes/app.art", "utf8");
const types = (src: string) => check(parse(src, "t.art")).map((d) => d.type);
const BASE = "model User {\n  id: ID\n  email: Email\n  password: String\n}\nmodel Note {\n  id: ID\n  owner: ID\n  text: String\n}\napi users: User\n";

// ---------- language ----------
test("auth: needs an api whose model has email: Email and password: String", () => {
  assert.deepEqual(types(BASE + "auth users"), []);
  assert.deepEqual(types(BASE + "auth usrs"), ["UNKNOWN_TYPE"]);
  assert.deepEqual(types("model U {\n  id: ID\n  email: String\n}\napi us: U\nauth us"), ["MISSING_FIELD"]);
});

test("api access: login/private need auth, private needs owner: ID", () => {
  assert.deepEqual(types(BASE + "api notes: Note private"), ["AUTH_REQUIRED"]);
  assert.deepEqual(types(BASE + "auth users\napi notes: Note private"), []);
  assert.deepEqual(types(BASE + "auth users\napi accounts: User private"), ["MISSING_FIELD"]); // User has no owner
});

test("private apis fill owner on create; public ones don't", () => {
  const page = (api: string) => `${BASE}auth users\napi notes: Note ${api}\npage P {\n  button "x" -> api.notes.create({ text: "a" })\n}`;
  assert.deepEqual(types(page("private")), []);
  assert.deepEqual(types(page("login")), ["MISSING_FIELD"]);
});

test("auth client: methods, argument checks and synonyms", () => {
  const page = (body: string) => `${BASE}auth users\npage P {\n${body}\n}`;
  assert.deepEqual(types(page('  data me = auth.me()\n  text me?.email ?? "-"\n  button "in" -> auth.login("a@b.co", "secreto123")\n  button "out" -> auth.logout()')), []);
  assert.deepEqual(types(page('  button "x" -> auth.signup({ email: "a@b.co" })')), ["MISSING_FIELD"]);
  assert.deepEqual(types(page('  button "x" -> auth.login("a@b.co")')), ["TYPE_MISMATCH"]);
  const [d] = check(parse(page('  button "x" -> auth.register({ email: "a@b.co", password: "x" })'), "t"));
  assert.deepEqual([d.type, d.fixes], ["UNKNOWN_FIELD", ["signup"]]);
});

test("server fn: db is synchronous, me/fail exist, return type reaches the client", () => {
  const src = `${BASE}auth users\nserver fn count() {\n  if !me {\n    fail("no")\n  }\n  return db.users.list().length + me.email.length\n}\npage P {\n  data n = server.count()\n  text (n ?? 0) + 1\n}`;
  assert.deepEqual(types(src), []);
  // Without the early `fail`, `me` may be null.
  assert.deepEqual(types(src.replace('  if !me {\n    fail("no")\n  }\n', "")), ["POSSIBLY_EMPTY"]);
  // `db` and `me` only exist on the server.
  assert.deepEqual(types(`${BASE}page P {\n  text db.users.list().length\n}`), ["UNDEFINED_NAME"]);
});

test("server fn: a parameter may be named like db, me, fail or email (it hides it)", async () => {
  const r = compile([{ file: "a.art", src: `${BASE}auth users\nserver fn invite(email, me) {\n  return { email, me, users: db.users.count() }\n}\n` }]);
  assert.deepEqual(r.diagnostics, []);
  const { fns } = await import(`data:text/javascript,${encodeURIComponent(r.server!.fns)}`);
  const db = { users: { count: async () => 3 } };
  assert.deepEqual(await fns.invite({ db, me: null, fail() {}, email() {} }, "a@x.co", "x"), { email: "a@x.co", me: "x", users: 3 });
});

test("fmt: auth, access modifiers and server fns round-trip canonically", () => {
  assert.equal(printProgram(parse(NOTES, "n")), NOTES);
});

// ---------- server ----------
const servers: Server[] = [];
after(() => servers.forEach((s) => s.close()));

async function startNotes() {
  const server_ = compile([{ file: "n", src: NOTES }]).server!;
  const { fns } = await import(`data:text/javascript,${encodeURIComponent(server_.fns)}`);
  const api = await createApi(server_, mkdtempSync(join(tmpdir(), "art-auth-")), fns);
  const server = createServer(async (req, res) => { if (!(await api(req, res))) res.writeHead(404).end(); });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, r));
  return `http://localhost:${(server.address() as AddressInfo).port}`;
}

// A fetch with its own cookie jar (Node's fetch doesn't keep cookies).
function client(base: string) {
  let cookie = "";
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}/api/${path}`, {
      method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  return call;
}

test("server: sessions, private rows, account protection and server fns", async () => {
  const base = await startNotes();
  const ana = client(base), bo = client(base), anon = client(base);

  assert.equal((await anon("GET", "notes")).status, 401);
  const a = await ana("POST", "_auth/signup", { name: "Ana", email: "ana@x.co", password: "secreto123" });
  assert.equal(a.status, 201);
  assert.equal(a.body.password, undefined, "password is never returned");
  assert.equal((await anon("POST", "_auth/signup", { name: "A", email: "ana@x.co", password: "secreto123" })).status, 409);
  assert.equal((await anon("POST", "_auth/signup", { name: "A", email: "z@x.co", password: "corta" })).status, 400);
  await bo("POST", "_auth/signup", { name: "Bo", email: "bo@x.co", password: "secreto456" });

  const note = (await ana("POST", "notes", { text: "pan", done: false, owner: "someone-else" })).body;
  assert.equal(note.owner, a.body.id, "owner always comes from the session");
  assert.deepEqual((await bo("GET", "notes")).body, []);
  assert.equal((await bo("DELETE", `notes/${note.id}`)).status, 404);
  assert.equal((await bo("PATCH", `notes/${note.id}`, { done: true })).status, 404);

  // Nobody can take over another account through the users api.
  assert.equal((await bo("PATCH", `users/${a.body.id}`, { password: "hackeado1" })).status, 403);
  assert.equal((await bo("DELETE", `users/${a.body.id}`)).status, 403);
  assert.equal((await bo("POST", "users", { name: "X", email: "x@x.co", password: "secreto789" })).status, 403);
  assert.equal((await anon("GET", "users")).status, 401);
  assert.ok((await bo("GET", "users")).body.every((u: any) => u.password === undefined));

  assert.deepEqual((await ana("POST", "_fn/stats", { args: [] })).body, { total: 1, done: 0 });
  assert.equal((await anon("POST", "_fn/stats", { args: [] })).status, 401);
  assert.equal((await anon("POST", "_fn/nope", { args: [] })).status, 404);

  assert.equal((await anon("POST", "_auth/login", { email: "ana@x.co", password: "mal" })).status, 401);
  const relog = client(base);
  assert.equal((await relog("POST", "_auth/login", { email: "ana@x.co", password: "secreto123" })).status, 200);
  assert.equal((await relog("GET", "notes")).body.length, 1);
  await relog("POST", "_auth/logout");
  assert.equal((await relog("GET", "_auth/me")).body, null);
});

// An app's own server (any source), with a fetch that keeps its cookie.
async function startApp(src: string, dir = mkdtempSync(join(tmpdir(), "art-auth-"))) {
  const r = compile([{ file: "a.art", src }]);
  assert.deepEqual(r.diagnostics, []);
  const { fns } = await import(`data:text/javascript,${encodeURIComponent(r.server!.fns)}`);
  const api = await createApi(r.server!, dir, fns);
  const server = createServer(async (req, res) => { if (!(await api(req, res))) res.writeHead(404).end(); });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  return { base, dir, close: async () => { server.close(); await api.close(); } };
}

const RULED = `model User {
  id: ID
  email: Email unique
  password: String min=8 max=100
  name: String min=2 max=60
  verified: Bool
}
api users: User login
auth users
server fn rename(n) {
  if !me {
    fail("log in", 401)
  }
  return db.users.update(me.id, { name: n })
}
`;

test("password rules apply to the password as typed, never to the stored hash", async () => {
  const { base, dir } = await startApp(RULED);
  const ana = client(base);
  const tokenIn = (kind: string) => /token=(\w+)/.exec(readFileSync(join(dir, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).findLast((m) => m.text.includes(kind)).text)![1];
  const tooLong = "x".repeat(101);

  assert.match((await ana("POST", "_auth/signup", { name: "Ana", email: "ana@x.co", password: tooLong })).body.message, /invalid password: expected at most 100 characters/);
  const a = (await ana("POST", "_auth/signup", { name: "Ana", email: "ana@x.co", password: "secreto123" })).body;
  // The stored hash is longer than 100 characters: writes that keep it don't check it.
  assert.equal((await ana("POST", "_auth/verify", { token: tokenIn("verify-email") })).status, 204);
  assert.equal((await ana("PATCH", `users/${a.id}`, { name: "Anita" })).status, 200);
  assert.equal((await ana("PUT", `users/${a.id}`, { email: "ana@x.co", name: "Ana B", verified: true })).status, 200);
  assert.deepEqual((await ana("POST", "_fn/rename", { args: ["Ana C"] })).body.name, "Ana C");
  // A new password is checked as typed (a change, a reset), then hashed, even one that looks like a hash.
  assert.match((await ana("PATCH", `users/${a.id}`, { password: tooLong })).body.message, /at most 100 characters, got 101/);
  assert.equal((await ana("PATCH", `users/${a.id}`, { password: "scrypt$ab$cd" })).status, 200);
  assert.equal((await client(base)("POST", "_auth/login", { email: "ana@x.co", password: "scrypt$ab$cd" })).status, 200);
  await ana("POST", "_auth/reset-request", { email: "ana@x.co" });
  const token = tokenIn("reset-password");
  assert.match((await ana("POST", "_auth/reset", { token, password: tooLong })).body.message, /at most 100 characters/);
  await ana("POST", "_auth/reset-request", { email: "ana@x.co" });
  assert.equal((await ana("POST", "_auth/reset", { token: tokenIn("reset-password"), password: "otra-clave-1" })).status, 204);
  assert.equal((await client(base)("POST", "_auth/login", { email: "ana@x.co", password: "otra-clave-1" })).status, 200);
});

const PRIVATE = (access: string, owner: string) => `model User {
  id: ID
  email: Email unique
  password: String min=8 max=100
  name: String
  role: String = "user"
  owner: ${owner}
}
api users: User ${access}
auth users
server fn addStaff(email) {
  if !me {
    fail("log in", 401)
  }
  return db.users.create({ email, password: "secreto789", name: "Staff", owner: me.id })
}
`;

test("private accounts api: each account is its own owner, so it reads and changes its own row", async () => {
  const { base } = await startApp(PRIVATE("private", "ID"));
  const ana = client(base), bo = client(base), staff = client(base);
  // The first account (the admin) and the next ones; the client can't pick the owner.
  const a = await ana("POST", "_auth/signup", { name: "Ana", email: "ana@x.co", password: "secreto123", owner: "someone-else" });
  assert.equal(a.status, 201);
  assert.deepEqual([a.body.role, a.body.owner], ["admin", a.body.id]);
  assert.deepEqual((await ana("GET", `users/${a.body.id}`)).body.name, "Ana");
  assert.deepEqual((await ana("PATCH", `users/${a.body.id}`, { name: "Anita" })).body.owner, a.body.id);
  const b = (await bo("POST", "_auth/signup", { name: "Bo", email: "bo@x.co", password: "secreto456" })).body;
  assert.deepEqual([b.role, b.owner], ["user", b.id]);
  assert.deepEqual((await bo("GET", "users")).body.map((u: any) => u.name), ["Bo"]);
  assert.equal((await bo("GET", `users/${a.body.id}`)).status, 404);
  // An account a server fn gives an owner belongs to that owner, and still sees itself.
  const s = (await ana("POST", "_fn/addStaff", { args: ["staff@x.co"] })).body;
  assert.equal(s.owner, a.body.id);
  assert.deepEqual((await ana("GET", "users")).body.map((u: any) => u.name), ["Anita", "Staff"]);
  await staff("POST", "_auth/login", { email: "staff@x.co", password: "secreto789" });
  assert.equal((await staff("GET", `users/${s.id}`)).status, 200);
});

test("private accounts api: an account stored without an owner (before 0.3.2) reads its row and gets one", async () => {
  const before = await startApp(PRIVATE("login", "ID?"));
  const c = (await client(before.base)("POST", "_auth/signup", { name: "Carla", email: "carla@x.co", password: "secreto123" })).body;
  assert.equal(c.owner, undefined);
  await before.close();
  const { base } = await startApp(PRIVATE("private", "ID?"), before.dir);
  const carla = client(base);
  assert.equal((await carla("POST", "_auth/login", { email: "carla@x.co", password: "secreto123" })).status, 200);
  assert.equal((await carla("GET", `users/${c.id}`)).status, 200);
  assert.equal((await carla("PATCH", `users/${c.id}`, { name: "Carla B" })).body.owner, c.id);
  assert.deepEqual((await carla("GET", "users")).body.map((u: any) => [u.name, u.owner]), [["Carla B", c.id]]);
});

// ---------- end to end ----------
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(cond(), "condition not reached");
};

test("e2e: sign up, add and toggle notes, stats update, log out", async () => {
  const base = await startNotes();
  // The browser keeps the session cookie; emulate it for the page's fetch calls.
  let cookie = "";
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const res = await realFetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), cookie } });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return res;
  }) as typeof fetch;
  try {
    const { root } = await mountApp(NOTES, (rt) => rt.setApiBase(base));
    const text = () => all(root, "span").map((s) => s.textContent).concat(all(root, "h2").map((h) => h.textContent));
    await until(() => text().includes("Notes"));

    const [name, email, password] = all(root, "input");
    name.typeText("Ana");
    email.typeText("ana@x.co");
    password.typeText("secreto123");
    all(root, "button").find((b) => b.textContent === "Sign up")!.click();
    await until(() => text().includes("Ana's notes"));
    await until(() => text().includes("0 of 0 done"));

    const note = all(root, "input")[0];
    note.typeText("comprar pan");
    all(root, "form")[0].submit();
    await until(() => text().includes("comprar pan") && text().includes("0 of 1 done"));

    all(root, "button").find((b) => b.textContent === "○")!.click();
    await until(() => text().includes("1 of 1 done"));
    assert.ok(all(root, "span").find((s) => s.textContent === "comprar pan")!.className.includes("a-muted"));

    all(root, "button").find((b) => b.textContent === "Log out")!.click();
    await until(() => text().includes("Notes") && !text().includes("Ana's notes"));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a verified email: only the link verifies it, and another email has to be verified again", async () => {
  const { base, dir } = await startApp(RULED);
  const ana = client(base);
  const mails = () => readFileSync(join(dir, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const tokenOf = (m: { text: string }) => /token=(\w+)/.exec(m.text)![1];
  const a = (await ana("POST", "_auth/signup", { name: "Ana", email: "ana@x.co", password: "secreto123" })).body;
  assert.equal((await ana("PATCH", `users/${a.id}`, { verified: true })).status, 403);
  assert.equal((await ana("GET", "_auth/me")).body.verified, false);
  assert.equal((await ana("POST", "_auth/verify", { token: tokenOf(mails().at(-1)) })).status, 204);
  assert.equal((await ana("PATCH", `users/${a.id}`, { name: "Ana B", verified: true })).body.verified, true, "a page that sends the whole row back");

  const moved = (await ana("PATCH", `users/${a.id}`, { email: "ana@y.co", verified: true })).body;
  assert.deepEqual([moved.email, moved.verified], ["ana@y.co", false]);
  assert.equal(mails().at(-1).to, "ana@y.co");
  assert.equal((await ana("POST", "_auth/verify", { token: tokenOf(mails().at(-1)) })).status, 204);
  assert.equal((await ana("GET", "_auth/me")).body.verified, true);
});
