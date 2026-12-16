import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { check } from "../src/checker.ts";
import { compile } from "../src/compile.ts";
import { parse } from "../src/parser.ts";

const errs = (src: string) => check(parse(src, "t.art"));
const types = (src: string) => errs(src).map((d) => d.type);

const USER = "model User {\n  id: ID\n  name: String\n  email: Email\n}\n";

test("examples have no errors", () => {
  for (const f of ["examples/counter/app.art", "examples/todo/app.art", "templates/default/src/app.art", "examples/users/app.art", "examples/notes/app.art", "examples/catalog/app.art", "examples/blog/app.art", "examples/crm/app.art"]) {
    assert.deepEqual(errs(readFileSync(f, "utf8")), [], f);
  }
});

test("UNDEFINED_NAME suggests the closest name", () => {
  const [d] = errs("page A {\n  state count = 0\n  text cont\n}");
  assert.equal(d.type, "UNDEFINED_NAME");
  assert.equal(d.code, "E1001");
  assert.deepEqual(d.fixes, ["count"]);
  assert.equal(d.at, "A");
  assert.deepEqual([d.loc.line, d.loc.col], [3, 8]);
});

test("JS globals are allowed", () => {
  assert.deepEqual(types("page A {\n  state t = Date.now()\n  text Math.round(t / 1000)\n}"), []);
});

test("web globals that browsers and Node 24 share are known (AbortSignal.timeout in a server fn)", () => {
  const src = 'server fn rate() {\n  let r = await fetch("https://api.example.com/rate", { signal: AbortSignal.timeout(6000) })\n  return await r.json()\n}';
  assert.deepEqual(types(src), []);
  const names = ["AbortSignal", "AbortController", "structuredClone", "queueMicrotask", "TextEncoder", "TextDecoder", "Blob", "FormData", "Headers", "Request", "Response", "crypto",
    "Event", "EventTarget", "DOMException", "encodeURI", "decodeURI", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "AggregateError", "WeakRef",
    "ReadableStream", "WritableStream", "TransformStream", "TextEncoderStream", "TextDecoderStream", "CompressionStream", "DecompressionStream", "BroadcastChannel", "MessageChannel", "BigInt64Array", "BigUint64Array"];
  assert.deepEqual(types(`page P {\n  fn all() {\n    return [${names.join(", ")}]\n  }\n}\nserver fn all() {\n  return [${names.join(", ")}].length\n}`), []);
  for (const n of names) assert.notEqual(typeof (globalThis as Record<string, unknown>)[n], "undefined", `${n} exists in Node`);
});

test("UNKNOWN_FIELD on models", () => {
  const [d] = errs(USER + "component C(u: User) {\n  text u.nme\n}");
  assert.equal(d.type, "UNKNOWN_FIELD");
  assert.deepEqual(d.fixes, ["name"]);
});

test("indexing a list is T (as in TypeScript); find() is T? and must be handled", () => {
  assert.deepEqual(types(USER + "page P {\n  state users: User[] = []\n  text users[0].name\n}"), []);
  const [d] = errs(USER + "page P {\n  state users: User[] = []\n  text users.find(u => u.name == \"a\").name\n}");
  assert.equal(d.type, "POSSIBLY_EMPTY");
  assert.equal(d.actual, "User?");
  assert.deepEqual(types(USER + "page P {\n  state users: User[] = []\n  text users[0]?.name ?? \"-\"\n}"), []);
});

test("object literals are checked against the model on push", () => {
  const t = types(USER + 'page P {\n  state users: User[] = []\n  button "x" -> users.push({ id: "1", nmae: "a" })\n}');
  assert.deepEqual(t.sort(), ["MISSING_FIELD", "UNKNOWN_FIELD"]);
  const t2 = types(USER + 'page P {\n  state users: User[] = []\n  button "x" -> users.push({ id: "1", name: 5, email: "e" })\n}');
  assert.deepEqual(t2, ["TYPE_MISMATCH"]);
});

test("TYPE_MISMATCH on state annotations and arithmetic", () => {
  assert.deepEqual(types('page P {\n  state n: Number = "a"\n}'), ["TYPE_MISMATCH"]);
  assert.deepEqual(types('page P {\n  state s = "a"\n  text s * 2\n}'), ["TYPE_MISMATCH"]);
});

