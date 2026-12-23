// The same project gives the same result on Windows as on Linux and macOS: paths, line endings, what
// the shell does to the arguments, and which names open a file of the server. All of it runs on
// every system; what only exists on Windows says so.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { get, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { compile } from "../src/compile.ts";
import { LanguageServer } from "../src/lsp.ts";
import { parse } from "../src/parser.ts";
import { sitePath } from "../src/portable.ts";
import { printProgram } from "../src/printer.ts";
// @ts-ignore: runtime is plain JS
import { serve } from "../runtime/server.js";

const WINDOWS = process.platform === "win32";
const CLI = join(process.cwd(), "src", "cli.ts");
const art = (cwd: string, args: string[], env: Record<string, string> = {}, input = "") => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env: { ...process.env, ...env }, input });
const crlf = (s: string) => s.replace(/\r?\n/g, "\r\n");

// A project in a folder with spaces and accents (Windows takes the user's name for the folder).
function project(files: Record<string, string>): string {
  const dir = join(mkdtempSync(join(tmpdir(), "art-win-")), "mi app ñandú");
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

test("the server never serves its own code or its data, whatever name they're asked by", async () => {
  const dir = mkdtempSync(join(tmpdir(), "art-private-"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><div id=app></div>");
  writeFileSync(join(dir, "server.js"), "PRIVATE");
  writeFileSync(join(dir, "server-runtime.js"), "PRIVATE");
  writeFileSync(join(dir, "logo.svg"), "<svg/>");
  mkdirSync(join(dir, "Images"));
  writeFileSync(join(dir, "Images", "a.txt"), "public");
  const schema = compile([{ file: "a.art", src: "model N {\n  id: ID\n}\n\napi ns: N\n" }]).server!;
  const server: Server = serve(schema, {}, pathToFileURL(dir + "/"), 0);
  await new Promise((ok) => server.once("listening", ok));
  try {
    const { port } = server.address() as AddressInfo;
    // Not fetch: it would tidy the path before sending it.
    const body = (path: string) => new Promise<string>((ok, fail) => get({ port, path, agent: false }, (r) => { let s = ""; r.on("data", (c) => (s += c)); r.on("end", () => ok(s)); }).on("error", fail));
    await body("/api/ns"); // the database exists
    writeFileSync(join(dir, "data", "secret.txt"), "PRIVATE");
    for (const path of [
      "/server.js", "/SERVER.JS", "/Server.js", "/server.js.", "/server.js%20", "/server.js::$DATA", "/server.js:x", "/SERVER~1.JS", "/%5Cserver.js", "/x/..%5Cserver.js",
      "/data/secret.txt", "/DATA/secret.txt", "/Data/SECRET.TXT", "/data./secret.txt", "/data%20/secret.txt", "/data::$INDEX_ALLOCATION/secret.txt", "/data%5Csecret.txt", "/DATA/art.db", "/%00",
    ]) assert.doesNotMatch(await body(path), /PRIVATE|SQLite/, path);
    assert.equal(await body("/logo.svg"), "<svg/>");
    assert.equal(await body("/Images/a.txt"), "public");
  } finally { server.closeAllConnections(); server.close(); }
});

test("CRLF line endings: the same program", () => {
  const src = "const T = `one\n  two ${1 + 1}\nthree`\n\npage A \"/\" {\n  // a note\n  text `x\ny`\n  text T\n  style {\n    .a { color: red }\n  }\n}\n";
  const a = compile([{ file: "a.art", src }]), b = compile([{ file: "a.art", src: crlf(src) }]);
  assert.ok(a.js);
  assert.equal(b.js, a.js);
  assert.doesNotMatch(b.js!, /\\r/);
  const files = globSync(["examples/**/*.art", "templates/**/*.art", "website/*.art"], { exclude: (f) => String(f).includes("node_modules") });
  assert.ok(files.length > 30);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.equal(printProgram(parse(crlf(text), file)), printProgram(parse(text, file)), file);
  }
  // An error is at the same place.
  const at = (s: string) => compile([{ file: "a.art", src: s }]).diagnostics.map((d) => [d.code, d.loc.line, d.loc.col]);
  const bad = 'page A "/" {\n  colum gap=2 {\n    text nope\n  }\n}\n';
  assert.deepEqual(at(crlf(bad)), at(bad));
});

test("art fmt --write and art patch keep the file's line endings", () => {
  const src = 'page A "/" {\n text "a"\n\n   button "b" primary\n}\n';
  const dir = project({ "src/unix.art": src, "src/windows.art": crlf(src.replace("A", "B").replace('"/"', '"/b"')) });
  const read = (f: string) => readFileSync(join(dir, "src", f), "utf8");
  assert.equal(art(dir, ["fmt", "--write"]).status, 0);
  assert.equal(read("unix.art"), 'page A "/" {\n  text "a"\n\n  button "b" primary\n}\n');
  assert.equal(read("windows.art"), crlf('page B "/b" {\n  text "a"\n\n  button "b" primary\n}\n'));
  assert.equal(art(dir, ["fmt", "--write"]).stdout, "", "already formatted");
  const r = art(dir, ["patch"], {}, "set A/button small\r\nset B/button small\r\n");
  assert.equal(r.stdout, "ok: updated src/unix.art, src/windows.art\n", r.stderr);
  assert.doesNotMatch(read("unix.art"), /\r/);
  assert.match(read("windows.art"), /button "b" primary small\r\n\}\r\n$/);
  assert.doesNotMatch(read("windows.art"), /[^\r]\n/);
});

test("the instructions of a project checked out with CRLF aren't outdated, and an upgrade keeps CRLF", () => {
  const parent = mkdtempSync(join(tmpdir(), "art-win-"));
  assert.equal(art(parent, ["init", "app"]).status, 0);
  const dir = join(parent, "app"), copies = ["ARTSCRIPT.md", "ARTSCRIPT-CORE.md", "ARTSCRIPT-EDIT.md", "AGENTS.md"];
  JSON.parse(readFileSync(join(dir, "package.json"), "utf8")); // the path of a local ArtScript has no `\`
  for (const f of copies) writeFileSync(join(dir, f), crlf(readFileSync(join(dir, f), "utf8")));
  assert.doesNotMatch(art(dir, ["check"]).stdout, /INSTRUCTIONS_OUTDATED/);
  const agents = readFileSync(join(dir, "AGENTS.md"), "utf8");
  writeFileSync(join(dir, "AGENTS.md"), agents.replace("Imperative code goes in", "Heavy code goes in") + "\r\nOurs.\r\n");
  assert.match(art(dir, ["upgrade"]).stdout, /updated AGENTS\.md/);
  assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), agents + "\r\nOurs.\r\n");
});

