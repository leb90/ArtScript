#!/usr/bin/env node
// ArtScript CLI: `art <command>`. Short output; machine-readable with --ai.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { analyze } from "./checker.ts";
import { compile, parseProject, type Source } from "./compile.ts";
import { defaultLang, htmlShell, serverEntry, vercelEntry, type ServerSchema } from "./codegen.ts";
import { resolveLikeBundler } from "./server-modules.ts";
import { declContexts, projectMap } from "./context.ts";
import { diag, formatAI, formatHuman, type Diagnostic } from "./errors.ts";
import { isLocal, moduleFiles, specifier } from "./modules.ts";
import { parse } from "./parser.ts";
import { applyPatch } from "./patch.ts";
// @ts-ignore: the runtime is plain JavaScript
import { CSS } from "../runtime/runtime.js";
// @ts-ignore: runtime is plain JS
import { TYPES } from "../runtime/mime.js";
import { printProgram } from "./printer.ts";
import { WINDOWS, eolOf, sitePath, sortPaths, toSlashes } from "./portable.ts";
import { liftAtRules } from "./css.ts";
import { staleInstructions, upgradeInstructions } from "./upgrade.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RUNTIME = join(ROOT, "runtime", "runtime.js");
const DEVTOOLS = join(ROOT, "runtime", "devtools.js");
const DEMO = join(ROOT, "runtime", "demo.js");
const OUT = resolve("/out"); // where esbuild says the bundle's files go (they're kept in memory); on Windows, C:\out
const SERVER_RUNTIME = join(ROOT, "runtime", "server.js");
const SSR_RUNTIME = join(ROOT, "runtime", "ssr.js");
// dist/Dockerfile for apps with a server: Node only (server.js is self-contained), data on a volume.
const DOCKERFILE = `FROM node:24-alpine
WORKDIR /app
COPY . .
ENV NODE_ENV=production PORT=3000 ART_DATA_DIR=/data
VOLUME /data
EXPOSE 3000
HEALTHCHECK CMD wget -qO- http://localhost:3000/api/_health || exit 1
CMD ["node", "server.js"]
`;
const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

const HELP = `art ${PKG.version} — the ArtScript compiler

  art init <name> [--template t]                   create a new project
  art dev [path] [--port 3000]      dev server with live reload and dev tools (Alt+A in the page)
  art build [path] [--out dist] [--sourcemap] [--base /sub] [--prerender [--site url]] [--demo] [--vercel]
                                    build for production (prerender: HTML per route; site: sitemap.xml;
                                    vercel: .vercel/output, the data in Postgres with DATABASE_URL)
  art check [path] [--ai]           typecheck; --ai = one JSON line per error
  art upgrade [path]                refresh the agent instructions (specs, AGENTS.md, skill, Cursor rule)
                                    after updating @artscript/core
  art fmt [path...] [--write]       canonical format of the files or folders given (without --write
                                    it only prints: one file as is, several each under its name)
  art patch [file|-] [--dir path] [--dry-run] [--ai]
                                    apply structured edits (reads stdin without a file)
  art add <Component...>            add official components as source: DataTable, Pagination,
                                    ConfirmButton, SearchBox, Stat, EmptyState
  art test [path] [--grep text] [--api url [--reset /path]]
                                    run the project's test "..." { } blocks (needs happy-dom);
                                    --grep: only those whose name has the text (any case),
                                    --api: against the app's own server, --reset: POSTed before each test
  art lsp                           language server (stdio): live errors, formatting, completion
  art mcp [--dir path]               MCP server (stdio) with art_spec, art_check, art_context, art_patch
  art context [Name...] [--dir path] [--budget N]
                                    compact context for AI (without a name: project map)
  art ast <file>                    AST as JSON
  art bench                         benchmarks (only inside the ArtScript repo)

  [path] defaults to ./src if it exists, otherwise the current directory.
  art <command> --help              that command's usage
`;

// The lines of HELP about one command (its line and the ones under it), or null.
function usage(name: string): string | null {
  const lines = HELP.split("\n");
  const at = lines.findIndex((l) => l === `  art ${name}` || l.startsWith(`  art ${name} `));
  if (at < 0) return null;
  const end = lines.findIndex((l, i) => i > at && !/^ {20,}\S/.test(l));
  return lines.slice(at, end < 0 ? undefined : end).join("\n");
}

// ---------- arguments ----------
const argv = process.argv.slice(2);
const cmd = argv[0];
const flags = new Map<string, string | true>();
const pos: string[] = [];
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith("--")) {
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--") && ["--out", "--port", "--dir", "--budget", "--template", "--site", "--base", "--api", "--reset", "--grep"].includes(a)) { flags.set(a, next); i++; }
    else flags.set(a, true);
  } else pos.push(a);
}
const flag = (name: string) => flags.get(name);
// A flag that is a path of the site (--base /shop), as it was typed (see sitePath).
const pathFlag = (name: string): string | undefined => {
  const v = flag(name);
  if (typeof v !== "string") return undefined;
  return sitePath(v) ?? die(`${name}: this terminal turned the path into ${v}. ${name === "--base" ? "Write it without the first slash: --base shop" : "Run it with MSYS_NO_PATHCONV=1 (Git Bash) or MSYS2_ARG_CONV_EXCL='*' (MSYS2)"}`);
};

// ---------- utilities ----------
function findFiles(dir: string, ext: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "dist") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...findFiles(p, ext));
    else if (extname(e.name) === ext) out.push(p);
  }
  return sortPaths(out);
}

// The .css files of an app: every one in the folder of its .art files (`src/` and below) and the
// ones at the project root. Without a `src/`, the whole project except public/ and the native
// projects that hold copies of the build (Capacitor's ios/ and android/).
function projectCss(target: string): string[] {
  const root = projectRoot(target);
  const dir = isDir(target) ? resolve(target) : dirname(resolve(target));
  const sources = dir === resolve(root) && isDir(join(root, "src")) ? resolve(root, "src") : dir;
  if (sources !== resolve(root)) {
    const top = readdirSync(root, { withFileTypes: true }).filter((e) => e.isFile() && extname(e.name) === ".css").map((e) => join(root, e.name));
    return [...sortPaths(top), ...findFiles(sources, ".css")];
  }
  const skip = new Set(["public", "ios", "android"]);
  return findFiles(root, ".css").filter((f) => !skip.has(relative(root, f).split(/[\\/]/)[0]));
}