test("computed and props can be assigned; two-way props need something assignable", () => {
  assert.deepEqual(types('page P {\n  state a = 1\n  computed b = a * 2\n  button "x" -> b = 3\n}'), []);
  const C = 'component C(n: Number) {\n  button "x" -> n++\n}\n';
  assert.deepEqual(types(C + "page P {\n  state n = 1\n  C n=n\n}"), []);
  const [d] = errs(C + "page P {\n  C n=3\n}");
  assert.equal(d.type, "NOT_BINDABLE");
  // Passing it on to a child that assigns it makes it two-way too.
  assert.deepEqual(types(C + "component B(n: Number) {\n  C n=n\n}\npage P {\n  B n=3\n}"), ["NOT_BINDABLE"]);
  const [l] = errs('page P {\n  state xs = [1]\n  for x in xs {\n    button "x" -> x = 2\n  }\n}');
  assert.equal(l.type, "ASSIGN_READONLY");
});

test("mutating fields of a model received as a prop is allowed", () => {
  assert.deepEqual(types(USER + 'component C(u: User) {\n  input u.name\n  button "x" -> u.name = "a"\n}'), []);
});

test("unknown elements, props and flags suggest alternatives", () => {
  const ds = errs('page P {\n  colum gap=2 {\n  }\n  row gpa=2 {\n  }\n  button "x" primry\n}');
  assert.deepEqual(ds.map((d) => [d.type, d.fixes?.[0]]), [["UNKNOWN_ELEMENT", "column"], ["UNKNOWN_PROP", "gap"], ["UNKNOWN_PROP", "primary"]]);
});

test("title= goes on any element; tag= on a cell or a button says what to write instead", () => {
  assert.deepEqual(types('page P {\n  state n = 0\n  button "+" title="Add one" -> n++\n  text "y" title=`${n} items`\n  icon "check" title="Done"\n  table {\n    tr {\n      th "Total" title="All"\n      td n title="Count"\n    }\n  }\n}'), []);
  const [d] = errs('page P {\n  table {\n    tr {\n      td "Total" tag=strong\n    }\n  }\n}');
  assert.equal(d.type, "UNKNOWN_PROP");
  assert.match(d.msg, /'td' is always a <td>/);
  assert.deepEqual(d.fixes, ['td "Total" bold', 'td { text "Total" tag=strong }']);
  const [b] = errs('page P {\n  button "Go" tag=h1\n}');
  assert.deepEqual(b.fixes, ['button { text "Go" tag=h1 }']);
});

test("a computed can't be bound: the fix says to bind a state that follows it", () => {
  const [d] = errs('page P {\n  state n = 1\n  computed double = n * 2\n  select double options=[2, 4]\n}');
  assert.equal(d.type, "NOT_BINDABLE");
  assert.match(d.msg, /`double` is a computed/);
  assert.ok(d.fixes?.some((f) => f.includes("state picked = double")), JSON.stringify(d.fixes));
  const [c] = errs('page P {\n  state items = [1]\n  computed empty = items.length == 0\n  checkbox empty\n}');
  assert.equal(c.type, "NOT_BINDABLE");
  assert.ok(c.fixes?.some((f) => f.includes("on:change")), JSON.stringify(c.fixes));
});

test("enum prop values", () => {
  assert.deepEqual(types("page P {\n  row align=centre {\n  }\n}"), ["TYPE_MISMATCH"]);
  assert.deepEqual(types("page P {\n  row align=center justify=between {\n  }\n}"), []);
});

test("components: missing and unknown props, and types", () => {
  const src = USER + 'component Card(u: User, big: Bool = false) {\n  text u.name\n}\n';
  assert.deepEqual(types(src + "page P {\n  Card big=true\n}"), ["MISSING_PROP"]);
  assert.deepEqual(types(src + 'page P {\n  state u: User? = null\n  Card u=u colr="x"\n}').sort(), ["POSSIBLY_EMPTY", "UNKNOWN_PROP"]);
});

test("input needs something bindable; actions and children only where allowed", () => {
  assert.deepEqual(types('page P {\n  input "hola"\n}'), ["NOT_BINDABLE"]);
  assert.deepEqual(types('page P {\n  text "a" -> x()\n}').includes("NO_ACTION"), true);
  assert.deepEqual(types('page P {\n  image "/a.png" alt="a" {\n    text "b"\n  }\n}'), ["NO_CHILDREN"]); // text and title take inline children now
});

test("for needs a list", () => {
  assert.deepEqual(types('page P {\n  state n = 3\n  for x in n {\n    text x\n  }\n}'), ["NOT_A_LIST"]);
});

