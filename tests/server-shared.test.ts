// `use` and top-level code across the client and the server: the browser bundle imports only what
// client code uses (a Node-only module used by a server fn stays out), and a top-level `fn`/`const`
// that doesn't touch the page runs in server fns too.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { check } from "../src/checker.ts";
import { compile } from "../src/compile.ts";
import { parse } from "../src/parser.ts";
import { runTests } from "../src/testing.ts";

test("a module only server fns use stays out of the browser bundle", () => {
  const dir = mkdtempSync(join(tmpdir(), "art-srvuse-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "app.art"), `use "node:crypto" { createHash }
server fn digest(text) {
  return createHash("sha256").update(text).digest("hex").slice(0, 8)
}

page Home "/" {
  data d = server.digest("hi")

  text d ?? ""
}
`);
  execFileSync(process.execPath, ["src/cli.ts", "build", join(dir, "src")], { stdio: "pipe" });
  const app = readFileSync(join(dir, "dist", "app.js"), "utf8");
  assert.doesNotMatch(app, /createHash/);
  assert.match(readFileSync(join(dir, "dist", "server.js"), "utf8"), /createHash/);
});

const SHARED = `model Item {
  id: ID
  name: String
}

api items: Item

const TAX = 0.21
const RATE = TAX * 100

fn price(lines) {
  return lines.reduce((sum, l) => sum + l.price * l.qty, 0) * (1 + TAX)
}

fn label(n) {
  return \`$\${n.toFixed(2)} (\${RATE}% tax)\`
}

server fn quote(lines) {
  return label(price(lines))
}

page Home "/" {
  state lines = [{ price: 10, qty: 2 }]
  data quoted = server.quote(lines)

  text \`client \${label(price(lines))}\`
  text \`server \${quoted ?? ""}\`
}

test "same result on both sides" {
  open "/"
  see "client $24.20 (21% tax)"
  see "server $24.20 (21% tax)"
}
`;

test("a top-level fn or const that doesn't touch the page runs in server fns too", async () => {
  assert.deepEqual(check(parse(SHARED, "a.art")).map((d) => d.msg), []);
  const r = compile([{ file: "a.art", src: SHARED }]);
  assert.match(r.server!.fns, /function price\(lines\)/);
  assert.match(r.server!.fns, /const TAX = 0\.21/);
  assert.deepEqual(await runTests([{ file: "app.art", src: SHARED }]), [{ name: 'test "same result on both sides"', ok: true }]);
});

test("a server fn calling a top-level fn that reads the page's state is an error that says why", () => {
  const src = `state cart = []

fn total() {
  return cart.length
}

server fn count() {
  return total()
}

page P {
  text "x"
}
`;
  const [d] = check(parse(src, "a.art"));
  assert.equal(d?.type, "UNDEFINED_NAME");
  assert.match(d.msg, /'total' can't run on the server: it reads the state 'cart'/);
  assert.match(d.fixes![0], /parameter/);
});

// Files are read in alphabetical order (`cart.art` before `config.art`): a state's initial value runs
// when the app starts, so it must find what it reads already made, whichever file declares it.
test("a state can start from a const or a state declared in a later file", async () => {
  const sources = [
    { file: "app.art", src: `page Home "/" {\n  text \`\${Object.keys(cart).length} products, \${total} total\`\n}\n\ntest "starts" {\n  see "2 products, 42 total"\n}\n` },
    { file: "cart.art", src: `state cart = Object.fromEntries(PRODUCTS.map(p => [p, 0]))\nstate total = doubled\n` },
    { file: "config.art", src: `const PRODUCTS = ["a", "b"]\ncomputed doubled = base * 2\nstate base = 21\n` },
  ];
  assert.deepEqual(await runTests(sources), [{ name: 'test "starts"', ok: true }]);
});

// A top-level fn that uses `db` is a server helper: server fns call it (its db calls and the call
// itself are awaited, and it gets `db`, `me`, `fail` from the server fn), and it stays out of the
// browser bundle. Two server fns share it instead of repeating the same writes.
const HELPER = `model Stock {
  id: ID
  name: String
  qty: Number = 0
}

api stock: Stock

fn ajustar(name, change) {
  let row = db.stock.list({ where: { name } })[0] ?? null
  let after = (row?.qty ?? 0) + change
  if after < 0 {
    return fail(\`No alcanza: hay \${row?.qty ?? 0}.\`)
  }
  if row {
    db.stock.update(row.id, { qty: after })
  } else {
    db.stock.create({ name, qty: after })
  }
  return after
}

fn moverDos(name) {
  ajustar(name, 1)
  return ajustar(name, 1)
}

server fn entra(name) {
  return ajustar(name, 5)
}

server fn sale(name) {
  return ajustar(name, -2)
}

server fn dos(name) {
  return moverDos(name)
}

page Home "/" {
  data rows = api.stock.list()
  state msg = ""

  fn run(p) {
    try {
      msg = String(await p)
    } catch (e) {
      msg = e.message
    }
  }

  button "Entra" -> run(server.entra("sobres"))
  button "Sale" -> run(server.sale("sobres"))
  button "Dos" -> run(server.dos("sobres"))
  text \`queda \${msg}\`
}

test "the helper writes for both server fns" {
  open "/"
  click "Entra"
  see "queda 5"
  click "Sale"
  see "queda 3"
  click "Dos"
  see "queda 5"
  click "Sale"
  click "Sale"
  see "queda 1"
  click "Sale"
  see "No alcanza: hay 1."
}
`;

test("a top-level fn that uses db is a server helper that server fns share", async () => {
  assert.deepEqual(check(parse(HELPER, "a.art")).map((d) => d.msg), []);
  const r = compile([{ file: "a.art", src: HELPER }]);
  assert.match(r.server!.fns, /async function ajustar\(__art, name, change\) \{\n  const \{ db, me, fail, email \} = __art;/);
  assert.match(r.server!.fns, /await db\.stock\.list/);
  assert.match(r.server!.fns, /return \(?await ajustar\(__art, name, 5\)/);
  assert.match(r.server!.fns, /await ajustar\(__art, name, 1\)/); // a helper calling a helper
  assert.doesNotMatch(r.js!, /function ajustar|db\.stock/);
  assert.deepEqual(await runTests([{ file: "app.art", src: HELPER }]), [{ name: 'test "the helper writes for both server fns"', ok: true }]);
});

test("a page that calls a server helper is told to go through a server fn", () => {
  const src = HELPER.replace('button "Entra" -> run(server.entra("sobres"))', 'button "Entra" -> ajustar("sobres", 1)');
  const d = check(parse(src, "a.art")).find((x) => x.expr === "ajustar");
  assert.equal(d?.type, "SERVER_ONLY");
  assert.equal(d?.code, "E1043");
  assert.match(d!.msg, /'ajustar' uses 'db': it runs only on the server/);
});

test("a server helper called inside a callback isn't awaited: DB_IN_CALLBACK", () => {
  const src = HELPER.replace("server fn dos(name) {\n  return moverDos(name)\n}", "server fn dos(name) {\n  return [name].map(n => ajustar(n, 1))\n}");
  const d = check(parse(src, "a.art")).find((x) => x.type === "DB_IN_CALLBACK");
  assert.match(d!.msg, /ajustar\(n, 1\)/);
});

test("a fn's own param named like a page fn doesn't keep it off the server", () => {
  const src = `state open = false

fn quien(que) {
  open = true
  return que
}

fn saludo(quien) {
  return \`hola \${quien}\`
}

server fn hola(name) {
  return saludo(name)
}

page P {
  text "x"
}
`;
  assert.deepEqual(check(parse(src, "a.art")).map((d) => d.msg), []);
  assert.match(compile([{ file: "a.art", src }]).server!.fns, /function saludo\(quien\)/);
});