function findArt(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "dist") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...findArt(p));
    else if (extname(e.name) === ".art") out.push(p);
  }
  return sortPaths(out);
}

// Project convention: code lives in ./src; if missing, in the current directory.
const defaultTarget = () => (existsSync("src") && statSync("src").isDirectory() ? "src" : ".");
const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();
// Project root: the parent of `src/`, or the given directory.
// `art build --vercel`: Vercel's Build Output API (version 3) in <project>/.vercel/output. The built
// files go to Vercel's CDN as they are; one function answers the rest: the apis, the pages (rendered
// with their data) and /api/_jobs, which Vercel Cron calls when the app has `server job`s.
function vercelOutput(root: string, outDir: string, fnCode: string, schema: ServerSchema): string {
  const out = join(root, ".vercel", "output");
  rmSync(out, { recursive: true, force: true });
  const fn = join(out, "functions", "app.func");
  const put = (from: string, to: string) => { mkdirSync(dirname(to), { recursive: true }); copyFileSync(from, to); };
  const walk = (rel: string) => {
    for (const name of readdirSync(join(outDir, rel))) {
      const r = rel ? join(rel, name) : name;
      const from = join(outDir, r);
      if (!rel && ["server.js", "Dockerfile", ".dockerignore"].includes(name)) continue;
      if (!rel && name === "data" && existsSync(join(from, "art.db"))) continue; // a local run's data
      if (statSync(from).isDirectory()) { walk(r); continue; }
      // Pages are the function's (rendered with their data); it also needs the app to render them.
      if (extname(name) !== ".html") put(from, join(out, "static", r));
      if ([".html", ".js", ".mjs"].includes(extname(name))) put(from, join(fn, r));
    }
  };
  walk("");
  mkdirSync(join(out, "static"), { recursive: true });
  writeFileSync(join(fn, "index.mjs"), fnCode);
  // The app is an ES module in a .js file: without this, Vercel's Node loads it as CommonJS and the
  // pages can't be rendered on the server (a project's own package.json isn't deployed).
  writeFileSync(join(fn, "package.json"), '{ "type": "module" }\n');
  writeFileSync(join(fn, ".vc-config.json"), JSON.stringify({ runtime: "nodejs24.x", handler: "index.mjs", launcherType: "Nodejs", shouldAddHelpers: false, supportsResponseStreaming: true }, null, 2) + "\n");
  const every = Object.values(schema.jobs ?? {});
  const crons = every.length ? [{ path: "/api/_jobs", schedule: cronFor(Math.min(...every)) }] : [];
  writeFileSync(join(out, "config.json"), JSON.stringify({ version: 3, routes: [{ handle: "filesystem" }, { src: "/(.*)", dest: "/app" }], ...(crons.length ? { crons } : {}) }, null, 2) + "\n");
  if (crons.length && crons[0].schedule !== "0 0 * * *") console.log(`  cron ${crons[0].schedule}: Vercel's Hobby plan runs cron jobs at most once a day`);
  return out;
}

// The schedule of Vercel Cron for the shortest `server job` interval; each call runs the jobs due.
function cronFor(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `*/${min} * * * *`;
  const h = Math.round(min / 60);
  return h < 24 ? `0 */${h} * * *` : "0 0 * * *";
}

function projectRoot(target: string): string {
  const dir = isDir(target) ? target : dirname(target);
  return basename(resolve(dir)) === "src" ? dirname(dir) : dir;
}

function sources(target: string): Source[] {
  if (!existsSync(target)) die(`not found: ${target}`);
  const files = isDir(target) ? findArt(target) : [target];
  if (!files.length) die(`no .art files in ${target}`);
  return files.map((f) => {
    const rel = relative(process.cwd(), f);
    return { file: toSlashes(rel && !rel.startsWith("..") ? rel : f), src: readFileSync(f, "utf8") };
  });
}

function die(msg: string): never {
  console.error(msg);
  process.exit(1);
}

function report(diags: Diagnostic[], ai: boolean) {
  for (const d of diags) console.log(ai ? formatAI(d) : formatHuman(d));
}

const kb = (n: number) => (n / 1024).toFixed(2) + " KB";

function sizes(files: Record<string, string>): string {
  const rows = Object.entries(files).map(([name, s]) => {
    const b = Buffer.from(s);
    return [name, b.length, gzipSync(b).length, brotliCompressSync(b).length] as const;
  });
  const total = rows.reduce<[number, number, number]>((a, r) => [a[0] + r[1], a[1] + r[2], a[2] + r[3]], [0, 0, 0]);
  const w = Math.max(12, ...rows.map((r) => r[0].length));
  const line = (n: string, r: number, g: number, br: number) => `  ${n.padEnd(w)} ${kb(r).padStart(10)} ${kb(g).padStart(10)} ${kb(br).padStart(10)}`;
  const header = `  ${"file".padEnd(w)} ${"raw".padStart(10)} ${"gzip".padStart(10)} ${"brotli".padStart(10)}`;
  return [header, ...rows.map((r) => line(...r)), line("total", ...total)].join("\n");
}

