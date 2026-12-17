// Compiles .art → JS, mounts it in an in-memory DOM and interacts like a user.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { all, mountApp } from "./helpers.ts";

test("counter: clicks update text, computed and if", async () => {
  const { root } = await mountApp(readFileSync("examples/counter/app.art", "utf8"));
  const [minus, plus] = all(root, "button");
  const spans = () => all(root, "span").map((s) => s.textContent);
  assert.deepEqual(spans(), ["0", "Double is 0"]);
  plus.click();
  plus.click();
  minus.click();
  assert.deepEqual(spans(), ["1", "Double is 2"]);
  for (let i = 0; i < 5; i++) plus.click();
  assert.deepEqual(spans(), ["6", "Double is 12", "More than 5!"]);
  minus.click();
  assert.deepEqual(spans(), ["5", "Double is 10"]);
});

test("todo: input, Enter, list, checkbox in a child component and delete", async () => {
  const { root } = await mountApp(readFileSync("examples/todo/app.art", "utf8"));
  const input = all(root, "input")[0];
  const addBtn = all(root, "button")[0];
  const footer = () => all(root, "span").at(-1)!.textContent;

  assert.equal(footer(), "No tasks");
  input.typeText("Comprar pan");
  input.pressEnter();
  assert.equal(input.value, "", "draft is cleared and the input reflects the state");
  input.typeText("Estudiar");
  addBtn.click();
  input.typeText("   ");
  addBtn.click(); // empty: ignored

  const items = () => all(root, "span").slice(0, -1).map((s) => s.textContent);
  assert.deepEqual(items(), ["Comprar pan", "Estudiar"]);
  assert.equal(footer(), "2 left");

  // checkbox inside TodoItem mutates todo.done → notifies the parent state
  all(root, "input").filter((i) => i.type === "checkbox")[0].toggle();
  assert.equal(footer(), "1 left");

  // delete via a callback passed as a prop
  all(root, "button").filter((b) => b.textContent === "x")[0].click();
  assert.deepEqual(items(), ["Estudiar"]);
  assert.equal(footer(), "1 left");
});

test("if/else and for dispose effects of removed branches", async () => {
  const { root, dispose } = await mountApp(`page P {
  state show = true
  state n = 0
  button "t" -> show = !show
  button "inc" -> n++
  if show {
    text n
  } else {
    text "oculto"
  }
}`);
  const [toggle, inc] = all(root, "button");
  inc.click();
  assert.equal(all(root, "span")[0].textContent, "1");
  toggle.click();
  assert.equal(all(root, "span")[0].textContent, "oculto");
  inc.click(); // must not revive the removed branch
  assert.equal(all(root, "span").length, 1);
  toggle.click();
  assert.equal(all(root, "span")[0].textContent, "2");
  dispose();
});

// The bindings inside a branch subscribe after the branch's own condition, but a condition that
// re-runs alone (here because it also reads `tab`) subscribes again, after them. The branch must
// still go first: what's inside it never runs again with a value it was guarded from.
test("a branch that turns false is removed before anything inside it runs again", async () => {
  const { root } = await mountApp(`page P {
  state sel: Any = { name: "Ana", free: false, tags: ["fw"] }
  state tab = "info"
  button "tab" -> tab = "stats"
  button "close" -> sel = null
  if sel && tab != "" {
    text sel.name class=(sel.free ? "free" : "taken")
    if !sel.free {
      text "can bid"
    }
    for t in sel.tags {
      text \`\${t} of \${sel.name}\`
    }
  }
  if !sel || tab == "" {
    text "closed"
  } else if sel.free {
    text "free agent"
  } else {
    text \`\${sel.name} has a club\`
  }
  for s in (sel && tab != "" ? [sel] : []) {
    text \`row \${sel.name}\`
  }
}`);
  const [tab, close] = all(root, "button");
  const texts = () => all(root, "span").map((s) => s.textContent);
  assert.deepEqual(texts(), ["Ana", "can bid", "fw of Ana", "Ana has a club", "row Ana"]);
  tab.click();
  close.click();
  assert.deepEqual(texts(), ["closed"]);
});