test("--base and --reset: the path as it was typed, before Git Bash or MSYS2 made it a Windows path", () => {
  const msys = { SHELL: "C:\\msys64\\usr\\bin\\zsh.exe", MSYSTEM_PREFIX: "C:/msys64/ucrt64" };
  const git = { SHELL: "C:\\Program Files\\Git\\usr\\bin\\bash.exe", EXEPATH: "C:\\Program Files\\Git\\bin" };
  assert.equal(sitePath("C:/msys64/shop", true, msys), "/shop");
  assert.equal(sitePath("C:/msys64/", true, msys), "/");
  assert.equal(sitePath("C:/Program Files/Git/shop/a", true, git), "/shop/a");
  assert.equal(sitePath("C:/Program Files/Git/shop", true, { EXEPATH: git.EXEPATH }), "/shop");
  assert.equal(sitePath("c:/MSYS64/shop", true, { MSYSTEM_PREFIX: msys.MSYSTEM_PREFIX }), "/shop");
  assert.equal(sitePath("C:/msys64/shop", true, {}), null, "nobody knows where the shell is");
  for (const typed of ["/shop", "shop", "/", ""]) assert.equal(sitePath(typed, true, msys), typed);
  assert.equal(sitePath("C:/msys64/shop", false, msys), "C:/msys64/shop", "only on Windows");
});

test("art build: names with /, the .css files in the same order, a use module and a server fn's", { timeout: 60_000 }, () => {
  const dir = project({
    "src/app.art": 'use "./lib/greet.ts" { greet }\n\nserver fn word() {\n  return greet()\n}\n\npage Home "/" {\n  text greet()\n}\n\npage About "/about" {\n  text "about"\n}\n',
    "src/lib/greet.ts": 'import { WORD } from "./word";\nexport const greet = (): string => WORD;\n',
    "src/lib/word.ts": 'export const WORD: string = "hello";\n',
    "src/a/b.css": ".order { --at: folder }\n",
    "src/a-b.css": ".order { --at: dash }\n",
    "src/aB.css": ".order { --at: capital }\n",
    "src/a.css": ".order { --at: dot }\n",
  });
  const r = art(dir, ["build", "--prerender", ...(WINDOWS ? ["--base", "C:/msys64/shop"] : ["--base", "/shop"])], WINDOWS ? { SHELL: "C:\\msys64\\usr\\bin\\zsh.exe" } : {});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ {2}about\/index\.html /m);
  assert.match(r.stdout, /node dist\/server\.js/);
  assert.match(readFileSync(join(dir, "dist", "index.html"), "utf8"), /src="\/shop\/app\.js"/);
  const css = readFileSync(join(dir, "dist", "app.css"), "utf8");
  assert.deepEqual([...css.matchAll(/--at: ?(\w+)/g)].map((m) => m[1]), ["dash", "dot", "folder", "capital"]);
});