// Compiles in memory: { "index.html", "app.js" } or the diagnostics. app.js is one bundle with the
// runtime and every `use` module (npm packages resolve from the project's node_modules).
// With apis, `server` is the schema for the server runtime.
// `dev` (art dev): the bundle includes the dev tools panel.
let shellHead = ""; // <head> tags every page of the project gets (the favicon, head.html)
let shellLang = "en"; // the language of the HTML shell (see defaultLang)
// `demo` (art build --demo): the api, accounts and server fns are bundled in and run in the browser
// (runtime/demo.js), so a full-stack app is published as static files.
// `deps`: the files it read besides the .art sources (`art dev` rebuilds when one changes): the
// local `use` modules and what they import, wherever they are, and the .css files and head.html.
async function buildFiles(target: string, minify: boolean, maps: "inline" | "linked" | false = minify ? false : "inline", base = "/", dev = false, demo = false, slash = false): Promise<({ files: Record<string, string>; server: ServerSchema | null } | { diagnostics: Diagnostic[] }) & { deps: string[] }> {
  const r = compile(sources(target), { dev });
  const deps = new Set<string>([...projectCss(target), join(projectRoot(target), "head.html")].map((f) => resolve(f)));
  // The local modules the checker read (known also when the build stops at an error).
  for (const d of r.program.decls) if (d.kind === "Use" && isLocal(d.source)) for (const f of moduleFiles(d.source, d.loc.file) ?? [specifier(d.source, d.loc.file)]) deps.add(resolve(f));
  const local = (files: (string | undefined)[]) => { for (const f of files) if (f && !/^(<|\(disabled\):)/.test(f) && !/(^|[\\/])node_modules[\\/]/.test(f)) deps.add(resolve(f)); };
  if (!r.js) return { diagnostics: r.diagnostics, deps: [...deps] };
  const esbuild = await import("esbuild");
  let demoEntry = "", demoFile = "";
  if (demo && r.server) {
    // Next to the project, so the `use` imports of server fns resolve as they do in `art dev`.
    const { fns, ...schema } = r.server;
    demoFile = resolve(projectRoot(target), ".art", `demo-fns-${Date.now()}.mjs`);
    mkdirSync(dirname(demoFile), { recursive: true });
    writeFileSync(demoFile, fns);
    demoEntry = `import { installDemo as $installDemo } from ${JSON.stringify(DEMO)};\nimport { fns as $demoFns, jobs as $demoJobs } from ${JSON.stringify(demoFile)};\n$installDemo(${JSON.stringify(schema)}, $demoFns, $demoJobs, ${JSON.stringify(base.replace(/\/+$/, ""))});\n`;
    r.server = null;
  }
  try {
    const out = await esbuild.build({
      // The bundle starts the app itself, so index.html has no inline script (a strict CSP works).
      // The .art source map goes in as an input map, so esbuild's map points back to the .art files.
      stdin: { contents: demoEntry + r.js.replace('"./runtime.js"', JSON.stringify(RUNTIME)).replace('"./devtools.js"', JSON.stringify(DEVTOOLS)) + `\nif (!globalThis.__artSSR) start(undefined, ${JSON.stringify(base)}${slash ? ", true" : ""});\n` + (maps && r.map ? `//# sourceMappingURL=data:application/json;base64,${Buffer.from(r.map).toString("base64")}\n` : ""), resolveDir: resolve(projectRoot(target)), loader: "js", sourcefile: "app.art.js" },
      // `import()` in a `use` module becomes its own chunk, loaded only when it runs.
      bundle: true, format: "esm", platform: "browser", write: false, minify, logLevel: "silent", sourcemap: maps || false,
      splitting: true, outdir: OUT, entryNames: "app", chunkNames: "chunks/[name]-[hash]", metafile: true,
      define: { "process.env.NODE_ENV": minify ? '"production"' : '"development"' },
    });
    local(Object.keys(out.metafile.inputs));
    // app.css: the runtime's styles (in their cascade layer, so what follows always wins) and every
    // .css file of the project (outside dist/public). A file, not inline styles: a strict CSP works.
    const root = projectRoot(target);
    // `@import` (fonts) and `@charset` must come before any rule: they're lifted to the top.
    const heads: string[] = [];
    const body = projectCss(target).map((f) => {
      const lifted = liftAtRules(readFileSync(f, "utf8"));
      heads.push(...lifted.heads);
      return `/* ${toSlashes(relative(root, f))} */\n${lifted.rest}`;
    });
    const rest = [`@layer art{${CSS}}`, ...body].join("\n");
    // A favicon in public/ is linked from every page.
    const icon = ["favicon.svg", "favicon.png", "favicon.ico"].find((f) => existsSync(join(root, "public", f)));
    shellHead = (icon ? `<link rel="icon" href="${base}${icon}">` : "") + (existsSync(join(root, "public", "apple-touch-icon.png")) ? `<link rel="apple-touch-icon" href="${base}apple-touch-icon.png">` : "");
    // head.html at the project root: written as is into every page's <head> (a site verification tag,
    // a font preload, theme-color...).
    const headFile = join(root, "head.html");
    if (existsSync(headFile)) shellHead += readFileSync(headFile, "utf8").trim();
    shellLang = defaultLang(r.program);
    const files: Record<string, string> = { "index.html": htmlShell("ArtScript", shellHead, "", true, base, shellLang) };
    for (const f of out.outputFiles) files[toSlashes(relative(OUT, f.path))] = f.text;
    // Minified in a production build (comments and spaces out; the cascade layer and order stay). The
    // lifted @charset/@import lines stay first and as written.
    const body2 = minify ? (await esbuild.transform(rest, { loader: "css", minify: true, logLevel: "silent" })).code.trim() : rest;
    const charset = heads.find((h) => /^@charset/i.test(h)); // only valid as the file's first line
    files["app.css"] = [...(charset ? [charset] : []), ...heads.filter((h) => !/^@charset/i.test(h)), body2].join("\n");
    if (demoFile) rmSync(demoFile, { force: true });
    return { files, server: r.server, deps: [...deps] };
  } catch (e: any) {
    if (demoFile) rmSync(demoFile, { force: true });
    const loc = { file: target, line: 1, col: 1 };
    local((e.errors ?? []).map((x: any) => x.location?.file)); // a module with an error: its fix rebuilds
    return { diagnostics: (e.errors ?? [{ text: String(e) }]).map((x: any) => ({ code: "E1050", type: "UNKNOWN_MODULE", msg: x.text, loc })), deps: [...deps] };
  }
}

