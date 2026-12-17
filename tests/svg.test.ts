// SVG drawings: `svg` and its parts are elements like any other, with their own attributes.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { analyze, check } from "../src/checker.ts";
import { compile } from "../src/compile.ts";
import { parse } from "../src/parser.ts";
import { printProgram } from "../src/printer.ts";
import { runTests } from "../src/testing.ts";

const types = (src: string) => check(parse(src, "t.art")).map((d) => d.type);
const warns = (src: string) => analyze(parse(src, "t.art")).warnings.map((d) => d.type);
const SVG_NS = "http://www.w3.org/2000/svg";

const APP = `page Home {
  state seats = [{ id: 1, x: 10, taken: false }, { id: 2, x: 40, taken: true }]
  state picked = 0
  state wide = false

  svg viewBox="0 0 100 60" width=\`\${wide ? 400 : 200}\` aria-label="Plano" {
    defs {
      linearGradient id="grass" x1=0 x2=0 y1=0 y2=1 {
        stop offset="0" stop-color="#2f8f4e"
        stop offset="1" stop-color="#1d5e33"
      }
    }
    rect x=0 y=0 width=100 height=60 fill="url(#grass)" rx=4
    image href="/logo.png" x=2 y=2 width=10 height=10
    for s in seats {
      g aria-label=\`Butaca \${s.id}\` class="seat" on:click=(picked = s.id) {
        circle cx=s.x cy=30 r=8 fill=(s.taken ? "#c33" : "#eee") stroke-width=2
      }
    }
    if picked > 0 {
      text \`Elegiste \${picked}\` x=50 y=55 text-anchor="middle" id="pick"
    }
    g aria-pressed=wide -> wide = !wide {
      title "Agrandar"
      path d="M90 5 L95 5 L95 10"
    }
  }
}
`;

test("svg: the drawing and its parts are SVG elements, with live attributes and clickable parts", async () => {
  const r = compile([{ file: "app.art", src: APP }]);
  assert.deepEqual(r.diagnostics, []);
  const dir = mkdtempSync(join(tmpdir(), "art-svg-"));
  writeFileSync(join(dir, "app.js"), r.js!);
  copyFileSync(new URL("../runtime/runtime.js", import.meta.url), join(dir, "runtime.js"));
  GlobalRegistrator.register({ url: "http://localhost/" });
  try {
    document.body.innerHTML = '<div id="app"></div>';
    const app = await import(pathToFileURL(join(dir, "app.js")).href);
    app.start(document.getElementById("app"));
    await new Promise((ok) => setTimeout(ok, 10));
    const svg = document.querySelector("svg")!;
    assert.equal(svg.namespaceURI, SVG_NS);
    assert.equal(svg.getAttribute("viewBox"), "0 0 100 60");
    assert.equal(svg.getAttribute("width"), "200");
    for (const tag of ["rect", "circle", "linearGradient", "stop", "path", "title", "image"])
      assert.equal(svg.querySelector(tag)?.namespaceURI, SVG_NS, tag);
    assert.equal(svg.querySelector("stop")!.getAttribute("stop-color"), "#2f8f4e", "dashed names are kept");
    assert.equal(svg.querySelector("image")!.getAttribute("href"), "/logo.png");
    assert.equal(svg.querySelectorAll("circle").length, 2, "for repeats parts");
    assert.equal(svg.querySelectorAll("circle")[1].getAttribute("fill"), "#c33");
    assert.equal(svg.querySelector("#pick"), null);

    // on:click on a part, `text` inside a drawing is SVG text
    const seat = svg.querySelectorAll<SVGGElement>("g.seat")[1];
    seat.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const pick = svg.querySelector("#pick")!;
    assert.equal(pick.namespaceURI, SVG_NS);
    assert.equal(pick.tagName, "text");
    assert.equal(pick.textContent, "Elegiste 2");
    assert.equal(pick.getAttribute("text-anchor"), "middle");

    // `->` makes a part a button: focusable, with a role, and Enter presses it
    const zoom = [...svg.querySelectorAll("g")].find((g) => g.querySelector("title"))!;
    assert.equal(zoom.getAttribute("role"), "button");
    assert.equal(zoom.getAttribute("tabindex"), "0");
    assert.equal(zoom.getAttribute("aria-pressed"), "false", "ARIA states are written out");
    zoom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise((ok) => setTimeout(ok, 0));
    assert.equal(svg.getAttribute("width"), "400");
    assert.equal(zoom.getAttribute("aria-pressed"), "true");
  } finally {
    await GlobalRegistrator.unregister();
  }
});

test("svg: checker", () => {
  const page = (body: string) => `page P {\n  state n = 1\n${body}\n}`;
  assert.deepEqual(types(page('  svg viewBox="0 0 10 10" aria-label="x" {\n    rect width=n height=n fill="red"\n  }')), []);
  assert.deepEqual(types(page('  svg aria-label="x" {\n    button "no"\n  }')), ["HTML_IN_SVG"]);
  assert.deepEqual(types(page('  svg aria-label="x" {\n    rect "no"\n  }')), ["NO_CONTENT"]);
  assert.deepEqual(warns(page('  svg aria-label="x" {\n    circle r=4 -> n++\n  }')), ["SVG_UNNAMED"]);
  assert.deepEqual(warns(page('  svg aria-label="x" {\n    circle r=4 aria-label="Uno" -> n++\n    g on:click=(n++) {\n      title "Dos"\n    }\n  }')), []);
  assert.deepEqual(types(page('  svg aria-label="x" {\n    rect width=4 sm:width=8\n  }')), ["UNKNOWN_PROP"]);
  assert.deepEqual(types(page('  svg aria-label="x" {\n    rect width=4 animate="fade"\n  }')), ["UNKNOWN_PROP"]);
  assert.deepEqual(types(page('  text "plain text outside a drawing"')), [], "text outside svg is still the HTML element");
  assert.deepEqual(types(page('  image "/a.png" alt="A"\n  svg aria-label="x" {\n    image href="/a.png" width=4 height=4\n  }')), [], "image is HTML outside a drawing and SVG inside");
});

test("svg: fmt keeps a drawing as written", () => {
  assert.equal(printProgram(parse(APP, "app.art")), APP);
});

test("svg: prerendered HTML keeps the attributes' case", () => {
  const dir = mkdtempSync(join(tmpdir(), "art-svg-pre-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "app.art"), APP.replace("page Home {", 'page Home "/" {'));
  writeFileSync(join(dir, "package.json"), '{"name":"svg-pre","type":"module"}');
  execFileSync(process.execPath, ["src/cli.ts", "build", dir, "--prerender"], { stdio: "pipe" });
  const html = readFileSync(join(dir, "dist", "index.html"), "utf8");
  assert.match(html, /<svg[^>]* viewBox="0 0 100 60"/);
  assert.match(html, /<linearGradient id="grass"/);
  assert.match(html, /<stop offset="0" stop-color="#2f8f4e"/);
});

test("svg: art test clicks a drawing's part by its name", async () => {
  const src = `page P "/" {
  state n = 0

  svg viewBox="0 0 10 10" aria-label="Cancha" {
    circle cx=5 cy=5 r=4 aria-label="Pelota" -> n++
  }
  text \`n=\${n}\`
}

test "click a part" {
  open "/"
  click "Pelota"
  click "Pelota"
  see "n=2"
}
`;
  const r = await runTests([{ file: "app.art", src }]);
  assert.ok(!("diagnostics" in r), JSON.stringify(r));
  assert.deepEqual((r as any[]).map((t) => [t.ok, t.error ?? ""]), [[true, ""]]);
});