// The card of the game: `deal` is read above the `if` first, so it subscribes to `p` before the
// `if` does; closing the card marks `deal`'s readers (the inner condition, a child's computed)
// before the `if` itself.
test("a branch is removed before the computeds and conditions inside it read the new value", async () => {
  const { root } = await mountApp(`component Offer(d: Any) {
  computed label = \`\${d.fee} €\`
  text label
}

page P {
  state people = [{ id: 1, name: "Ana", free: false }]
  state offers = [{ player: 1, fee: 10 }]
  state sel = 1
  computed p = people.find(x => x.id == sel) ?? null
  computed deal = p ? offers.find(o => o.player == p.id) ?? null : null
  text deal ? "offer" : "no offer"
  button "close" -> sel = 0
  button "open" -> sel = 1
  if p {
    text p.name
    if !p.free && deal {
      text \`\${deal.fee} for \${p.name}\`
      Offer d=deal
    }
  }
}`);
  const [close, open] = all(root, "button");
  const texts = () => all(root, "span").map((s) => s.textContent);
  assert.deepEqual(texts(), ["offer", "Ana", "10 for Ana", "10 €"]);
  close.click();
  assert.deepEqual(texts(), ["no offer"]);
  open.click();
  assert.deepEqual(texts(), ["offer", "Ana", "10 for Ana", "10 €"]);
  close.click();
  assert.deepEqual(texts(), ["no offer"]);
});

// The game's tutorial: an `effect` (made once the page mounted) empties what the `if` reads. The
// bindings of the branch, made again when the `if` opened, are newer than the effect, so creation
// order alone ran them in the same update, before the `if` could close: `box.label` with box null.
test("a binding waits for its `if` when an effect that ran before it, in the same update, changes what the `if` reads", async () => {
  const { root } = await mountApp(`state n = 0

component Card {
  state box: Any = { label: "uno" }
  state shown = 0
  computed step = n
  effect {
    if step != shown {
      shown = step
      box = null
    }
  }
  button "fill" -> box = { label: \`paso \${step}\` }
  if step >= 0 && box {
    text \`\${box.label} \${step}\`
    text \`Paso \${step + 1}\`
  }
}

page P {
  Card
  button "next" -> n++
}`);
  await new Promise((r) => setTimeout(r)); // the effect starts once the page is mounted
  const [fill, next] = all(root, "button");
  const texts = () => all(root, "span").map((s) => s.textContent);
  assert.deepEqual(texts(), ["uno 0", "Paso 1"]);
  next.click();
  assert.deepEqual(texts(), []);
  fill.click();
  assert.deepEqual(texts(), ["paso 1 1", "Paso 2"]);
  next.click();
  assert.deepEqual(texts(), []);
  fill.click();
  assert.deepEqual(texts(), ["paso 2 2", "Paso 3"]);
});

test("layout props and flags become styles and classes", async () => {
  const { root } = await mountApp(`page P {
  grid cols=3 gap=2 pad=4 {
    button "a" primary
  }
}`);
  const grid = all(root, "div")[0];
  assert.equal(grid.className, "a-grid");
  assert.deepEqual(grid.style, { gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "8px", padding: "16px" });
  assert.equal(all(root, "button")[0].className, "a-primary");
});

test("conditional flag toggles its class reactively", async () => {
  const { root } = await mountApp(`page P {
  state done = false
  text "task" bold muted=done
  button "t" -> done = !done
}`);
  const span = all(root, "span")[0];
  assert.equal(span.className, "a-bold");
  all(root, "button")[0].click();
  assert.equal(span.className, "a-bold a-muted");
  all(root, "button")[0].click();
  assert.equal(span.className, "a-bold");
});

test("enum prop keywords win over a state with the same name (type=email next to state email)", async () => {
  const { root } = await mountApp(`page P {
  state email = ""
  state center = 1
  input email type=email
  row align=center {
    text center
  }
}`);
  assert.equal(all(root, "input")[0].type, "email");
  assert.equal(all(root, "div")[0].style.alignItems, "center");
});

test("mutating through a let alias of a state element updates the UI", async () => {
  const { root } = await mountApp(`model Item {
  id: Number
  qty: Number
}

page P {
  state cart: Item[] = [{ id: 1, qty: 1 }]
  computed total = cart.reduce((n, i) => n + i.qty, 0)
  fn add(id) {
    let found = cart.find(i => i.id == id)
    if found {
      found.qty++
    }
  }

  button "+" -> add(1)
  text total
}`);
  all(root, "button")[0].click();
  all(root, "button")[0].click();
  assert.equal(all(root, "span")[0].textContent, "3");
});
