// UI elements: select, radio, tabs, checkbox, textarea, file, modal, table, list, badge, labels.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { check } from "../src/checker.ts";
import { compile } from "../src/compile.ts";
import { parse } from "../src/parser.ts";

const types = (src: string) => check(parse(src, "t.art")).map((d) => d.type);

test("checker: bound elements need a state, choices need options", () => {
  assert.deepEqual(types('page P {\n  state c = "a"\n  select c options=["a", "b"] label="Pick" -> console.log(c)\n}'), []);
  assert.deepEqual(types('page P {\n  state c = "a"\n  radio c\n}'), ["MISSING_PROP"]);
  assert.deepEqual(types("page P {\n  select\n}"), ["MISSING_PROP", "MISSING_PROP"]);
  assert.deepEqual(types('page P {\n  modal "x" {\n    text "hi"\n  }\n}'), ["NOT_BINDABLE"]);
  assert.deepEqual(types('page P {\n  state on = false\n  checkbox on label="On" bold\n}'), ["UNKNOWN_PROP"]);
  assert.deepEqual(types('page P {\n  video "/a.mp4" controls muted\n  spinner\n  divider\n}'), []);
});

const APP = `page Home {
  state size = "M"
  state qty = 2
  state color = ""
  state tab = "info"
  state agree = false
  state notes = ""
  state open = false
  state changes = 0
  state products = [{ id: 1, name: "Mesa" }, { id: 2, name: "Silla" }]

  column {
    select qty options=[1, 2, 3] label="Cantidad" -> changes++
    select color options=["rojo", "azul"] placeholder="Color"
    radio size options=["S", "M", "L"] label="Talle"
    tabs tab options=[{ value: "info", label: "Info" }, { value: "specs", label: "Specs" }]
    checkbox agree label="Acepto"
    textarea notes rows=3 label="Notas"
    text \`\${qty + 1} \${size} \${tab} \${agree} \${notes} \${color}\` id="out"
    badge "nuevo" success
    button "abrir" -> open = true
    modal open {
      text "en el modal"
      button "cerrar" -> open = false
    }
    table {
      tr {
        th "Nombre"
      }
      for p in products {
        tr {
          td p.name
        }
      }
    }
    list {
      item "uno"
      item "dos"
    }
  }
}
`;

test("elements behave in the DOM", async () => {
  const r = compile([{ file: "app.art", src: APP }]);
  assert.deepEqual(r.diagnostics, []);
  const dir = mkdtempSync(join(tmpdir(), "art-elements-"));
  writeFileSync(join(dir, "app.js"), r.js!);
  copyFileSync(new URL("../runtime/runtime.js", import.meta.url), join(dir, "runtime.js"));
  GlobalRegistrator.register({ url: "http://localhost/home" });
  try {
    document.body.innerHTML = '<div id="app"></div>';
    const app = await import(pathToFileURL(join(dir, "app.js")).href);
    app.start(document.getElementById("app"));
    await new Promise((r) => setTimeout(r, 10));
    const $ = <T extends Element>(s: string) => document.querySelector<T>(s)!;
    const out = () => $("#out").textContent;

    // select keeps the option's type (Number), fires `->`, and has a label
    const [qty, color] = [...document.querySelectorAll("select")];
    assert.equal(qty.selectedIndex, 1);
    assert.equal(qty.closest("label")!.textContent!.startsWith("Cantidad"), true);
    qty.selectedIndex = 2;
    qty.dispatchEvent(new Event("change", { bubbles: true }));
    assert.match(out()!, /^4 M info false {2}$/);
    assert.equal(color.selectedIndex, 0, "placeholder selected while empty");
    assert.equal(color.options[0].disabled, true);

    // radio
    const radios = [...document.querySelectorAll<HTMLInputElement>("input[type=radio]")];
    assert.deepEqual(radios.map((x) => x.checked), [false, true, false]);
    radios[2].checked = true;
    radios[2].dispatchEvent(new Event("change", { bubbles: true }));
    assert.match(out()!, /^4 L info/);

    // tabs
    const tabs = [...document.querySelectorAll<HTMLButtonElement>("[role=tab]")];
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
    tabs[1].click();
    assert.match(out()!, /^4 L specs/);
    assert.equal(tabs[1].getAttribute("aria-selected"), "true");

    // checkbox + textarea
    const cb = $<HTMLInputElement>("input[type=checkbox]");
    cb.checked = true;
    cb.dispatchEvent(new Event("change"));
    const ta = $<HTMLTextAreaElement>("textarea");
    ta.value = "hola";
    ta.dispatchEvent(new Event("input"));
    assert.match(out()!, /specs true hola $/);

    // modal opens and closes from the state
    const dialog = $<HTMLDialogElement>("dialog");
    assert.equal(dialog.open, false);
    [...document.querySelectorAll("button")].find((b) => b.textContent === "abrir")!.click();
    assert.equal(dialog.open, true);
    [...document.querySelectorAll("button")].find((b) => b.textContent === "cerrar")!.click();
    assert.equal(dialog.open, false);

    // table, list, badge
    assert.deepEqual([...document.querySelectorAll("td")].map((x) => x.textContent), ["Mesa", "Silla"]);
    assert.deepEqual([...document.querySelectorAll("li")].map((x) => x.textContent), ["uno", "dos"]);
    assert.equal($(".a-badge.a-success").textContent, "nuevo");
  } finally {
    await GlobalRegistrator.unregister();
  }
});

