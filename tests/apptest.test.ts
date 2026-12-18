// `test "..." { }` blocks and `art test`.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import v8 from "node:v8";
import vm from "node:vm";
import { check } from "../src/checker.ts";
import { parse } from "../src/parser.ts";
import { printProgram } from "../src/printer.ts";
import { runTests } from "../src/testing.ts";

const types = (src: string) => check(parse(src, "t")).map((d) => d.type);

test("test blocks: canonical format and checked steps", () => {
  const src = 'page P {\n  text "hi"\n}\n\ntest "greets" {\n  open "/"\n  see "hi"\n  click "Add" 1\n  select 0 "Two"\n}\n';
  assert.equal(printProgram(parse(src, "t")), src);
  assert.deepEqual(types(src), []);
  const [d] = check(parse('page P {\n  text "hi"\n}\ntest "x" {\n  sees "hi"\n}\n', "t"));
  assert.deepEqual([d.type, d.fixes], ["UNDEFINED_NAME", ["see"]]);
  assert.deepEqual(types('page P {\n  text "hi"\n}\ntest "x" {\n  fill "Name"\n}\n'), ["TYPE_MISMATCH"]);
});

test("art test: runs the examples' tests (one with a server and accounts)", async () => {
  for (const ex of ["todo", "crm"]) {
    const r = await runTests([{ file: "app.art", src: readFileSync(`examples/${ex}/app.art`, "utf8") }]);
    assert.ok(!("diagnostics" in r), JSON.stringify(r));
    assert.deepEqual((r as any[]).map((t) => [t.name, t.ok, t.error ?? ""]).filter((t) => !t[1]), []);
  }
  const bad = await runTests([{ file: "app.art", src: 'page P {\n  text "hi"\n}\n\ntest "wrong" {\n  see "bye"\n}\n' }]);
  assert.match((bad as any[])[0].error, /line 6: see: expected "bye"; the screen shows: "hi"/);
});

test("art test: click finds a button by its text or by its aria-label, even when it has text", async () => {
  const src = `page P "/" {
  state n = 0

  button \`Liked \${n} times\` aria-label="Like" -> n++
  text \`n=\${n}\`
}

test "by aria-label" {
  open "/"
  click "Like"
  click "Like"
  see "n=2"
  click "Liked 2 times"
  see "n=3"
}
`;
  const r = await runTests([{ file: "app.art", src }]);
  assert.deepEqual(r, [{ name: 'test "by aria-label"', ok: true }]);
  const bad = await runTests([{ file: "app.art", src: src.replace(/test "by aria-label"[\s\S]*$/, 'test "missing" {\n  open "/"\n  click "Dislike"\n}\n') }]);
  assert.match((bad as any[])[0].error, /no button "Dislike"; buttons: "Liked 0 times" \(aria-label "Like"\)/);
});

test("art test: click finds role=button elements and what the app made clickable (`->` on item and tr, on:click), by text or aria-label", async () => {
  const src = `page P "/" {
  state n = 0
  state rows = [{ name: "Quántica Datos" }, { name: "Otra" }]

  list {
    item "Hola" -> n = n + 1
  }
  table {
    for l in rows key l.name {
      tr class="row" tabindex=0 aria-label=\`Ver \${l.name}\` on:click=(n = n + 10) {
        td l.ticker
        td {
          text l.name tag=span role="button" tabindex=0 aria-label=\`Comprar \${l.name}\` on:click=(n = n + 100)
        }
      }
    }
  }
  text \`n=\${n}\`
}

test "clickables" {
  open "/"
  click "Hola"
  see "n=1"
  click "Ver Quántica Datos"
  see "n=11"
  click "Otra"
  see "n=121"
  click "Comprar Quántica Datos"
  see "n=231"
}
`;
  assert.deepEqual(await runTests([{ file: "app.art", src }]), [{ name: 'test "clickables"', ok: true }]);
  // A label nothing has: the error lists the buttons, then the other clickable elements.
  const [bad] = (await runTests([{ file: "app.art", src: src.replace(/test "clickables"[\s\S]*$/, 'test "missing" {\n  open "/"\n  click "Vender"\n}\n') }])) as any[];
  assert.match(bad.error, /no button "Vender"; buttons: "Quántica Datos" \(aria-label "Comprar Quántica Datos"\), "Otra" \(aria-label "Comprar Otra"\); other clickable elements: li "Hola", tr "Quántica Datos" \(aria-label "Ver Quántica Datos"\), tr "Otra" \(aria-label "Ver Otra"\)/);
});