// The editor extension (file icons, highlighting, live errors): offered once a project is created,
// to each editor found on the PATH, when someone is at the terminal; otherwise just mentioned.
const EXTENSION = "LeandroBisceglie.artscript";
async function offerExtension() {
  const found = ["code", "cursor"].filter((bin) => spawnSync(WINDOWS ? "where" : "which", [bin], { stdio: "ignore" }).status === 0);
  const names: Record<string, string> = { code: "VS Code", cursor: "Cursor" };
  // On Windows the editors' commands are .cmd files, which only a shell runs (and it takes one line).
  const run = (bin: string, args: string[]) => (WINDOWS ? spawnSync([bin, ...args].join(" "), { encoding: "utf8", shell: true }) : spawnSync(bin, args, { encoding: "utf8" }));
  const installed = (bin: string) => String(run(bin, ["--list-extensions"]).stdout ?? "").toLowerCase().includes(EXTENSION.toLowerCase());
  const todo = found.filter((bin) => !installed(bin));
  if (!todo.length) return;
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.log(`Editor: the ArtScript extension gives .art files their icon, highlighting and live errors:\n  ${todo.map((bin) => `${bin} --install-extension ${EXTENSION}`).join("\n  ")}\n`);
    return;
  }
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    let answer: string;
    try { answer = (await rl.question(`Install the ArtScript extension for ${todo.map((b) => names[b]).join(" and ")} (icons, highlighting, live errors)? [Y/n] `)).trim().toLowerCase(); } catch { return; } // Ctrl+C / Ctrl+D: no
    if (answer && answer !== "y" && answer !== "yes") return;
    for (const bin of todo) {
      const r = run(bin, ["--install-extension", EXTENSION]);
      console.log(r.status === 0 ? `  ${names[bin]}: installed` : `  ${names[bin]}: couldn't install; run \`${bin} --install-extension ${EXTENSION}\``);
    }
  } finally { rl.close(); }
}

// The agent instructions in the project are older than this package (see src/upgrade.ts).
function instructionsWarning(dir: string): Diagnostic[] {
  const stale = staleInstructions(dir);
  if (!stale.length) return [];
  return [diag("INSTRUCTIONS_OUTDATED", `the agent instructions in ${stale.join(", ")} are older than @artscript/core ${PKG.version}`, { file: toSlashes(relative(process.cwd(), join(dir, stale[0])) || stale[0]), line: 1, col: 1 }, {
    severity: "warning", expected: `the instructions of @artscript/core ${PKG.version}`, actual: stale.join(", "), fixes: ["npx art upgrade"],
  })];
}

// An app with a server (`api`, `auth`, `server fn`) is served with a Content-Security-Policy that
// only allows its own origin for requests (connect-src) and stylesheets (style-src). What breaks
// that only shows in the browser's console; `art check` says it first.
function cspWarnings(target: string, program: ReturnType<typeof parseProject>["program"]): Diagnostic[] {
  if (!program.decls.some((d) => d.kind === "Api" || d.kind === "Auth" || d.kind === "ServerFn")) return [];
  if (process.env.ART_CSP) return [];
  const out: Diagnostic[] = [];
  for (const s of sources(target)) {
    const re = /\bfetch\(\s*[`"'](https?:\/\/[^/`"'\s$]+)/g;
    for (let m; (m = re.exec(s.src));) {
      const line = s.src.slice(0, m.index).split("\n").length;
      out.push(diag("CSP_BLOCKS", `the server's Content-Security-Policy blocks this request to ${m[1]} (connect-src 'self')`, { file: s.file, line, col: 1 }, { severity: "warning", expr: m[1], fixes: ["call the service from a `server fn`", `or set ART_CSP with connect-src 'self' ${m[1]}`] }));
    }
  }
  for (const f of projectCss(target)) {
    const css = readFileSync(f, "utf8");
    const re = /@import\s+(?:url\()?\s*["']?(https?:\/\/[^/"')\s]+)/g;
    for (let m; (m = re.exec(css));) {
      const line = css.slice(0, m.index).split("\n").length;
      out.push(diag("CSP_BLOCKS", `the server's Content-Security-Policy blocks this stylesheet from ${m[1]} (style-src 'self')`, { file: toSlashes(f), line, col: 1 }, { severity: "warning", expr: m[1], fixes: ["self-host the fonts: put the .woff2 files in public/fonts and an @font-face in your .css", `or set ART_CSP with style-src 'self' ${m[1]}`] }));
    }
  }
  return out;
}

// The pixel size of a PNG, JPEG or GIF file, or null.
function imageSize(file: string): { width: number; height: number } | null {
  if (!existsSync(file)) return null;
  const b = readFileSync(file);
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length > 10 && b.toString("ascii", 0, 3) === "GIF") return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1], len = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      i += 2 + len;
    }
  }
  return null;
}

// ---------- commands ----------
// `art <command> --help` (or -h) prints that command's usage and does nothing else.
if (cmd && argv.slice(1).some((a) => a === "--help" || a === "-h")) {
  console.log(usage(cmd) ?? HELP);
  process.exit(0);
}

