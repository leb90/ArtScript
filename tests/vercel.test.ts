// `art build --vercel`: Vercel's Build Output API. The output is checked as files, and (with
// ART_TEST_DATABASE_URL) served the way Vercel serves it: a static file when there is one, the
// function for the rest, with VERCEL=1 and the data in Postgres.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import pg from "pg";

const URL_ = process.env.ART_TEST_DATABASE_URL;
const servers: Server[] = [];
const schemas: string[] = [];
after(async () => {
  servers.forEach((s) => s.close());
  if (!URL_ || !schemas.length) return;
  const c = new pg.Client({ connectionString: URL_ });
  await c.connect();
  for (const s of schemas) await c.query(`DROP SCHEMA IF EXISTS "${s}" CASCADE`);
  await c.end();
});

// The SSR fixture as a project of its own, with the Postgres driver installed.
function build(extra = "") {
  const dir = mkdtempSync(join(tmpdir(), "art-vercel-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "app.art"), readFileSync("tests/fixtures/ssr/app.art", "utf8") + extra);
  writeFileSync(join(dir, "package.json"), '{ "type": "module" }\n');
  symlinkSync(resolve("node_modules"), join(dir, "node_modules"), "junction"); // on Windows a symlink needs an administrator; a junction doesn't
  const log = execFileSync(process.execPath, [resolve("src/cli.ts"), "build", "--vercel"], { cwd: dir, encoding: "utf8", stdio: "pipe" });
  return { dir, out: join(dir, ".vercel", "output"), log };
}

test("art build --vercel: static files, one function, and its config", () => {
  const { out, log } = build('\nmodel Tick {\n  id: ID\n}\n\napi ticks: Tick\n\nserver job tick every "1d" {\n  db.ticks.create({})\n}\n');
  assert.match(log, /vercel: .*\.vercel\/output/);
  const config = JSON.parse(readFileSync(join(out, "config.json"), "utf8"));
  assert.deepEqual(config.routes, [{ handle: "filesystem" }, { src: "/(.*)", dest: "/app" }]);
  assert.deepEqual(config.crons, [{ path: "/api/_jobs", schedule: "0 0 * * *" }]);
  const vc = JSON.parse(readFileSync(join(out, "functions", "app.func", ".vc-config.json"), "utf8"));
  assert.equal(vc.runtime, "nodejs24.x");
  assert.equal(vc.handler, "index.mjs");
  assert.equal(JSON.parse(readFileSync(join(out, "functions", "app.func", "package.json"), "utf8")).type, "module", "app.js is an ES module");
  // Vercel's Node doesn't guess the module format: the function's folder alone, loaded that way,
  // must read app.js as an ES module (it then fails on `document`, which the renderer provides).
  const alone = mkdtempSync(join(tmpdir(), "art-vercel-fn-"));
  cpSync(join(out, "functions", "app.func"), alone, { recursive: true });
  const load = spawnSync(process.execPath, ["--no-experimental-detect-module", "--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(join(alone, "app.js")).href)})`], { encoding: "utf8" });
  assert.doesNotMatch(load.stderr, /require\(\) ES Module|Unexpected token 'export'|Cannot use import statement/, load.stderr);
  assert.ok(existsSync(join(out, "static", "app.js")) && existsSync(join(out, "static", "app.css")));
  assert.ok(!existsSync(join(out, "static", "index.html")), "pages are rendered by the function");
  assert.ok(existsSync(join(out, "functions", "app.func", "index.html")) && existsSync(join(out, "functions", "app.func", "app.js")));
  const fn = readFileSync(join(out, "functions", "app.func", "index.mjs"), "utf8");
  assert.match(fn, /export \{[^}]*as default/);
  assert.doesNotMatch(fn, /from "pg"/, "the Postgres driver is bundled in");
});

test("art build --vercel: served as Vercel serves it, on Postgres", { skip: URL_ ? false : "set ART_TEST_DATABASE_URL" }, async () => {
  const { out: built } = build();
  // Vercel deploys the function's folder alone: no package.json of the project above it.
  const out = mkdtempSync(join(tmpdir(), "art-vercel-out-"));
  cpSync(built, out, { recursive: true });
  const schema = `t_${randomBytes(6).toString("hex")}`;
  schemas.push(schema);
  const env = { VERCEL: "1", DATABASE_URL: URL_!, ART_PG_SCHEMA: schema };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  let handler: (req: unknown, res: unknown) => Promise<void>;
  try {
    handler = (await import(pathToFileURL(join(out, "functions", "app.func", "index.mjs")).href)).default;
    await (handler as any).ready;
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  const server = createServer((req, res) => {
    const file = join(out, "static", decodeURIComponent(new URL(req.url!, "http://x").pathname));
    if (file.startsWith(join(out, "static") + "/") && existsSync(file) && extname(file)) return res.writeHead(200).end(readFileSync(file));
    req.headers["x-forwarded-proto"] = "https";
    handler(req, res);
  });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, ok));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const json = { "content-type": "application/json" };

  assert.equal((await fetch(`${base}/app.js`)).status, 200);
  await fetch(`${base}/api/products`, { method: "POST", headers: json, body: JSON.stringify({ name: "Blue chair" }) });
  const home = await (await fetch(`${base}/`)).text();
  assert.match(home, /<div id="app">.*Blue chair.*<\/div><script type="application\/json" id="art-data">/s, "the page arrives rendered, with its data");
  const anon = await fetch(`${base}/admin`, { redirect: "manual" });
  assert.equal(anon.headers.get("location"), "/login?next=%2Fadmin");
  const signup = await fetch(`${base}/api/_auth/signup`, { method: "POST", headers: json, body: JSON.stringify({ email: "a@x.co", password: "12345678" }) });
  const cookie = signup.headers.get("set-cookie")!;
  assert.match(cookie, /; Secure/, "over HTTPS the cookie is Secure");
  const admin = await fetch(`${base}/admin`, { headers: { cookie: cookie.split(";")[0] }, redirect: "manual" });
  assert.match(await admin.text(), /Secret area/);
  assert.equal((await fetch(`${base}/package.json`)).headers.get("content-type")?.includes("json"), false, "the function's package.json isn't served");
  assert.equal((await fetch(`${base}/index.mjs`)).status, 200);
  assert.doesNotMatch(await (await fetch(`${base}/index.mjs`)).text(), /createHandler/, "the function's own code isn't served");
});

test("art build --vercel: live data uses the event stream, and with ART_WEBSOCKET=on a WebSocket on the exported server", { skip: URL_ ? false : "set ART_TEST_DATABASE_URL" }, async () => {
  const { out: built } = build();
  const schema = `t_${randomBytes(6).toString("hex")}`;
  schemas.push(schema);
  const env: Record<string, string> = { VERCEL: "1", DATABASE_URL: URL_!, ART_PG_SCHEMA: schema };
  const saved = Object.fromEntries(["VERCEL", "DATABASE_URL", "ART_PG_SCHEMA", "ART_WEBSOCKET"].map((k) => [k, process.env[k]]));
  // Vercel loads the function's folder alone, each copy a module of its own.
  const load = async () => {
    const out = mkdtempSync(join(tmpdir(), "art-vercel-out-"));
    cpSync(built, out, { recursive: true });
    return (await import(pathToFileURL(join(out, "functions", "app.func", "index.mjs")).href)).default;
  };
  const listen = async (s: Server) => {
    servers.push(s);
    await new Promise<void>((ok) => s.listen(0, ok));
    return `localhost:${(s.address() as AddressInfo).port}`;
  };
  const json = { "content-type": "application/json" };
  try {
    Object.assign(process.env, env);
    delete process.env.ART_WEBSOCKET;
    // By default the export is the (req, res) handler, and the page is told to use the event stream.
    const handler = await load();
    assert.equal(typeof handler, "function");
    await handler.ready;
    const plain = await listen(createServer(handler));
    const none = await fetch(`http://${plain}/api/_live`, { method: "POST", headers: json, body: "{}" });
    assert.equal(none.status, 200, "no 404: the browser would log it as an error on every page");
    assert.deepEqual(await none.json(), { pass: null });

    // ART_WEBSOCKET=on: an http.Server that takes the upgrade itself.
    process.env.ART_WEBSOCKET = "on";
    const server = await load();
    assert.ok(server instanceof (await import("node:http")).Server, "the export is an http.Server");
    await (server.listeners("request")[0] as unknown as { ready: Promise<void> }).ready;
    const host = await listen(server);
    const { pass } = await (await fetch(`http://${host}/api/_live`, { method: "POST", headers: json, body: "{}" })).json();
    const ws = new WebSocket(`ws://${host}/api/_live?t=${pass}`);
    const heard: string[] = [];
    await new Promise<void>((ok, fail) => {
      ws.onerror = () => fail(new Error("the WebSocket didn't open"));
      ws.onmessage = (e) => {
        heard.push(String(e.data));
        if (String(e.data).includes('"hi"')) ok();
      };
    });
    ws.send(JSON.stringify({ t: "sub", k: "d1", s: [{ a: "products", w: { name: "Lamp" } }] }));
    ws.send(JSON.stringify({ t: "sub", k: "d2", s: [{ a: "products", w: { name: "Table" } }] }));
    await new Promise((ok) => setTimeout(ok, 100));
    await fetch(`http://${host}/api/products`, { method: "POST", headers: json, body: JSON.stringify({ name: "Lamp" }) });
    const deadline = Date.now() + 5000;
    while (!heard.some((m) => m.includes('"ch"')) && Date.now() < deadline) await new Promise((ok) => setTimeout(ok, 50));
    ws.close();
    assert.deepEqual(heard.filter((m) => m.includes('"ch"')).map((m) => JSON.parse(m).k), [["d1"]], "only the data whose where the new row matches");
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
