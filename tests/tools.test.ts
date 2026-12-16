import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { analyze } from "../src/checker.ts";
import { compile, parseProject } from "../src/compile.ts";
import { declContext, estimateTokens, projectMap } from "../src/context.ts";
import { formatAI, suggest } from "../src/errors.ts";
import { parse } from "../src/parser.ts";
import { printProgram } from "../src/printer.ts";

const todo = () => {
  const { program } = parseProject([{ file: "app.art", src: readFileSync("examples/todo/app.art", "utf8") }]);
  return { program, a: analyze(program) };
};

test("fmt: examples are already canonical and fmt is idempotent", () => {
  const components = readdirSync("templates/components").map((f) => `templates/components/${f}`);
  for (const f of ["examples/counter/app.art", "examples/todo/app.art", "templates/default/src/app.art", "examples/users/app.art", "examples/notes/app.art", "examples/catalog/app.art", "examples/blog/app.art", "examples/crm/app.art", ...components]) {
    const src = readFileSync(f, "utf8");
    const once = printProgram(parse(src, f));
    assert.equal(once, src, `${f} is not canonical (run: art fmt ${f} --write)`);
    assert.equal(printProgram(parse(once, f)), once);
  }
});

test("fmt: alternative forms converge to one", () => {
  const a = printProgram(parse('page P {\n  state x = 1\n  if x === 1 { text "a" }\n}', "t"));
  const b = printProgram(parse('page P {\n\n  state x = 1\n  if (x == 1) {\n    text "a"\n  }\n}', "t"));
  assert.equal(a, b);
});

test("fmt: strings, templates and regexes keep their text as written (no-break spaces, escapes); escapes mean what they mean in JavaScript", () => {
  const nbsp = "\u00a0", spaces = "\u2009\u202f\u200b\u3000\u2028\t";
  const kept = [
    `button "＋${nbsp}Producto" primary`,
    `button \`＋${nbsp}Producto \${n}\``,
    'text "＋\\u00a0Producto"',
    'text `＋\\u00A0Producto \${n}`',
    `text "a${spaces}b"`,
    `text \`a${spaces}b \${n}\``,
    'text "line\\nnext \\t \\x41 \\u{1F600} 😀 \\\\ \\" \\0"',
    'text `line\\nnext \\x41 \\u{1F600} \\` \\${n} \${n}`',
    'text `two\nlines \${n}`',
    'text "it\'s"',
    `text (/a${nbsp}b\\s+\\u00a0/g.source)`,
  ];
  for (const line of kept) {
    const src = `page P {\n  state n = 1\n\n  ${line}\n}\n`;
    assert.equal(printProgram(parse(src, "t")), src, line);
  }
  // What the escapes stand for, as in JavaScript (before, `\u00a0` was read as "u00a0").
  const value = (lit: string) => {
    const e = (parse(`page P {\n  text ${lit}\n}\n`, "t").decls[0] as any).view[0].content;
    return e.kind === "Str" ? e.value : e.quasis.join("|");
  };
  assert.equal(value('"＋\\u00a0Producto"'), `＋${nbsp}Producto`);
  assert.equal(value('"\\u{1F600}\\x41\\b\\f\\v\\q"'), "😀A\b\f\vq");
  assert.equal(value('`\\u00a0\\n${1}\\x41`'), `${nbsp}\n|A`);
  const js = compile([{ file: "a.art", src: 'page P {\n  button "＋\\u00a0Producto"\n}\n' }]).js!;
  assert.ok(js.includes(`"＋${nbsp}Producto"`), js);
  // Single quotes become double, the text inside stays.
  assert.equal(printProgram(parse("page P {\n  text 'say \"hi\" \\' \\u00a0'\n}\n", "t")), 'page P {\n  text "say \\"hi\\" \' \\u00a0"\n}\n');
});

test("fmt: parentheses after `for ... in`, `if` and `while` go, unless what's inside starts with a regex", () => {
  const strip = (p: unknown) => JSON.stringify(p, (k, v) => (k === "loc" ? undefined : v));
  for (const list of ["(a ? [a] : [])", "(a ? xs : ys.filter(y => y.ok))", "(k in o ? [o[k]] : [])", "(xs ?? [])", "(a || b)", "(xs = load())", "(a ? b : c ? d : e)", "(/,/.exec(s) ?? [])"]) {
    const src = `page P {\n  state a = null\n\n  for x in ${list} key x.id {\n    text x.id\n  }\n  if ${list} {\n    text (/x/.source)\n  }\n  fn f() {\n    for x in ${list} {\n      g(x)\n    }\n    if ${list} {\n      g(1)\n    } else if ${list} {\n      g(2)\n    }\n    while ${list} {\n      g(3)\n    }\n  }\n}\n`;
    const once = printProgram(parse(src, "t"));
    assert.equal(strip(parse(once, "t")), strip(parse(src, "t")), `${list} → ${once}`);
    assert.equal(once.includes(list), list.startsWith("(/"), once);
  }
});

