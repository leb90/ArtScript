// `auth users with google`: the OAuth flow against a fake provider (the endpoints come from env).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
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

const SRC = "model User {\n  id: ID\n  email: Email\n  password: String\n  name: String\n}\n\napi users: User\n\nauth users with google\n";
const servers: ReturnType<typeof createServer>[] = [];
after(() => servers.forEach((s) => s.close()));
const listen = async (s: ReturnType<typeof createServer>) => { servers.push(s); await new Promise<void>((ok) => s.listen(0, ok)); return `http://localhost:${(s.address() as AddressInfo).port}`; };

test("oauth: syntax and checks", () => {
  assert.equal(printProgram(parse(SRC, "t")), SRC);
  const types = (s: string) => check(parse(s, "t")).map((d) => d.type);
  assert.deepEqual(types(SRC + 'page P {\n  button "G" -> auth.loginWith("google")\n}\n'), []);
  assert.deepEqual(types(SRC + 'page P {\n  button "G" -> auth.loginWith("google", "/shop?tab=2")\n}\n'), []);
  assert.deepEqual(types(SRC + 'page P {\n  button "G" -> auth.loginWith("google", 3)\n}\n'), ["TYPE_MISMATCH"]);
  assert.deepEqual(types(SRC + 'page P {\n  button "G" -> auth.loginWith("github")\n}\n'), ["TYPE_MISMATCH"]);
  assert.deepEqual(types(SRC.replace("with google", "with gogle")), ["UNKNOWN_TYPE"]);
});

test("oauth: redirect with state, callback creates the user and signs in, bad state refused", async () => {
  const provider = await listen(createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/token") return res.end(JSON.stringify({ access_token: "tok" }));
    if (req.url === "/user") return res.end(JSON.stringify(req.headers.authorization === "Bearer tok" ? { email: "ana@gmail.com", name: "Ana G", email_verified: true } : {}));
    res.writeHead(404).end();
  }));
  Object.assign(process.env, { ART_GOOGLE_ID: "id", ART_GOOGLE_SECRET: "secret", ART_GOOGLE_AUTHORIZE: `${provider}/authorize`, ART_GOOGLE_TOKEN: `${provider}/token`, ART_GOOGLE_USER: `${provider}/user` });
  const api = await createApi(compile([{ file: "a.art", src: SRC }]).server!, mkdtempSync(join(tmpdir(), "art-oauth-")));
  const base = await listen(createServer(async (req, res) => { if (!(await api(req, res))) res.writeHead(404).end(); }));

  const start = await fetch(`${base}/api/_auth/oauth/google`, { redirect: "manual" });
  assert.equal(start.status, 302);
  const to = new URL(start.headers.get("location")!);
  assert.equal(to.origin + to.pathname, `${provider}/authorize`);
  assert.equal(to.searchParams.get("redirect_uri"), `${base}/api/_auth/oauth/google/callback`);
  const state = to.searchParams.get("state")!;
  const stateCookie = start.headers.get("set-cookie")!.split(";")[0];

  const bad = await fetch(`${base}/api/_auth/oauth/google/callback?code=c&state=forged`, { redirect: "manual", headers: { cookie: stateCookie } });
  assert.deepEqual([bad.status, bad.headers.get("location"), bad.headers.getSetCookie()], [302, "/?auth=expired", []]);

  const back = await fetch(`${base}/api/_auth/oauth/google/callback?code=c&state=${state}`, { redirect: "manual", headers: { cookie: stateCookie } });
  assert.equal(back.status, 302);
  assert.equal(back.headers.get("location"), "/");
  const session = back.headers.getSetCookie().find((c) => c.startsWith("art_session="))!.split(";")[0];
  const me = await (await fetch(`${base}/api/_auth/me`, { headers: { cookie: session } })).json();
  assert.deepEqual([me.email, me.name], ["ana@gmail.com", "Ana G"]);

  assert.equal((await fetch(`${base}/api/_auth/oauth/github`, { redirect: "manual" })).status, 404, "not enabled");
});

test("oauth: the password it makes up skips the rules of `password`; in a private accounts api the account owns itself", async () => {
  const provider = await listen(createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/token") return res.end(JSON.stringify({ access_token: "tok" }));
    if (req.url === "/user") return res.end(JSON.stringify({ email: "bo@gmail.com", name: "Bo", email_verified: true }));
    res.writeHead(404).end();
  }));
  Object.assign(process.env, { ART_GOOGLE_ID: "id", ART_GOOGLE_SECRET: "secret", ART_GOOGLE_AUTHORIZE: `${provider}/authorize`, ART_GOOGLE_TOKEN: `${provider}/token`, ART_GOOGLE_USER: `${provider}/user` });
  const src = "model User {\n  id: ID\n  email: Email\n  password: String min=8 max=20\n  name: String\n  owner: ID\n}\n\napi users: User private\n\nauth users with google\n";
  const api = await createApi(compile([{ file: "a.art", src }]).server!, mkdtempSync(join(tmpdir(), "art-oauth-")));
  const base = await listen(createServer(async (req, res) => { if (!(await api(req, res))) res.writeHead(404).end(); }));
  const start = await fetch(`${base}/api/_auth/oauth/google`, { redirect: "manual" });
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const back = await fetch(`${base}/api/_auth/oauth/google/callback?code=c&state=${state}`, { redirect: "manual", headers: { cookie: start.headers.get("set-cookie")!.split(";")[0] } });
  assert.equal(back.status, 302, await back.clone().text());
  const cookie = back.headers.getSetCookie().find((c) => c.startsWith("art_session="))!.split(";")[0];
  const me = await (await fetch(`${base}/api/_auth/me`, { headers: { cookie } })).json();
  assert.equal(me.owner, me.id);
  assert.equal((await fetch(`${base}/api/users/${me.id}`, { headers: { cookie } })).status, 200);
});