test("a range input binds a Number, as type=number does; title= is the tooltip of any element", async () => {
  const src = `page Home {
  state volume = 5
  state amount = 1
  input volume type=range min=0 max=10 title="Volume"
  input amount type=number
  text \`\${volume + 1} \${amount + 1}\` id="out" title=\`\${volume} of 10\`
  button "Mute" title="Silence" -> volume = 0
  icon "check" title="Done"
}
`;
  const r = compile([{ file: "app.art", src }]);
  assert.deepEqual(r.diagnostics, []);
  const dir = mkdtempSync(join(tmpdir(), "art-range-"));
  writeFileSync(join(dir, "app.js"), r.js!);
  copyFileSync(new URL("../runtime/runtime.js", import.meta.url), join(dir, "runtime.js"));
  GlobalRegistrator.register({ url: "http://localhost/home" });
  try {
    document.body.innerHTML = '<div id="app"></div>';
    const app = await import(pathToFileURL(join(dir, "app.js")).href);
    app.start(document.getElementById("app"));
    await new Promise((r) => setTimeout(r, 10));
    const [range, number] = [...document.querySelectorAll("input")];
    const out = document.getElementById("out")!;
    range.value = "7";
    range.dispatchEvent(new Event("input"));
    number.value = "3";
    number.dispatchEvent(new Event("input"));
    assert.equal(out.textContent, "8 4", "a Number, not the text \"7\"");
    assert.equal(out.getAttribute("title"), "7 of 10");
    assert.equal(range.getAttribute("title"), "Volume");
    assert.equal(document.querySelector("button")!.getAttribute("title"), "Silence");
    assert.equal(document.querySelector(".a-icon")!.getAttribute("title"), "Done");
  } finally {
    await GlobalRegistrator.unregister();
  }
});

test("lang=, dir= and translate= on any element, fixed or from the state", async () => {
  assert.deepEqual(types('page P {\n  text "a" translate=si\n}').length > 0, true, "only yes and no");
  const src = `page Home {
  state own = "no"
  state code = "es"
  row lang=code dir=rtl {
    text "Español" lang="es" id="word"
    text "Ana" translate=no id="name"
    text "Beto" translate=own id="other"
  }
  button "Change" -> {
    own = "yes"
    code = "ar"
  }
  icon "check" lang="fr"
}
`;
  const r = compile([{ file: "app.art", src }]);
  assert.deepEqual(r.diagnostics, []);
  const dir = mkdtempSync(join(tmpdir(), "art-lang-"));
  writeFileSync(join(dir, "app.js"), r.js!);
  copyFileSync(new URL("../runtime/runtime.js", import.meta.url), join(dir, "runtime.js"));
  GlobalRegistrator.register({ url: "http://localhost/home" });
  try {
    document.body.innerHTML = '<div id="app"></div>';
    const app = await import(pathToFileURL(join(dir, "app.js")).href);
    app.start(document.getElementById("app"));
    await new Promise((r) => setTimeout(r, 10));
    const at = (id: string, name: string) => document.getElementById(id)!.getAttribute(name);
    const row = document.getElementById("word")!.parentElement!;
    assert.deepEqual([row.getAttribute("lang"), row.getAttribute("dir"), at("word", "lang"), at("name", "translate"), at("other", "translate")], ["es", "rtl", "es", "no", "no"]);
    document.querySelector("button")!.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual([row.getAttribute("lang"), at("other", "translate")], ["ar", "yes"]);
    assert.equal(document.querySelector(".a-icon")!.getAttribute("lang"), "fr");
  } finally {
    await GlobalRegistrator.unregister();
  }
});