test("duplicate names and unknown types", () => {
  assert.deepEqual(types("page P {\n  state a = 1\n  state a = 2\n}"), ["DUPLICATE_NAME"]);
  assert.deepEqual(types("model M {\n  x: Strng\n}")[0], "UNKNOWN_TYPE");
});

test("conditional flags take a Bool", () => {
  const src = "model T {\n  title: String\n  done: Bool\n}\ncomponent C(t: T) {\n  text t.title muted=t.done\n}";
  assert.deepEqual(types(src), []);
  assert.deepEqual(types('page P {\n  text "a" muted="yes"\n}'), ["TYPE_MISMATCH"]);
});

test("suggestions never repeat the wrong name itself", () => {
  const [d] = errs('page P {\n  row muted=true {\n  }\n}');
  assert.equal(d.type, "UNKNOWN_PROP");
  assert.ok(!(d.fixes ?? []).includes("muted"));
});

const CART = "model Item {\n  id: Number\n  qty: Number\n}\n";

test("narrowing: `if x` and `if x != null` make x non-null inside the branch", () => {
  const fn = (cond: string) => `${CART}page P {\n  state cart: Item[] = []\n  fn add(id) {\n    let found = cart.find(i => i.id == id)\n    if ${cond} {\n      found.qty++\n    }\n  }\n}`;
  assert.deepEqual(types(fn("found")), []);
  assert.deepEqual(types(fn("found != null")), []);
  assert.deepEqual(types(fn("null !== found")), []);
  assert.deepEqual(types(fn("found && found.qty > 0")), []);
  assert.deepEqual(types(fn("true")), ["POSSIBLY_EMPTY"]);
});

test("narrowing: else branch and early return", () => {
  const body = (b: string) => `${CART}page P {\n  state cart: Item[] = []\n  fn add(id) {\n    let found = cart.find(i => i.id == id)\n${b}\n  }\n}`;
  assert.deepEqual(types(body("    if found == null {\n      return\n    } else {\n      found.qty++\n    }")), []);
  assert.deepEqual(types(body("    if !found {\n      cart.push({ id: id, qty: 1 })\n      return\n    }\n    found.qty++")), []);
  // without the return, the rest of the block is not narrowed
  assert.deepEqual(types(body("    if !found {\n      cart.push({ id: id, qty: 1 })\n    }\n    found.qty++")), ["POSSIBLY_EMPTY"]);
});

test("narrowing: ternary, && in expressions, if in views and nested paths", () => {
  const src = `model Profile {\n  name: String\n}\nmodel User {\n  profile: Profile?\n}\ncomponent C(u: User?) {\n  text u ? u.profile?.name : "-"\n  text u && u.profile && u.profile.name\n  if u?.profile {\n    text u.profile.name\n  } else {\n    text "none"\n  }\n}`;
  assert.deepEqual(types(src), []);
  assert.deepEqual(types(src.replace('text u ? u.profile?.name : "-"', 'text u.profile?.name ?? "-"')), ["POSSIBLY_EMPTY"]);
});

test("a new prop on a component suggests the exact signature to declare it", () => {
  const [d] = errs('component Row(id: Number) {\n  text id\n}\npage P {\n  Row id=1 onRemove=(x => x)\n}');
  assert.equal(d.type, "UNKNOWN_PROP");
  assert.deepEqual(d.fixes, ["component Row(id: Number, onRemove: Fn)", "in a patch: set Row onRemove: Fn"]);
});

test("a let initialized with null takes any value later", () => {
  assert.deepEqual(types('page P {\n  fn f() {\n    let b = null\n    for (let t = 0; t < 3; t++) {\n      b = { x: t }\n    }\n    return b\n  }\n  text "x"\n}'), []);
});

test("a page may name a state `query`", () => {
  const js = compile([{ file: "q.art", src: 'page P "/" {\n  state query = ""\n  input query placeholder="Search" type=search\n  text query\n}' }]);
  assert.deepEqual(js.diagnostics, []);
  assert.equal((js.js!.match(/const query =/g) ?? []).length, 1);
});

test("a let may be named by a callback in its own initializer", () => {
  assert.deepEqual(types('page P {\n  ref box\n  fn watch() {\n    let io = new IntersectionObserver(es => {\n      if es[0].isIntersecting {\n        io.disconnect()\n      }\n    })\n    io.observe(box)\n  }\n  text "x"\n}'), []);
});
