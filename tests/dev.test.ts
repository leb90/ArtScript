// `art dev`: what it watches and rebuilds.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("art dev: a change to a .ts module the app or a server fn imports (or one it imports, also outside src/) rebuilds", async () => {
  const dir = mkdtempSync(join(tmpdir(), "art-dev-"));
  const put = (file: string, text: string) => { mkdirSync(join(dir, file, ".."), { recursive: true }); writeFileSync(join(dir, file), text); };
  put("src/app.art", `use "./lib/greet.ts" { greet }
use "../shared/srv.ts" { serverWord }

server fn word() {
  return serverWord()
}

page Home "/" {
  text greet()
}
`);
  put("src/lib/greet.ts", 'import { WORD } from "./word.ts";\nexport const greet = (): string => "hello " + WORD;\n');
  put("src/lib/word.ts", 'export const WORD: string = "one";\n');
  put("shared/srv.ts", 'import { SRV } from "./srv-word.ts";\nexport const serverWord = (): string => SRV;\n');
  put("shared/srv-word.ts", 'export const SRV: string = "alpha";\n');

  const dev = spawn(process.execPath, [join(process.cwd(), "src/cli.ts"), "dev", "src", "--port", String(4300 + Math.floor(Math.random() * 500))], { cwd: dir });
  let output = "";
  dev.stdout.on("data", (c) => (output += c));
  dev.stderr.on("data", (c) => (output += c));
  // Waits until the output (from `from` on) matches.
  const waitFor = async (re: RegExp, from = 0) => {
    for (const end = Date.now() + 15_000; !re.test(output.slice(from)); await new Promise((r) => setTimeout(r, 50))) {
      if (Date.now() > end || dev.exitCode !== null) throw new Error(`waited for ${re}; art dev printed:\n${output}`);
    }
  };
  try {
    await waitFor(/ArtScript dev → (http:\/\/localhost:\d+)/);
    const url = /ArtScript dev → (http:\/\/localhost:\d+)/.exec(output)![1];
    const app = async () => (await fetch(`${url}/app.js`)).text();
    const word = async () => (await fetch(`${url}/api/_fn/word`, { method: "POST", headers: { "content-type": "application/json", origin: url }, body: '{"args":[]}' })).json();
    assert.match(await app(), /"one"/);
    assert.equal(await word(), "alpha");

    // A module the app's module imports.
    let mark = output.length;
    put("src/lib/word.ts", 'export const WORD: string = "two";\n');
    await waitFor(/rebuilt \(src[\\/]lib[\\/]word\.ts\)/, mark);
    assert.match(await app(), /"two"/);

    // A server fn's module outside src/: imported again, not Node's first copy.
    mark = output.length;
    put("shared/srv-word.ts", 'export const SRV: string = "beta";\n');
    await waitFor(/rebuilt \(shared[\\/]srv-word\.ts\)/, mark);
    assert.equal(await word(), "beta");

    // A module that fails while it loads is shown like a compile error, not a crash; fixing it rebuilds.
    mark = output.length;
    put("shared/srv-word.ts", 'export const SRV: string = "x";\nthrow new Error("srv-word is broken");\n');
    await waitFor(/Error: srv-word is broken\n\s+at .*shared[\\/]srv-word\.ts:2/, mark);
    mark = output.length;
    put("shared/srv-word.ts", 'export const SRV: string = "gamma";\n');
    await waitFor(/rebuilt \(shared[\\/]srv-word\.ts\)/, mark);
    assert.equal(await word(), "gamma");
    assert.equal(dev.exitCode, null);
  } finally {
    dev.kill();
  }
});

test("art dev: PORT and ART_DATA_DIR, as the built server takes them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "art-dev-env-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "app.art"), 'model Note {\n  id: ID\n  text: String\n}\n\napi notes: Note\n\npage Home "/" {\n  data notes = api.notes.list()\n\n  text notes.length\n}\n');
  const port = 4900 + Math.floor(Math.random() * 400);
  const dev = spawn(process.execPath, [join(process.cwd(), "src/cli.ts"), "dev", "src"], { cwd: dir, env: { ...process.env, PORT: String(port), ART_DATA_DIR: join(dir, "elsewhere") } });
  let output = "";
  dev.stdout.on("data", (c) => (output += c));
  dev.stderr.on("data", (c) => (output += c));
  try {
    for (const end = Date.now() + 15_000; !/ArtScript dev → /.test(output); await new Promise((r) => setTimeout(r, 50))) if (Date.now() > end || dev.exitCode !== null) throw new Error(output);
    assert.match(output, new RegExp(`http://localhost:${port}\\b`));
    assert.equal((await fetch(`http://localhost:${port}/api/notes`)).status, 200);
    assert.ok(existsSync(join(dir, "elsewhere", "art.db")));
    assert.ok(!existsSync(join(dir, ".art", "data")));
  } finally {
    dev.kill();
  }
});

test("art dev: a server fn's .ts modules import each other without the extension, as the build allows (./x, ./x.js, a folder)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "art-dev-"));
  const put = (file: string, text: string) => { mkdirSync(join(dir, file, ".."), { recursive: true }); writeFileSync(join(dir, file), text); };
  put("src/app.art", `use "./lib/rules.ts" { score }

server fn total() {
  return score(2)
}

page Home "/" {
  text "ok"
}
`);
  put("src/lib/rules.ts", 'import { BASE } from "./base";\nimport { bonus } from "./bonus.js";\nimport { extra } from "./extra";\nexport const score = (n: number): number => n * BASE + bonus() + extra;\n');
  put("src/lib/base.ts", "export const BASE: number = 10;\n");
  put("src/lib/bonus.ts", "export const bonus = (): number => 5;\n");
  put("src/lib/extra/index.ts", "export const extra: number = 1;\n");

  const dev = spawn(process.execPath, [join(process.cwd(), "src/cli.ts"), "dev", "src", "--port", String(4300 + Math.floor(Math.random() * 500))], { cwd: dir });
  let output = "";
  dev.stdout.on("data", (c) => (output += c));
  dev.stderr.on("data", (c) => (output += c));
  try {
    for (const end = Date.now() + 15_000; !/ArtScript dev → (http:\/\/localhost:\d+)/.test(output); await new Promise((r) => setTimeout(r, 50))) {
      if (Date.now() > end || dev.exitCode !== null) throw new Error(`art dev printed:\n${output}`);
    }
    const url = /ArtScript dev → (http:\/\/localhost:\d+)/.exec(output)![1];
    const res = await fetch(`${url}/api/_fn/total`, { method: "POST", headers: { "content-type": "application/json", origin: url }, body: '{"args":[]}' });
    assert.equal(await res.json(), 26, output);
    assert.doesNotMatch(output, /ERR_MODULE_NOT_FOUND/);
  } finally {
    dev.kill();
  }
});