test("art test --grep: runs only the tests whose name has the text, and says how many it skipped", async () => {
  const src = `page P "/" {
  text "hi"
}

test "torneos: anota" {
  see "hi"
}

test "Torneos: paga" {
  see "hi"
}

test "clientes" {
  see "bye"
}
`;
  const r = (await runTests([{ file: "app.art", src }], { grep: "torneos" })) as any[];
  assert.deepEqual(r, [{ name: 'test "torneos: anota"', ok: true }, { name: 'test "Torneos: paga"', ok: true }, { name: 'test "clientes"', ok: true, skipped: true }]);
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "art-grep-"));
  writeFileSync(join(dir, "app.art"), src);
  const run = spawnSync(process.execPath, ["src/cli.ts", "test", dir, "--grep", "torneos"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /✓ "torneos: anota"\n✓ "Torneos: paga"\n\n2 passed, 0 failed, 1 skipped/);
  assert.doesNotMatch(run.stdout, /clientes/);
  // A text no test has is a mistake, not a pass.
  const none = spawnSync(process.execPath, ["src/cli.ts", "test", dir, "--grep", "ventas"], { encoding: "utf8" });
  assert.equal(none.status, 1);
  assert.match(none.stdout + none.stderr, /no test's name has "ventas" \(3 tests\)/);
  // A name where the path goes says how to filter.
  const typo = spawnSync(process.execPath, [join(process.cwd(), "src/cli.ts"), "test", "torneos"], { encoding: "utf8", cwd: dir });
  assert.equal(typo.status, 1);
  assert.match(typo.stderr, /not found: torneos\. To run the tests whose name has "torneos": art test --grep "torneos"/);
});

test("art test --api: the tests talk to the app's own server (its messages), resetting it before each one", async () => {
  const { createServer } = await import("node:http");
  let resets = 0;
  let items: { id: string; name: string }[] = [];
  const own = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const send = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
      // A usual CSRF check: a write must come from the site the request was sent to.
      const from = req.headers.origin ?? req.headers.referer;
      if (req.method === "POST" && from && new URL(from).host !== req.headers.host) return send(403, { message: "Origen no permitido" });
      if (req.url === "/api/_test/reset" && req.method === "POST") { resets++; items = []; return send(200, { ok: true }); }
      if (req.url?.startsWith("/api/items") && req.method === "GET") return send(200, items);
      if (req.url === "/api/items" && req.method === "POST") {
        const { name } = JSON.parse(body || "{}");
        if (!name) return send(400, { error: "VALIDATION", message: "El nombre es obligatorio" });
        const item = { id: String(items.length + 1), name };
        items.push(item);
        return send(201, item);
      }
      send(404, { message: "no" });
    });
  });
  await new Promise<void>((ok) => own.listen(0, ok));
  const api = `http://localhost:${(own.address() as any).port}`;
  const src = `model Item {
  id: ID
  name: String min=1
}

api items: Item

page P "/" {
  data items = api.items.list()
  state name = ""
  state problem = ""
  fn add() {
    try {
      await api.items.create({ name })
      problem = ""
    } catch (e) {
      problem = e.message
    }
  }

  input name placeholder="Nombre"
  button "Agregar" -> add()
  text problem
  for i in items {
    text i.name
  }
}

test "the server's own message" {
  open "/"
  click "Agregar"
  see "El nombre es obligatorio"
  fill "Nombre" "Mate"
  click "Agregar"
  see "Mate"
}

test "starts from an empty server" {
  open "/"
  notSee "Mate"
}
`;
  try {
    const r = await runTests([{ file: "app.art", src }], { api, reset: "/api/_test/reset" });
    assert.deepEqual((r as any[]).map((t) => [t.name, t.ok, t.error ?? ""]), [['test "the server\'s own message"', true, ""], ['test "starts from an empty server"', true, ""]]);
    assert.equal(resets, 2, "reset before each test");
    // Without --api, ArtScript's own server answers (its own validation message).
    const plain = await runTests([{ file: "app.art", src }]);
    assert.equal((plain as any[])[0].ok, false);
  } finally {
    own.close();
  }
});