switch (cmd) {
  case "init": {
    const name = pos[0];
    if (!name) die("usage: art init <name>");
    if (existsSync(name) && readdirSync(name).length) die(`'${name}' already exists and isn't empty`);
    const tpl = join(ROOT, "templates", "default");
    cpSync(tpl, name, { recursive: true });
    // npm doesn't publish files named .gitignore, so the template stores it as `gitignore`.
    renameSync(join(name, "gitignore"), join(name, ".gitignore"));
    cpSync(join(ROOT, "docs", "SPEC.md"), join(name, "ARTSCRIPT.md"));
    cpSync(join(ROOT, "docs", "SPEC-CORE.md"), join(name, "ARTSCRIPT-CORE.md"));
    cpSync(join(ROOT, "docs", "SPEC-EDIT.md"), join(name, "ARTSCRIPT-EDIT.md"));
    // --template blog|notes|catalog|todo|users: start from a working app instead of the blank page.
    const template = flag("--template") as string | undefined;
    if (template) {
      const starter = join(ROOT, "templates", "starters", `${template}.art`);
      if (!existsSync(starter)) die(`unknown template '${template}'. Available: ${readdirSync(join(ROOT, "templates", "starters")).map((f) => f.replace(".art", "")).join(", ")}`);
      cpSync(starter, join(name, "src", "app.art"));
    }
    // Until it's published on npm, the project uses this local copy of ArtScript.
    const local = !ROOT.split(/[\\/]/).includes("node_modules");
    const pkgPath = join(name, "package.json");
    const pkg = readFileSync(pkgPath, "utf8")
      .replace("__NAME__", basename(resolve(name)).toLowerCase().replace(/[^a-z0-9-]/g, "-"))
      .replace("__ARTSCRIPT__", local ? `file:${toSlashes(ROOT)}` : `^${PKG.version}`);
    writeFileSync(pkgPath, pkg);
    console.log(`project created in ${name}/\n\n  cd ${name}\n  npm install\n  npm run dev\n`);
    await offerExtension();
    break;
  }

  case "build": {
    const target = pos[0] ?? defaultTarget();
    const outDir = (flag("--out") as string) ?? join(projectRoot(target), "dist");
    // --base /sub: the app is served under that path (GitHub Pages project sites, a proxy prefix).
    // Without it, the path of --site is the base (`--site https://me.github.io/shop` → /shop/).
    const siteBase = (() => { try { return new URL(String(flag("--site") ?? "")).pathname; } catch { return ""; } })();
    const base = `/${(pathFlag("--base") ?? siteBase).replace(/^\/+|\/+$/g, "")}/`.replace("//", "/");
    const demo = flags.has("--demo");
    const vercel = flags.has("--vercel");
    if (vercel && demo) { console.error("--vercel and --demo don't go together: --demo runs the backend in the browser"); process.exit(1); }
    // --prerender: links to the app's pages end in `/`, the address of the files it writes.
    const r = await buildFiles(target, true, flags.has("--sourcemap") ? "linked" : false, base, false, demo, flags.has("--prerender"));
    if ("diagnostics" in r) { report(r.diagnostics, false); process.exit(1); }
    mkdirSync(outDir, { recursive: true });
    for (const [f, s] of Object.entries(r.files)) {
      mkdirSync(dirname(join(outDir, f)), { recursive: true });
      writeFileSync(join(outDir, f), s);
    }
    // --prerender: an HTML file per static route with its content (visible without JS, indexable).
    if (flags.has("--prerender")) {
      const { prerender } = await import(pathToFileURL(SSR_RUNTIME).href);
      const program = parseProject(sources(target)).program;
      const paths = program.decls.flatMap((d) => (d.kind === "Component" && d.page && !/[:*]/.test(d.path ?? "") ? [d.path ?? "/" + d.name.toLowerCase()] : []));
      // Routes that aren't prerendered (`/posts/:id`) are served this empty shell, not the home page.
      writeFileSync(join(outDir, "_app.html"), r.files["index.html"]);
      // --site https://example.com: sitemap.xml with those routes, robots.txt pointing to it, and
      // an absolute og:image (crawlers need the full URL).
      const site = (flag("--site") as string | undefined)?.replace(/\/+$/, "");
      // A page is written as <path>/index.html, which static hosts serve at <path>/ (and redirect
      // <path> there): the canonical address, the sitemap and og:url use that form, so no crawler
      // is sent through a redirect.
      const urlOf = (path: string) => `${site}${path === "/" ? "/" : path.replace(/\/?$/, "/")}`;
      const render = async (path: string, indexed = true) => {
        const page = await prerender(pathToFileURL(join(outDir, "app.js")).href, base.slice(0, -1) + path);
        // The image path already carries the base (`/sub/og.png`), and so does --site (`https://x.io/sub`).
        let head = site ? page.head.replace(/(property="og:image" content=")(\/[^"]*)/, (_m: string, attr: string, p: string) => `${attr}${site}${p.startsWith(base) ? "/" + p.slice(base.length) : p}`) : page.head;
        // og:image:width/height, read from the image in public/ (PNG, JPEG, GIF), for link previews.
        const img = /property="og:image" content="(\/[^"]*)"/.exec(page.head)?.[1];
        if (img && !/property="og:image:width"/.test(head)) {
          const size = imageSize(join(projectRoot(target), "public", img.startsWith(base) ? img.slice(base.length) : img.slice(1)));
          if (size) head += `<meta property="og:image:width" content="${size.width}"><meta property="og:image:height" content="${size.height}">`;
        }
        if (site && indexed) {
          const url = urlOf(path).replace(/"/g, "%22");
          const card = /property="og:image"/.test(head) ? "summary_large_image" : "summary";
          head += `<link rel="canonical" href="${url}"><meta property="og:url" content="${url}"><meta property="og:type" content="website">`;
          if (!/name="twitter:card"/.test(head)) head += `<meta name="twitter:card" content="${card}">`;
        }
        return htmlShell(page.title || "ArtScript", shellHead + head, page.html, true, base, page.lang || shellLang, page.theme);
      };
      for (const path of paths) {
        const file = path === "/" ? join(outDir, "index.html") : join(outDir, path, "index.html");
        mkdirSync(dirname(file), { recursive: true });
        const html = await render(path);
        writeFileSync(file, html);
        r.files[toSlashes(relative(outDir, file))] = html; // the size table shows the pages as they are served
      }
      // 404.html, which static hosts serve for unknown paths: the `"*"` page when there is one
      // (the app then takes over and shows the right page for routes with params).
      writeFileSync(join(outDir, "404.html"), program.decls.some((d) => d.kind === "Component" && d.path === "*") ? await render("/404", false) : r.files["index.html"]);
      console.log(`prerendered: ${paths.join(" ")}`);
      if (site) {
        const today = new Date().toISOString().slice(0, 10);
        const urls = paths.map((p) => `  <url><loc>${urlOf(p)}</loc><lastmod>${today}</lastmod></url>`).join("\n");
        writeFileSync(join(outDir, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
        writeFileSync(join(outDir, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${site}/sitemap.xml\n`);
        console.log(`sitemap: ${site}/sitemap.xml`);
      }
    }
    const pub = join(projectRoot(target), "public");
    if (isDir(pub)) cpSync(pub, outDir, { recursive: true });
    if (demo) {
      // Static hosts: unknown paths get the app (Netlify reads _redirects, others serve 404.html).
      if (!existsSync(join(outDir, "_redirects"))) writeFileSync(join(outDir, "_redirects"), `${base}* ${base}index.html 200\n`);
      if (!existsSync(join(outDir, "404.html"))) writeFileSync(join(outDir, "404.html"), r.files["index.html"]);
      console.log("demo: the api, accounts and server fns run in the visitor's browser (their data stays there); publish this folder on any static host");
    }
    console.log(`build ok → ${toSlashes(relative(process.cwd(), outDir) || outDir)}\n${sizes(r.files)}`);
    if (vercel && !r.server) console.log("\nno api or server fns: publish dist/ as static files (Vercel: Output Directory dist)");
    if (r.server) {
      // One self-contained file: the server runtime and the npm packages server fns use are bundled
      // in, so dist/ runs anywhere with Node (no node_modules). The Postgres driver too, when the
      // app has it (`npm install pg`); without it the server keeps its data in SQLite.
      const root = resolve(projectRoot(target));
      const hasPg = (() => { try { createRequire(join(root, "package.json")).resolve("pg"); return true; } catch { return false; } })();
      if (vercel && !hasPg) { console.error("\nart build --vercel: on Vercel the data goes to Postgres; install its driver first: npm install pg"); process.exit(1); }
      const esbuild = await import("esbuild");
      const bundle = async (contents: string) => (await esbuild.build({
        stdin: { contents, resolveDir: root, loader: "js" },
        bundle: true, format: "esm", platform: "node", target: "node24", write: false, logLevel: "silent",
        nodePaths: [join(root, "node_modules")],
        // pg's optional parts (a native binding, Cloudflare sockets) are never used.
        external: ["pg-native", "pg-cloudflare", "cloudflare:sockets", ...(hasPg ? [] : ["pg"])],
        banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
      })).outputFiles[0].text;
      writeFileSync(join(outDir, "server.js"), await bundle(serverEntry(r.server).replace('"./server-runtime.js"', JSON.stringify(SERVER_RUNTIME))));
      writeFileSync(join(outDir, "Dockerfile"), DOCKERFILE);
      writeFileSync(join(outDir, ".dockerignore"), "data\n");
      if (vercel) {
        const where = vercelOutput(root, outDir, await bundle(vercelEntry(r.server).replace('"./server-runtime.js"', JSON.stringify(SERVER_RUNTIME))), r.server);
        console.log(`\n  vercel: ${toSlashes(relative(process.cwd(), where) || where)}  (vercel deploy --prebuilt, or a Vercel project whose build command is this one)\n          the data goes to Postgres: DATABASE_URL (a Neon database from the Vercel Marketplace sets it)`);
      } else {
        console.log(`\n  with api: node ${toSlashes(join(relative(process.cwd(), outDir) || outDir, "server.js"))}  (data in ./data or ART_DATA_DIR; with DATABASE_URL, in Postgres)\n  docker:   docker build -t app ${toSlashes(relative(process.cwd(), outDir) || outDir)} && docker run -p 3000:3000 -v app-data:/data app`);
      }
    }
    break;
  }

  case "check": {
    const ai = flags.has("--ai");
    const src = sources(pos[0] ?? defaultTarget());
    const { program, diagnostics } = parseProject(src);
    const a = diagnostics.length ? null : analyze(program);
    const diags = a ? a.diagnostics : diagnostics;
    const warns = [...(a?.warnings ?? []), ...instructionsWarning(projectRoot(pos[0] ?? defaultTarget())), ...cspWarnings(pos[0] ?? defaultTarget(), program)];
    report([...diags, ...warns], ai);
    if (!diags.length) console.log(ai ? '{"ok":true}' : `ok: ${src.length} file(s), ${program.decls.length} declarations${warns.length ? `, ${warns.length} warning(s)` : ""}`);
    process.exit(diags.length ? 1 : 0);
  }

  case "upgrade": {
    // After updating @artscript/core: refresh the spec copies, AGENTS.md's ArtScript block, the skill
    // and the Cursor rule, so the agent reads this version's rules.
    const dir = projectRoot(pos[0] ?? defaultTarget());
    const r = upgradeInstructions(dir);
    if (!r.updated.length && !r.added.length) console.log(`agent instructions are up to date (@artscript/core ${PKG.version})`);
    else {
      console.log(`agent instructions for @artscript/core ${PKG.version}:`);
      for (const f of r.updated) console.log(`  updated ${f}${r.notes[f] ? ` (${r.notes[f]})` : ""}`);
      for (const f of r.added) console.log(`  added   ${f}`);
      for (const f of r.setAside) console.log(`  ${f}: the previous AGENTS.md, from before the managed block; copy back anything you had added (below the end marker)`);
    }
    break;
  }

  case "fmt": {
    const write = flags.has("--write");
    let failed = false;
    // Every file or folder given, each file once. Without --write, several files print each under
    // a `--- file` line, as `art patch --dry-run` shows them; one prints as is.
    const all = new Map<string, Source>();
    for (const p of pos.length ? pos : [defaultTarget()]) for (const s of sources(p)) if (!all.has(resolve(s.file))) all.set(resolve(s.file), s);
    for (const s of all.values()) {
      let out: string;
      try {
        out = printProgram(parse(s.src, s.file));
        if (write) out = eolOf(out, s.src); // the file keeps its line endings
      } catch (e: any) {
        if (!e.diagnostic) throw e;
        report([e.diagnostic], false);
        failed = true;
        continue;
      }
      if (!write) { process.stdout.write(all.size > 1 ? `--- ${s.file}\n${out}` : out); continue; }
      if (out === s.src) continue;
      writeFileSync(s.file, out);
      console.log(`formatted ${s.file}`);
    }
    process.exit(failed ? 1 : 0);
  }

  case "ast": {
    if (!pos[0]) die("usage: art ast <file.art>");
    const loc = flags.has("--loc");
    const program = parse(readFileSync(pos[0], "utf8"), pos[0]);
    console.log(JSON.stringify(program, (k, v) => (k === "loc" && !loc ? undefined : v), 1));
    break;
  }

  case "add": {
    // Copies official components (templates/components) into the project, as source to change.
    const dir = join(ROOT, "templates", "components");
    const available = readdirSync(dir).map((f) => f.replace(".art", ""));
    if (!pos.length) die(`usage: art add <Component...>. Available: ${available.join(", ")}`);
    const project = (flag("--dir") as string) ?? ".";
    const dest = isDir(join(project, "src")) ? join(project, "src") : project;
    for (const want of pos) {
      const name = available.find((n) => n.toLowerCase() === want.toLowerCase());
      if (!name) die(`unknown component '${want}'. Available: ${available.join(", ")}`);
      const to = join(dest, `${name}.art`);
      if (existsSync(to)) die(`${to} already exists`);
      cpSync(join(dir, `${name}.art`), to);
      console.log(`added ${toSlashes(relative(process.cwd(), to))}`);
    }
    break;
  }

  case "test": {
    // Runs every `test "..." { }` of the project in a simulated browser (fresh database each).
    const target = pos[0] ?? defaultTarget();
    // --grep text: only the tests whose name has it. A name where the path goes says so.
    const typed = flag("--grep");
    if (typed === true) die("usage: art test [path] --grep <text>");
    const grep = typed && (sitePath(typed) ?? typed); // --grep /login
    if (pos[0] !== undefined && !existsSync(target)) die(`not found: ${target}. To run the tests whose name has "${target}": art test --grep ${JSON.stringify(target)}`);
    const { runTests } = await import("./testing.ts");
    // --api http://localhost:8787: against the app's own server; --reset /path: POSTed before each test.
    const r = await runTests(sources(target), { api: flag("--api") as string | undefined, reset: pathFlag("--reset"), grep, public: join(projectRoot(target), "public") });
    if ("diagnostics" in r) { console.log(r.diagnostics.join("\n")); process.exit(1); }
    const ran = r.filter((t) => !t.skipped);
    if (grep !== undefined && !ran.length) die(`no test's name has ${JSON.stringify(grep)} (${r.length} test${r.length === 1 ? "" : "s"})`);
    for (const t of ran) console.log(`${t.ok ? "✓" : "✗"} ${t.name.replace(/^test /, "")}${t.ok ? "" : `\n    ${t.error}`}`);
    const failed = ran.filter((t) => !t.ok).length;
    console.log(`\n${ran.length - failed} passed, ${failed} failed${grep !== undefined ? `, ${r.length - ran.length} skipped` : ""}`);
    process.exit(failed ? 1 : 0);
  }

  case "lsp": {
    const { runLsp } = await import("./lsp.ts");
    runLsp();
    break;
  }

  case "mcp": {
    // An MCP server for agents; the workspace is the current directory (or --dir).
    const { runMcp } = await import("./mcp.ts");
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    runMcp(resolve((flag("--dir") as string) ?? "."), join(ROOT, "docs"), pkg.version);
    break;
  }

  case "patch": {
    const ai = flags.has("--ai");
    const target = (flag("--dir") as string) ?? defaultTarget();
    const text = pos[0] && pos[0] !== "-" ? readFileSync(pos[0], "utf8") : readFileSync(0, "utf8");
    const r = applyPatch(sources(target), text);
    if (r.diagnostics.length) { report(r.diagnostics, ai); process.exit(1); }
    if (flags.has("--dry-run")) {
      for (const f of r.changed) console.log(`--- ${f}\n${r.files[f]}`);
      break;
    }
    // New files from `add file.art` go next to the project's other sources.
    const base = isDir(target) ? target : dirname(target);
    for (const f of r.changed) writeFileSync(existsSync(f) || f.includes("/") ? f : join(base, f), r.files[f]);
    console.log(ai ? JSON.stringify({ ok: true, changed: r.changed }) : r.changed.length ? `ok: updated ${r.changed.join(", ")}` : "ok: no changes");
    break;
  }

  case "context": {
    const { program, diagnostics } = parseProject(sources((flag("--dir") as string) ?? defaultTarget()));
    if (diagnostics.length) { report(diagnostics, true); process.exit(1); }
    const a = analyze(program);
    const budget = flag("--budget") ? Number(flag("--budget")) : Infinity;
    if (!pos[0]) console.log(projectMap(program, a, budget));
    else {
      const out = declContexts(program, a, pos, budget);
      if (out === null) die(`'${pos.find((n) => !program.decls.some((d) => d.name === n.split("/").pop()))}' doesn't exist. Available: ${program.decls.map((d) => d.name).join(", ")}`);
      console.log(out);
    }
    break;
  }

  case "dev": {
    const target = pos[0] ?? defaultTarget();
    const pub = join(projectRoot(target), "public");
    const clients = new Set<ServerResponse>();
    // Live reload + compile error overlay in the browser.
    const client = `<script>(()=>{const s=new EventSource("/__art");s.onmessage=e=>{if(e.data==="reload")return location.reload();let o=document.getElementById("__art_err");if(!o){o=document.createElement("pre");o.id="__art_err";o.style.cssText="position:fixed;inset:0;margin:0;padding:24px;background:#1a0000ee;color:#ffb4b4;font:14px/1.5 monospace;white-space:pre-wrap;z-index:99999";document.body.appendChild(o)}o.textContent=JSON.parse(e.data)}})()</script>`;
    let files: Record<string, string> = {};
    let lastError: string | null = null;
    // Apis run in this same process; dev data lives in <project>/.art/data (or ART_DATA_DIR).
    const { createApi } = await import(pathToFileURL(SERVER_RUNTIME).href);
    const dataDir = process.env.ART_DATA_DIR ? resolve(process.env.ART_DATA_DIR) : join(projectRoot(target), ".art", "data");
    let api: (((req: unknown, res: unknown) => Promise<boolean>) & { stop?: () => void; upgrade?: (req: IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => boolean }) | null = null;
    let apiSchema = "";
    // The files the app is built from besides its .art files (see buildFiles), and the local modules
    // the server fns import (with what those import): a change to one rebuilds.
    const deps = new Set<string>();
    const serverDeps = new Set<string>();
    // Node keeps a module once imported: the server fns' local modules are imported again after a
    // change as new modules, with the import's version in their URL (packages stay as they are).
    let version = 0, serverStale = false;
    (await import("node:module")).registerHooks({
      resolve(spec, context, next) {
        const r = resolveLikeBundler(spec, context, next);
        const v = /[?&]art-dev=(\d+)/.exec(context.parentURL ?? "")?.[1];
        if (!v || !context.conditions?.includes("import") || !r.url.startsWith("file:") || /\/node_modules\//.test(r.url)) return r;
        const url = r.url.replace(/[?#].*$/, "");
        serverDeps.add(fileURLToPath(url));
        return { ...r, url: `${url}?art-dev=${v}` };
      },
    });
    const rebuild = async (): Promise<boolean> => {
      const r = await buildFiles(target, false, "inline", "/", true);
      for (const f of r.deps) deps.add(f);
      if ("diagnostics" in r) {
        lastError = r.diagnostics.map(formatHuman).join("\n\n");
        console.log(lastError);
        return false;
      }
      files = r.files;
      lastError = null;
      const schema = JSON.stringify(r.server);
      if (schema !== apiSchema || serverStale) {
        apiSchema = schema;
        serverStale = false;
        // What can't load is shown like a compile error and retried on the next save: a module of
        // the server fns that fails (a .ts being edited), or a migration that can't run (a new
        // required field without a default).
        const failed = (message: string) => {
          api?.stop?.();
          api = null;
          apiSchema = "";
          lastError = message;
          console.log(lastError);
          return false;
        };
        // Server fns are written next to the project so their `use` imports resolve like the app's.
        let fns = {}, jobs = {};
        if (r.server) {
          const file = join(projectRoot(target), ".art", `server-fns-${Date.now()}.mjs`);
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, r.server.fns);
          try {
            ({ fns, jobs } = await import(`${pathToFileURL(file).href}?art-dev=${++version}`));
          } catch (e) {
            // Node's message (with the code it points at) and the first frame outside Node itself.
            const lines = String((e as Error)?.stack ?? e).replace(/\?art-dev=\d+/g, "").replace(/file:\/\/(\/(?=[A-Za-z]:\/))?/g, "").split("\n");
            const frame = lines.find((l) => /^\s+at .*\//.test(l) && !/node:internal/.test(l));
            return failed([...lines.filter((l) => !/^\s+at /.test(l)), ...(frame ? [frame] : [])].join("\n").trim());
          } finally {
            rmSync(file, { force: true });
          }
        }
        try {
          api?.stop?.(); // the previous build's jobs
          api = r.server ? await createApi(r.server, dataDir, fns, jobs) : null;
        } catch (e) {
          return failed((e as Error).message);
        }
      }
      return true;
    };
    await rebuild();

    const types: Record<string, string> = TYPES;
    const respond = async (req: IncomingMessage, res: ServerResponse) => {
      if (api && (await api(req, res))) return;
      let url: string;
      try {
        url = decodeURIComponent((req.url ?? "/").split("?")[0]);
      } catch {
        res.writeHead(400).end("400"); // a malformed escape like /%E0%A4%A
        return;
      }
      if (url === "/__art") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        clients.add(res);
        if (lastError) res.write(`data: ${JSON.stringify(lastError)}\n\n`);
        req.on("close", () => clients.delete(res));
        return;
      }
      const name = url === "/" ? "index.html" : url.slice(1);
      if (Object.hasOwn(files, name)) {
        const body = name === "index.html" ? files[name].replace("</body>", client + "</body>") : files[name];
        res.writeHead(200, { "content-type": types[extname(name)] ?? "text/plain", "cache-control": "no-store" }).end(body);
        return;
      }
      // Static files from ./public (images, icons...). Blocks paths outside that folder.
      const base = resolve(pub);
      const file = resolve(base, "." + url);
      if (file.startsWith(base + sep) && existsSync(file) && !statSync(file).isDirectory()) {
        res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
        return;
      }
      // Route paths (no file extension) get the app, so URLs like /products/7 work on reload.
      if (!extname(url) && Object.hasOwn(files, "index.html")) {
        res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(files["index.html"].replace("</body>", client + "</body>"));
        return;
      }
      res.writeHead(404).end("404");
    };
    const server = createServer((req, res) => respond(req, res).catch((e) => {
      console.error(e);
      if (res.headersSent) res.destroy();
      else res.writeHead(500).end();
    }));
    // Live data's WebSocket (/api/_live), to the current build's api.
    server.on("upgrade", (req, socket, head) => { if (!api?.upgrade?.(req, socket, head)) socket.destroy(); });

    // If the port is busy, try the next one (like Vite).
    const wanted = Number(flag("--port") ?? process.env.PORT ?? 3000);
    let port = wanted;
    server.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code === "EADDRINUSE" && port < wanted + 20) server.listen(++port);
      else die(e.message);
    });
    const data = process.env.DATABASE_URL ? `Postgres (DATABASE_URL${process.env.ART_PG_SCHEMA ? `, schema ${process.env.ART_PG_SCHEMA}` : ""})` : toSlashes(relative(process.cwd(), dataDir) || dataDir);
    server.on("listening", () => console.log(`\n  ArtScript dev → http://localhost:${port}\n  edit ${target}/ and it reloads · Ctrl+C to quit${apiSchema ? `\n  data: ${data}` : ""}\n`));
    server.listen(port);

    const watchDir = resolve(isDir(target) ? target : dirname(target));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = (file: string) => {
      if (serverDeps.has(file)) serverStale = true;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const ok = await rebuild();
        watchDeps();
        if (ok) console.log(`rebuilt (${toSlashes(relative(process.cwd(), file) || file)})`);
        const msg = ok ? "reload" : JSON.stringify(lastError);
        for (const c of clients) c.write(`data: ${msg}\n\n`);
      }, 50);
    };
    // The .art and .css files under the target (not in dist/, node_modules/ or a hidden folder such
    // as .art/, where the dev data lives), and the files the app is built from.
    watch(watchDir, { recursive: true }, (_e, name) => {
      if (!name) return;
      const file = resolve(watchDir, String(name));
      const art = /\.(art|css)$/.test(file) && !String(name).split(/[\\/]/).some((p) => p === "dist" || p === "node_modules" || p.startsWith("."));
      if (art || deps.has(file) || serverDeps.has(file)) changed(file);
    });
    // Those outside the target (`use "../lib/x.ts"`, a .css at the project root): their folders.
    const folders = new Map<string, ReturnType<typeof watch>>();
    const watchDeps = () => {
      for (const f of [...deps, ...serverDeps]) {
        const dir = dirname(f);
        if (dir === watchDir || dir.startsWith(watchDir + sep) || folders.has(dir) || !isDir(dir)) continue;
        const w = watch(dir, (_e, name) => { if (name && (deps.has(join(dir, String(name))) || serverDeps.has(join(dir, String(name))))) changed(join(dir, String(name))); });
        w.on("error", () => { w.close(); folders.delete(dir); });
        folders.set(dir, w);
      }
    };
    watchDeps();
    break;
  }

  case "bench": {
    const script = join(ROOT, "benchmarks", "measure.ts");
    if (!existsSync(script)) die("art bench is only available inside the ArtScript repo");
    const { runBench } = await import(pathToFileURL(script).href);
    await runBench();
    break;
  }

  case "--version": case "-v": case "version":
    console.log(PKG.version);
    break;

  default:
    // `art help fmt`: that command's usage.
    console.log((cmd === "help" && pos[0] && usage(pos[0])) || HELP);
    if (cmd && cmd !== "help" && cmd !== "--help" && cmd !== "-h") process.exit(1);
}