test("notify: a toast that goes away, and the name can be the app's own", async () => {
  assert.deepEqual(types('page P {\n  button "x" -> notify("Saved", "success")\n}'), []);
  assert.deepEqual(types('page P {\n  fn notify(m) {\n    console.log(m)\n  }\n\n  button "x" -> notify("own")\n}'), []);
  assert.deepEqual(types('page P {\n  button "x" -> notify(3)\n}'), ["TYPE_MISMATCH"]);
  const r = compile([{ file: "app.art", src: 'page P {\n  button "save" -> notify("Saved", "success")\n}\n' }]);
  const dir = mkdtempSync(join(tmpdir(), "art-notify-"));
  writeFileSync(join(dir, "app.js"), r.js!);
  copyFileSync(new URL("../runtime/runtime.js", import.meta.url), join(dir, "runtime.js"));
  GlobalRegistrator.register({ url: "http://localhost/" });
  try {
    document.body.innerHTML = '<div id="app"></div>';
    const app = await import(pathToFileURL(join(dir, "app.js")).href);
    app.start(document.getElementById("app"));
    document.querySelector("button")!.click();
    const toast = document.querySelector(".a-toast.a-success")!;
    assert.equal(toast.textContent, "Saved");
    assert.equal(document.querySelector(".a-toasts")!.getAttribute("aria-live"), "polite");
  } finally {
    await GlobalRegistrator.unregister();
  }
});

test("notify: with a window open, the toast is inside it and above it; closed, back in the page", async () => {
  const src = `page P {
  state open = false
  button "abrir" -> open = true
  modal open {
    button "guardar" -> notify("Pide más", "danger")
    button "cerrar" -> open = false
  }
}
`;
  const r = compile([{ file: "app.art", src }]);
  assert.deepEqual(r.diagnostics, []);
  const dir = mkdtempSync(join(tmpdir(), "art-notify-modal-"));
  writeFileSync(join(dir, "app.js"), r.js!);
  copyFileSync(new URL("../runtime/runtime.js", import.meta.url), join(dir, "runtime.js"));
  GlobalRegistrator.register({ url: "http://localhost/" });
  try {
    document.body.innerHTML = '<div id="app"></div>';
    const app = await import(pathToFileURL(join(dir, "app.js")).href);
    app.start(document.getElementById("app"));
    await new Promise((r) => setTimeout(r, 10));
    const button = (t: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === t)!;
    const dialog = document.querySelector("dialog")!;
    button("abrir").click();
    assert.equal(dialog.open, true);
    button("guardar").click();
    const box = document.querySelector(".a-toasts")!;
    assert.equal(box.querySelector(".a-toast.a-danger")!.textContent, "Pide más");
    assert.equal(box.parentNode, dialog, "inside the open window: a modal makes the rest of the page inert");
    if (typeof (box as HTMLElement).showPopover === "function") {
      assert.equal(box.getAttribute("popover"), "manual");
      assert.equal(box.matches(":popover-open"), true, "shown after the window: above it in the top layer");
    }
    await new Promise((r) => setTimeout(r, 10));
    button("cerrar").click();
    assert.equal(dialog.open, false);
    assert.equal(box.parentNode, document.body, "back in the page when the window closes");
    assert.equal(box.childElementCount, 0, "the click took the stale toast away");
  } finally {
    await GlobalRegistrator.unregister();
  }
});