test("art test: a request still running when a test ends doesn't crash the run; an error during a test fails it", async () => {
  const { spawn } = await import("node:child_process");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createServer } = await import("node:http");
  // Slower than what art test waits for when a test ends.
  const own = createServer((req, res) => {
    const send = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.url === "/api/items" && req.method === "POST") return setTimeout(() => send(201, { id: "1", name: "x" }), 1500);
    if (req.url === "/api/items" && req.method === "GET") return send(500, { message: "broken" });
    send(404, { message: "no" });
  });
  await new Promise<void>((ok) => own.listen(0, ok));
  const dir = mkdtempSync(join(tmpdir(), "art-late-"));
  writeFileSync(join(dir, "app.art"), `model Item {
  id: ID
  name: String
}

api items: Item

page P "/" {
  fn add() {
    await api.items.create({ name: "x" })
    navigate("/done")
  }
  fn load() {
    await api.items.list()
  }

  button "Add" -> add()
  button "Load" -> load()
}

page Done "/done" {
  text "done"
}

test "leaves a request running" {
  open "/"
  click "Add"
}

test "an error in the page" {
  open "/"
  click "Load"
  see "Add"
}

test "opens a page while a request runs" {
  open "/"
  click "Add"
  open "/"
  see "Add"
}

test "the next one runs" {
  open "/"
  see "Add"
}
`);
  try {
    const run = spawn(process.execPath, ["src/cli.ts", "test", dir, "--api", `http://localhost:${(own.address() as any).port}`]);
    let output = "";
    run.stdout.on("data", (c) => (output += c));
    run.stderr.on("data", (c) => (output += c));
    const code = await new Promise((done) => run.on("exit", done));
    assert.match(output, /✓ "leaves a request running"/, output);
    assert.match(output, /✗ "an error in the page"[\s\S]*the page threw: broken/, output);
    assert.match(output, /✓ "opens a page while a request runs"/, output);
    assert.match(output, /✓ "the next one runs"/, output);
    assert.match(output, /3 passed, 1 failed/);
    assert.doesNotMatch(output, /aborted/i, "the requests art test stops aren't reported");
    assert.equal(code, 1);
  } finally {
    own.close();
  }
});

test("art test: leaving a page that never stops asking (it starts again when it's stopped) ends", async () => {
  const { spawn } = await import("node:child_process");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createServer } = await import("node:http");
  const own = createServer((req, res) => void setTimeout(() => res.writeHead(200, { "content-type": "application/json" }).end("[]"), 20));
  await new Promise<void>((ok) => own.listen(0, ok));
  const dir = mkdtempSync(join(tmpdir(), "art-poll-"));
  writeFileSync(join(dir, "app.art"), `model Item {
  id: ID
}

api items: Item

page P "/" {
  mount {
    let ask = () => {
      fetch("/api/items").catch(() => null).then(() => setTimeout(ask, 5))
    }
    ask()
  }

  text "here"
}

test "one" {
  open "/"
  see "here"
  open "/"
  see "here"
}

test "two" {
  open "/"
  see "here"
}
`);
  const run = spawn(process.execPath, ["src/cli.ts", "test", dir, "--api", `http://localhost:${(own.address() as any).port}`]);
  let output = "";
  run.stdout.on("data", (c) => (output += c));
  run.stderr.on("data", (c) => (output += c));
  const stuck = setTimeout(() => run.kill(), 30_000);
  const code = await new Promise((done) => run.on("exit", done));
  clearTimeout(stuck);
  own.close();
  assert.match(output, /2 passed/, output);
  assert.equal(code, 0);
});

test("art test: the page finds the app's public/ files, and its hooks answer", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdirSync, mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, resolve } = await import("node:path");
  const PAGE = `page P "/" {
  state word = "..."
  state missing = 0

  mount {
    let r = await fetch("/words/en.json")
    word = (await r.json()).hello
    missing = (await fetch("/words/../../src/app.art")).status
  }

  text word
  text missing
}

test "reads a public file" {
  open "/"
  see "Hi there"
  see "404"
}
`;
  const HOOK = `model Item {
  id: ID
  name: String
}

api items: Item

server hook add(req) {
  db.items.create({ name: req.text })
}

page Q "/q" {
  data items = api.items.list()

  fn call() {
    await fetch("/api/_hook/add", { method: "POST", body: "from outside" })
    items.reload()
  }

  button "Call" -> call()
  for i in items {
    text i.name
  }
}

test "a hook" {
  open "/q"
  click "Call"
  see "from outside"
}
`;
  for (const [src, n] of [[PAGE, 1], [PAGE + "\n" + HOOK, 2]] as const) {
    const dir = mkdtempSync(join(tmpdir(), "art-public-"));
    mkdirSync(join(dir, "src"));
    mkdirSync(join(dir, "public", "words"), { recursive: true });
    writeFileSync(join(dir, "src", "app.art"), src);
    writeFileSync(join(dir, "public", "words", "en.json"), '{"hello":"Hi there"}');
    const run = spawnSync(process.execPath, [resolve("src/cli.ts"), "test", "src"], { cwd: dir, encoding: "utf8", timeout: 30_000 });
    assert.match(run.stdout, new RegExp(`${n} passed, 0 failed`), run.stdout + run.stderr);
  }
});