test("art dev in a folder with spaces: public/ files, a server fn's module and where an error is", { timeout: 60_000 }, async () => {
  const dir = project({
    "src/app.art": 'use "./srv.ts" { word }\n\nserver fn say() {\n  return word()\n}\n\npage Home "/" {\n  text "home"\n}\n',
    "src/srv.ts": 'export const word = (): string => "alpha";\n',
    "public/images/logo.svg": "<svg/>",
    "secret.txt": "PRIVATE",
  });
  const dev = spawn(process.execPath, [CLI, "dev", "--port", String(4900 + Math.floor(Math.random() * 500))], { cwd: dir });
  let output = "";
  dev.stdout.on("data", (c) => (output += c));
  dev.stderr.on("data", (c) => (output += c));
  const waitFor = async (re: RegExp, from = 0) => {
    for (const end = Date.now() + 20_000; !re.test(output.slice(from)); await new Promise((r) => setTimeout(r, 50))) {
      if (Date.now() > end || dev.exitCode !== null) throw new Error(`waited for ${re}; art dev printed:\n${output}`);
    }
  };
  try {
    await waitFor(/ArtScript dev → (http:\/\/localhost:\d+)/);
    assert.match(output, /data: \.art\/data/);
    const url = /ArtScript dev → (http:\/\/localhost:\d+)/.exec(output)![1];
    const say = async () => (await fetch(`${url}/api/_fn/say`, { method: "POST", headers: { "content-type": "application/json", origin: url }, body: '{"args":[]}' })).json();
    assert.equal(await (await fetch(`${url}/images/logo.svg`)).text(), "<svg/>");
    assert.doesNotMatch(await (await fetch(`${url}/..%5Csecret.txt`)).text(), /PRIVATE/);
    assert.equal(await say(), "alpha");
    let mark = output.length;
    writeFileSync(join(dir, "src", "srv.ts"), 'export const word = (): string => "beta";\n');
    await waitFor(/rebuilt \(src\/srv\.ts\)/, mark);
    assert.equal(await say(), "beta");
    // The error names the file as it is on the disk, so the editor's terminal opens it.
    mark = output.length;
    writeFileSync(join(dir, "src", "srv.ts"), 'throw new Error("boom");\nexport const word = (): string => "beta";\n');
    await waitFor(/at .*srv\.ts:1:7/, mark);
    assert.doesNotMatch(output.slice(mark), /file:\/\/|\/[A-Za-z]:\//);
  } finally { dev.kill(); }
});

test("lsp: an open buffer is found whatever way the editor writes its address, and edits use that way", () => {
  const dir = project({ "package.json": "{}", "src/app.art": 'page Home "/" {\n  Card()\n}\n', "src/card.art": 'component Card {\n  text "a"\n}\n' });
  // VS Code escapes more than Node does: `:` as %3A, with the drive in lower case.
  const uri = (f: string) => pathToFileURL(join(dir, "src", f)).href.replace(/^file:\/\/\/([A-Za-z]):/, (_m, d) => `file:///${d.toLowerCase()}%3A`).replace("app.art", "%61pp.art").replace("card.art", "c%61rd.art");
  const sent: any[] = [];
  const ls = new LanguageServer((m) => sent.push(m));
  const open = (f: string, text: string) => ls.handle({ method: "textDocument/didOpen", params: { textDocument: { uri: uri(f), text } } });
  open("card.art", crlf('component Tile {\n text "a"\n}\n')); // renamed, not saved
  open("app.art", crlf('page Home "/" {\n  Tile()\n}\n'));
  assert.deepEqual(sent.at(-1).params.diagnostics, [], "the other buffer's unsaved text counts");
  const [edit] = (ls.handle({ id: 1, method: "textDocument/formatting", params: { textDocument: { uri: uri("card.art") } } }) as any).result;
  assert.equal(edit.newText, crlf('component Tile {\n  text "a"\n}\n'));
  const r = (ls.handle({ id: 2, method: "textDocument/rename", params: { textDocument: { uri: uri("app.art") }, position: { line: 1, character: 3 }, newName: "Box" } }) as any).result;
  assert.deepEqual(Object.keys(r.changes).sort(), [uri("app.art"), uri("card.art")].sort());
  const def = (ls.handle({ id: 3, method: "textDocument/definition", params: { textDocument: { uri: uri("app.art") }, position: { line: 1, character: 3 } } }) as any).result;
  assert.equal(def.uri, uri("card.art"));
  // An error at the end of a line doesn't count the \r.
  ls.handle({ method: "textDocument/didChange", params: { textDocument: { uri: uri("app.art") }, contentChanges: [{ text: crlf('page Home "/" {\n  text nope\n}\n') }] } });
  assert.equal(sent.at(-1).params.diagnostics[0].range.end.character, 11);
});