test("notify: a toast outlives its window, also when the window is taken out of the page while open", async () => {
  const src = `component Editor(done: Fn) {
  state open = true
  modal open {
    button "guardar" -> save()
  }
  fn save() {
    notify("Guardado", "success")
    done()
  }
}

page P {
  state editing = false
  button "editar" -> editing = true
  if editing {
    Editor(done=() => editing = false)
  }
}
`;
  const r = compile([{ file: "app.art", src }]);
  assert.deepEqual(r.diagnostics, []);
  const dir = mkdtempSync(join(tmpdir(), "art-notify-gone-"));
  writeFileSync(join(dir, "app.js"), r.js!);
  copyFileSync(new URL("../runtime/runtime.js", import.meta.url), join(dir, "runtime.js"));
  GlobalRegistrator.register({ url: "http://localhost/" });
  try {
    document.body.innerHTML = '<div id="app"></div>';
    const app = await import(pathToFileURL(join(dir, "app.js")).href);
    app.start(document.getElementById("app"));
    await new Promise((r) => setTimeout(r, 10));
    const button = (t: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === t)!;
    button("editar").click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(document.querySelector("dialog")!.open, true);
    button("guardar").click();
    assert.equal(document.querySelector("dialog"), null, "the window is gone");
    assert.equal(document.querySelector("body > .a-toasts .a-toast.a-success")?.textContent, "Guardado");
  } finally {
    await GlobalRegistrator.unregister();
  }
});

test("icon: a known name, only used icons in the app, accessible", async () => {
  assert.deepEqual(types('page P {\n  icon "check" size=16 success\n  icon "trash" label="Delete"\n}'), []);
  const [d] = check(parse('page P {\n  icon "chek"\n}', "t"));
  assert.deepEqual([d.type, d.fixes?.[0]], ["UNKNOWN_ELEMENT", "check"]);
  assert.deepEqual(types('page P {\n  state n = "x"\n  icon n\n}'), ["TYPE_MISMATCH"]);
  const r = compile([{ file: "app.art", src: 'page P {\n  icon "check" success\n  icon "trash" label="Delete"\n}\n' }]);
  assert.match(r.js!, /M20 6 9 17l-5-5/, "the check icon's path is in the app");
  assert.doesNotMatch(r.js!, /lucide|circle-help/, "unused icons aren't");
  const dir = mkdtempSync(join(tmpdir(), "art-icon-"));
  writeFileSync(join(dir, "app.js"), r.js!);
  copyFileSync(new URL("../runtime/runtime.js", import.meta.url), join(dir, "runtime.js"));
  GlobalRegistrator.register({ url: "http://localhost/" });
  try {
    document.body.innerHTML = '<div id="app"></div>';
    const app = await import(pathToFileURL(join(dir, "app.js")).href);
    app.start(document.getElementById("app"));
    const [check, trash] = [...document.querySelectorAll(".a-icon")];
    assert.ok(check.classList.contains("a-success") && check.querySelector("svg[aria-hidden=true] path"));
    assert.equal(trash.getAttribute("aria-label"), "Delete");
  } finally {
    await GlobalRegistrator.unregister();
  }
});

test("setTheme/theme: dark, light or auto, remembered in the browser", async () => {
  const src = 'page P {\n  text `mode: ${theme()}` id="mode"\n  button "dark" -> setTheme("dark")\n  button "auto" -> setTheme("auto")\n}\n';
  assert.deepEqual(types(src), []);
  const r = compile([{ file: "app.art", src }]);
  const dir = mkdtempSync(join(tmpdir(), "art-theme-"));
  writeFileSync(join(dir, "app.js"), r.js!);
  copyFileSync(new URL("../runtime/runtime.js", import.meta.url), join(dir, "runtime.js"));
  GlobalRegistrator.register({ url: "http://localhost/" });
  try {
    document.body.innerHTML = '<div id="app"></div>';
    const app = await import(pathToFileURL(join(dir, "app.js")).href);
    app.start(document.getElementById("app"));
    const click = (l: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === l)!.click();
    assert.equal(document.getElementById("mode")!.textContent, "mode: auto");
    click("dark");
    assert.equal(document.documentElement.dataset.theme, "dark");
    assert.equal(document.getElementById("mode")!.textContent, "mode: dark");
    assert.equal(localStorage.getItem("art-theme"), "dark");
    click("auto");
    assert.equal(document.documentElement.dataset.theme, undefined);
  } finally {
    await GlobalRegistrator.unregister();
  }
});