// An app signing in with a provider whose profile is `user`, and one trip through it.
async function startApp(src: string, user: () => object) {
  const provider = await listen(createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/token") return res.end(JSON.stringify({ access_token: "tok" }));
    if (req.url === "/user") return res.end(JSON.stringify(user()));
    res.writeHead(404).end();
  }));
  Object.assign(process.env, { ART_GOOGLE_ID: "id", ART_GOOGLE_SECRET: "secret", ART_GOOGLE_AUTHORIZE: `${provider}/authorize`, ART_GOOGLE_TOKEN: `${provider}/token`, ART_GOOGLE_USER: `${provider}/user` });
  const dir = mkdtempSync(join(tmpdir(), "art-oauth-"));
  const api = await createApi(compile([{ file: "a.art", src }]).server!, dir);
  const base = await listen(createServer(async (req, res) => { if (!(await api(req, res))) res.writeHead(404).end(); }));
  const trip = async (to?: string, answer = "code=c") => {
    const start = await fetch(`${base}/api/_auth/oauth/google${to === undefined ? "" : `?to=${encodeURIComponent(to)}`}`, { redirect: "manual" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const back = await fetch(`${base}/api/_auth/oauth/google/callback?${answer}&state=${state}`, { redirect: "manual", headers: { cookie: start.headers.get("set-cookie")!.split(";")[0] } });
    return { status: back.status, to: back.headers.get("location"), session: back.headers.getSetCookie().find((c) => c.startsWith("art_session="))?.split(";")[0] };
  };
  const send = (path: string, body: unknown, cookie = "", method = "POST") => fetch(`${base}/api/${path}`, { method, headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
  const me = async (cookie: string) => (await fetch(`${base}/api/_auth/me`, { headers: { cookie } })).json();
  return { trip, send, me, dir };
}

test("oauth: back to the page it was asked from, never to another site; a no or a failure is told there", async () => {
  let user: object = { email: "ana@gmail.com", name: "Ana", email_verified: true };
  const { trip } = await startApp(SRC, () => user);
  assert.equal((await trip("/shop/7?tab=2#top")).to, "/shop/7?tab=2#top");
  assert.equal((await trip("/a b/ñ")).to, "/a%20b/%C3%B1");
  for (const bad of ["https://evil.com", "//evil.com", "/\\evil.com", "/..//evil.com", "javascript:alert(1)", "shop", "/" + "x".repeat(2000)]) assert.equal((await trip(bad)).to, "/", bad);

  const no = await trip("/shop?tab=2", "error=access_denied");
  assert.deepEqual([no.status, no.to, no.session], [302, "/shop?tab=2&auth=cancelled", undefined]);
  assert.equal((await trip("/", "error=server_error")).to, "/?auth=failed");
  user = { email: "ana@gmail.com", email_verified: false }; // not a proven address: nobody signs in
  const log = console.error;
  const said: string[] = [];
  console.error = (m) => said.push(String(m));
  try { assert.deepEqual(await trip("/shop"), { status: 302, to: "/shop?auth=failed", session: undefined }); } finally { console.error = log; }
  assert.deepEqual(said, ["sign-in with google: it shared no verified email"]);
});

test("oauth: the owner of the email takes over an account nobody had proven to be theirs", async () => {
  const { trip, send, me, dir } = await startApp(SRC, () => ({ email: "ana@gmail.com", name: "Ana", email_verified: true }));
  const cookieOf = (r: Response) => r.headers.get("set-cookie")!.split(";")[0];
  // Somebody else signs up with Ana's email and waits.
  const other = cookieOf(await send("_auth/signup", { email: "ana@gmail.com", password: "12345678", name: "Not Ana" }));
  const first = await trip("/shop");
  assert.equal(first.to, "/shop?auth=linked");
  assert.equal((await me(first.session!)).email, "ana@gmail.com");
  assert.equal(await me(other), null, "the other session ended");
  assert.equal((await send("_auth/login", { email: "ana@gmail.com", password: "12345678" })).status, 401, "and that password");
  // From then on, the account is Ana's: nothing of hers is replaced again.
  const ana = await me(first.session!);
  assert.equal((await send(`users/${ana.id}`, { password: "87654321" }, first.session, "PATCH")).status, 200);
  assert.equal((await trip("/shop")).to, "/shop");
  assert.equal((await me(first.session!)).email, "ana@gmail.com");
  assert.equal((await send("_auth/login", { email: "ana@gmail.com", password: "87654321" })).status, 200);

  // An email proven with a link mailed to it keeps its password too.
  await send("_auth/reset-request", { email: "ana@gmail.com" });
  const token = /token=(\w+)/.exec(readFileSync(join(dir, "outbox.jsonl"), "utf8"))![1];
  assert.equal((await send("_auth/reset", { token, password: "abcdefgh" })).status, 204);
  assert.equal((await trip()).to, "/");
  assert.equal((await send("_auth/login", { email: "ana@gmail.com", password: "abcdefgh" })).status, 200);

  // Another email isn't proven by the old one.
  const { session } = await trip();
  assert.equal((await send(`users/${ana.id}`, { email: "new@x.co" }, session, "PATCH")).status, 200);
  assert.equal((await send(`users/${ana.id}`, { email: "ana@gmail.com" }, session, "PATCH")).status, 200);
  assert.equal((await trip()).to, "/?auth=linked");
});