test("art test: requests to other sites need a respond step; labels match with Intl's no-break space", async () => {
  const app = `page Home "/" {
  state sent = ""
  fn send() {
    let res = await fetch("https://forms.example/submit", { method: "POST" })
    let body = await res.json()
    sent = body.ok ? "Sent" : "Failed"
  }
  button \`Pay · \${new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(10)}\` -> send()
  text sent
}
`;
  const stubbed = `test "stubbed" {\n  respond "https://forms.example/*" 200 { "ok": true }\n  click "Pay · 10,00 €"\n  see "Sent"\n}\n`;
  const unstubbed = `test "unstubbed" {\n  click "Pay · 10,00 €"\n  see "Sent"\n}\n`;
  const [ok] = (await runTests([{ file: "app.art", src: app + "\n" + stubbed }])) as any[];
  assert.deepEqual(ok, { name: 'test "stubbed"', ok: true });
  // The refused request is the page's error: through the CLI, as a user runs it.
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "art-respond-"));
  writeFileSync(join(dir, "app.art"), app + "\n" + unstubbed);
  const run = spawnSync(process.execPath, ["src/cli.ts", "test", dir], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stdout + run.stderr, /✗ "unstubbed"[\s\S]*doesn't reach other sites: add `respond "https:\/\/forms.example\/\*" 200 \{ \}`/);
});

test("art test: a server fn's .ts modules import each other without the extension, as the build allows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "art-apptest-"));
  const put = (file: string, text: string) => { mkdirSync(join(dir, file, ".."), { recursive: true }); writeFileSync(join(dir, file), text); };
  put("lib/rules.ts", 'import { BASE } from "./base";\nimport { extra } from "./extra";\nexport const score = (n: number): number => n * BASE + extra;\n');
  put("lib/base.ts", "export const BASE: number = 10;\n");
  put("lib/extra/index.ts", "export const extra: number = 6;\n");
  const src = `use "./lib/rules.ts" { score }

server fn total() {
  return score(2)
}

page P "/" {
  data n = server.total()
  text \`total \${n}\`
}

test "the server fn's modules load" {
  open "/"
  see "total 26"
}
`;
  const r = await runTests([{ file: join(dir, "app.art"), src }]);
  assert.ok(!("diagnostics" in r), JSON.stringify(r));
  assert.deepEqual((r as any[]).map((t) => [t.ok, t.error ?? ""]), [[true, ""]]);
});

test("art test: a test's app is freed once the test is over (a run doesn't keep one copy per test)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "art-apptest-"));
  // Each mount runs this module again: it makes a big table and lets the test see whether it's still alive.
  writeFileSync(join(dir, "big.ts"), "const big = { rows: Array.from({ length: 200000 }, (_, i) => ({ i })) };\nconst g = globalThis as any;\n(g.__artTestRefs ??= []).push(new WeakRef(big));\nexport const size = (): number => big.rows.length;\n");
  const one = (n: number) => `test "mount ${n}" {\n  open "/"\n  see "rows 200000"\n}\n`;
  const src = `use "./big.ts" { size }\n\npage P "/" {\n  text \`rows \${size()}\`\n}\n\n${[1, 2, 3, 4].map(one).join("\n")}`;
  const r = await runTests([{ file: join(dir, "app.art"), src }]);
  assert.deepEqual((r as any[]).map((t) => [t.ok, t.error ?? ""]), [[true, ""], [true, ""], [true, ""], [true, ""]]);
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc") as () => void;
  await new Promise((ok) => setTimeout(ok, 10));
  gc();
  await new Promise((ok) => setTimeout(ok, 10));
  gc();
  const refs = (globalThis as any).__artTestRefs as WeakRef<object>[];
  delete (globalThis as any).__artTestRefs;
  // The page is mounted before each test and again by its `open "/"`: two per test.
  assert.equal(refs.length, 8);
  assert.deepEqual(refs.filter((x) => x.deref() !== undefined).length, 0);
});