test("art fmt: every file given, also without --write (each under its name)", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "art-fmt-"));
  const ugly = (n: string) => `page ${n} {\n\n  state x = 1\n  if (x == 1) {\n    text "${n}"\n  }\n}\n`;
  const pretty = (n: string) => `page ${n} {\n  state x = 1\n\n  if x == 1 {\n    text "${n}"\n  }\n}\n`;
  for (const n of ["A", "B", "C"]) writeFileSync(join(dir, `${n}.art`), ugly(n));
  const cli = join(process.cwd(), "src/cli.ts");
  const art = (...args: string[]) => execFileSync(process.execPath, [cli, "fmt", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(art("A.art"), pretty("A"));
  assert.equal(art("A.art", "B.art"), `--- A.art\n${pretty("A")}--- B.art\n${pretty("B")}`);
  assert.equal(art("--write", "A.art", "B.art", "C.art"), "formatted A.art\nformatted B.art\nformatted C.art\n");
  for (const n of ["A", "B", "C"]) assert.equal(readFileSync(join(dir, `${n}.art`), "utf8"), pretty(n));
});

test("art <command> --help / -h: prints the command's usage and does nothing else", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdirSync, mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "art-help-"));
  mkdirSync(join(dir, "src"));
  const app = 'page P "/" {\n\n  text "hi"\n}\n\ntest "fails" {\n  see "bye"\n}\n';
  writeFileSync(join(dir, "src", "app.art"), app);
  const cli = join(process.cwd(), "src/cli.ts");
  const commands = ["init", "dev", "build", "check", "upgrade", "fmt", "patch", "add", "test", "lsp", "mcp", "context", "ast", "bench"];
  for (const [cmd, flag] of [...commands.map((c) => [c, "--help"]), ["fmt", "-h"], ["test", "-h"], ["init", "-h"], ["dev", "-h"]]) {
    const r = spawnSync(process.execPath, [cli, cmd, flag], { cwd: dir, encoding: "utf8", timeout: 20_000 });
    assert.equal(r.status, 0, `art ${cmd} ${flag}: ${r.stdout}${r.stderr}`);
    assert.ok(r.stdout.startsWith(`  art ${cmd}`), `art ${cmd} ${flag} printed: ${r.stdout}`);
    assert.deepEqual(readdirSync(dir).sort(), ["src"], `art ${cmd} ${flag} wrote files`);
    assert.deepEqual(readdirSync(join(dir, "src")), ["app.art"]);
    assert.equal(readFileSync(join(dir, "src", "app.art"), "utf8"), app);
  }
  assert.match(spawnSync(process.execPath, [cli, "help", "test"], { encoding: "utf8" }).stdout, /^  art test \[path\] \[--grep text\]/);
  assert.equal(spawnSync(process.execPath, [cli, "-h"], { encoding: "utf8" }).status, 0);
});

test("context: project map with inferred types", () => {
  const { program, a } = todo();
  const map = projectMap(program, a);
  assert.match(map, /^model Todo \{ id: ID, title: String, done: Bool \}$/m);
  assert.match(map, /^app\.art: TodoItem\(todo, remove\), page Todos "\/"$/m);
});

test("context: with room for the source, only what the source doesn't say plus the source", () => {
  const { program, a } = todo();
  const out = declContext(program, a, "Todos/TodoItem")!;
  assert.match(out, /^# app\.art · used by Todos$/m);
  assert.match(out, /^component TodoItem\(todo: Todo, remove: Fn\) \{$/m);
  assert.match(out, /^model Todo/m);
  assert.match(out, /button "x" danger small -> remove\(todo.id\)/);
  assert.doesNotMatch(out, /^(props|events|paths):/m, "nothing the source already shows");
});

test("context: --budget without room for the source gives a summary and the patch paths", () => {
  const { program, a } = todo();
  const full = declContext(program, a, "Todos")!;
  const small = declContext(program, a, "Todos", 120)!;
  assert.ok(estimateTokens(small) < estimateTokens(full));
  assert.match(small, /^state: todos: Todo\[\], draft: String$/m);
  assert.match(small, /^paths:$/m);
  assert.doesNotMatch(small, /fn add\(\) \{/);
});

test("errors --ai: one JSON line without empty fields", () => {
  const line = formatAI({ code: "E1001", type: "UNDEFINED_NAME", msg: "x", loc: { file: "a.art", line: 3, col: 8 }, expr: "cont", fixes: ["count"] });
  assert.equal(line, '{"code":"E1001","type":"UNDEFINED_NAME","loc":"a.art:3:8","expr":"cont","fixes":["count"]}');
});

test("suggest: never offers the same name as a fix", () => {
  assert.deepEqual(suggest("muted", ["muted", "mute", "bold"]), ["mute"]);
});

test("fmt: else-if chains stay flat in views and statements", () => {
  const src = 'page P {\n  state n = 0\n  fn f() {\n    if n == 0 {\n      n = 1\n    } else if n == 1 {\n      n = 2\n    } else {\n      n = 0\n    }\n  }\n\n  if n == 0 {\n    text "a"\n  } else if n == 1 {\n    text "b"\n  } else {\n    text "c"\n  }\n}\n';
  assert.equal(printProgram(parse(src, "t")), src);
});
