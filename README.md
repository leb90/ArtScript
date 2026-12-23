# ArtScript

**Paste one prompt; your agent builds the app for half the cost.** ArtScript (also written Art Script) is an open-source web framework and language for AI agents. Measured: over 50 tasks, Claude built and changed the same apps in ArtScript for 50% less than in React + TypeScript (Sonnet 5.5), 45% less (Opus 5.5) and 40% less (Haiku 4.5), with the same results. ArtScript is a full-stack web language that compiles to small, dependency-free JavaScript plus a Node server; the website, the docs and the demos at [artscript.dev](https://artscript.dev) are built with it.

```
npm create artscript@latest my-app
```

Or copy [the prompt](https://artscript.dev/ai#prompt) into Claude Code, Cursor or Codex and let it do the rest.

```
page Counter "/" {
  state count = 0
  computed double = count * 2

  row gap=2 {
    button "-" -> count--
    text count bold
    button "+" primary -> count++
  }
  text `Double is ${double}` muted
}
```

Status: **0.3.11**, usable for prototypes and small or medium apps built with an AI agent; the syntax may still change before 1.0. What is measured, proven and not yet: [artscript.dev/status](https://artscript.dev/status/). In the [official js-framework-benchmark results](https://krausest.github.io/js-framework-benchmark/2026/chrome154.html) since Chrome 154: between Svelte and Vue, ahead of React ([numbers](benchmarks/js-framework-benchmark/RESULTS.md)).

Made by [Leandro Bisceglie](https://github.com/leb90). Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

**Measured result (2026-10-02):** Claude built and modified the same 50 tasks (small apps, full-stack apps, and changes to projects of 11, 42 and 102 components) in ArtScript, React + TypeScript, Svelte 5, Vue 3 and SolidJS, twice per task; every app was run and used in a simulated browser to check it works. Per working result, counting the spec, retries and thinking tokens, ArtScript cost **50% less than React with Claude Sonnet 5.5, 45% less with Opus 5.5 and 40% less with Haiku 4.5**, and less than every other stack with the three models. Sonnet and Opus solved 100/100 in ArtScript; Haiku solved 90/100 (86–89 in the other stacks), after three rounds of compiler fixes that its first runs (76/100, then 80/100) led to. The apps ship about 5–7 KB of JavaScript (brotli) versus ~59 KB for React, ~20 KB for Svelte, ~24 KB for Vue and ~6 KB for Solid. See [Cost eval results](#cost-eval-results) for the tables, the raw data and the method.

**Against Next.js (2026-11-04):** Next.js 16 on the same 50 tasks with the three models, two runs per task. Per working result, ArtScript cost **50% less with Sonnet ($0.0093 against $0.0186), 45% less with Opus ($0.0220 against $0.0403) and 29% less with Haiku ($0.0088 against $0.0123)**; on the nine full-stack tasks, 64%, 59% and 37% less. With Sonnet and Opus both solved every task. **With Haiku, Next.js solved more: 96/100 against 90/100** (16/18 against 13/18 full-stack). Next.js costs about the same as React with Sonnet and Opus, on the full-stack tasks too. Every Next.js answer had to pass a real `next build`, a real `next start` served its route handlers, and the pages went through the same checks as every other stack, in a simulated browser with a small stand-in for Next's client router. Its apps ship about 147 KB of JavaScript (brotli, all of the build's client chunks), against about 8 KB. Keep in mind: Sonnet's ArtScript cell is from that day (with today's longer spec, 5% more than in October, so Sonnet against React is now 48%, not 50%), while ArtScript with Opus and Haiku and React are from 2026-10-02; and the Next.js apps use route handlers and client components, with data in memory, so Server Actions and Server Components reading data directly weren't measured. This measurement also found that the simulated browser rejected valid numbers with `step="0.01"`, which had failed React's `fs-products` on Haiku: re-run, Haiku against React is now 36%, not 40%. Harness: [`benchmarks/eval/next-stack.ts`](benchmarks/eval/next-stack.ts).

## Usage

Requires Node 24+, on Linux, macOS or Windows.

```sh
npm install
npm run dev            # todo example at http://localhost:3000 (reloads on save)
npm run dev:counter    # counter example
npm run art -- dev examples/users   # full-stack CRUD example (api + data)
npm run art -- dev examples/notes   # accounts, private data and a server fn
npm run art -- dev examples/catalog # admin role, search, sort and pagination
npm test               # tests
npm run typecheck      # compiler types
npm run bench          # tokens and bytes vs React/Svelte
```

Create a new project (it comes with `npm run dev`, `npm run build` and `npm run check`):

```sh
npm create artscript@latest my-app
cd my-app && npm install && npm run dev
```

(`--template todo|blog|users|notes|catalog|crm` starts from a working app. From a clone of this repository: `node src/cli.ts init my-app`.)

A full-stack CRUD needs one line of backend. `api users: User` serves `/api/users` (list, get, create, update, remove), validated against the model and stored as JSON; `data` loads it and reloads by itself after every write:

```
model User {
  id: ID
  name: String
  email: Email
}

api users: User

page Users {
  data users = api.users.list()
  state name = ""

  input name
  button "Add" -> api.users.create({ name, email: "a@b.co" })
  for u in users {
    text u.name
    button "x" -> api.users.remove(u.id)
  }
}
```

The client is typed end to end: `create` is checked against the model at compile time. `art dev` serves the api; Sign-in with Google or GitHub: `auth users with google, github` and `ART_GOOGLE_ID`/`ART_GOOGLE_SECRET` (or `ART_GITHUB_*`). Emails (password reset, email verification, `email()` in server fns) go through Resend (`ART_RESEND_KEY`) or any JSON webhook (`ART_EMAIL_WEBHOOK`); in development they're printed and saved to `outbox.jsonl`. `art build` also emits `dist/server.js`, a single self-contained file (`node dist/server.js`, no `node_modules`), and a `Dockerfile` (data on a volume, health check at `/api/_health`, `ART_LOG=json` for one JSON log line per request). See [docs/DEPLOY.md](docs/DEPLOY.md) for static hosts, Node, Docker, Fly.io, Railway, Render and HTTPS proxies.

Accounts, per-user data and server logic are one line each:

```
api notes: Note private     // each user only sees and edits their own notes (owner is filled in)
auth users                  // auth.signup / login / logout / me: scrypt-hashed passwords, cookie sessions

server fn stats() {         // runs on the server, called as server.stats()
  if !me {
    fail("Log in first", 401)
  }
  let mine = db.notes.list().filter(n => n.owner == me.id)
  return { total: mine.length }
}
```

Passwords are never returned, and the accounts api only lets each user change or delete their own account. `api products: Product admin` lets anyone read and only admins write; the first account becomes the admin and nobody can give themselves a role.

Data lives in SQLite (built into Node, no dependencies), or in Postgres with `DATABASE_URL` (`art build --vercel` deploys to Vercel), with typed queries:

```
data products = api.products.list({ search, sort: "-price", limit: 20, offset: page * 20 })
data total = api.products.count({ search })
```

Pages have real routes, layouts and client-side navigation (History API):

```
layout Main {
  link "Home" to="/"
  slot
}

page Product "/products/:id" {
  data product = api.products.get(params.id)   // params.id is typed from the route
}

page NotFound "*" {
  title "Not found"
}
```

The UI covers forms and data views out of the box (`select`, `radio`, `tabs`, `checkbox`, `textarea`, `file`, `modal`, `table`, `list`, `badge`, `spinner`, `video`…), plus `on:<event>` handlers, `ref` + `mount`/`effect` with `cleanup` for DOM libraries, component children through `slot`, keyed lists that keep their DOM (`for p in products key p.id`) and responsive props (`grid cols=1 md:cols=3`).

Any npm package or JS/TS module of your own can be used with `use`; the compiler checks that the module and every imported name exist, and `art build` bundles everything into one minified file:

```
use "date-fns" { format }
use "./sim.ts" { step, draw }   // your own TypeScript, for code that drives a canvas or runs every frame
```

To change existing code, an AI can send a small `art patch` instead of rewriting files; the whole patch is typechecked and applied atomically:

```
replace Todos/column/title
  title "My tasks"
insert after Todos/column/row
  text "Type and press Enter" muted
set Todos/column gap=6
```

`art context <Component>` lists every addressable path. An agent that only changes existing code can load [docs/SPEC-EDIT.md](docs/SPEC-EDIT.md) (~800 tokens) instead of the full [spec](docs/SPEC.md) (~2.9K): the code it reads already shows the syntax.

Agents can use ArtScript's tools directly through MCP (`art_spec`, `art_check`, `art_context`, `art_patch`). In Claude Code:

```
claude mcp add artscript -- npx art mcp
```

The website, [artscript.dev](https://artscript.dev/), is itself an ArtScript app ([website/](website)): guides, the spec, the benchmarks, a playground with the compiler running in the browser, and `llms.txt` plus every page as Markdown for AI agents. `npm run site` builds it into `site/`.

`art build --demo` publishes a full-stack app as static files: the api, accounts and server fns run in the visitor's browser (their data stays there), so a demo costs nothing to host.

Official components as source you can change (like shadcn/ui): `art add DataTable Pagination ConfirmButton SearchBox Stat EmptyState`.

Editors: the [ArtScript extension](https://marketplace.visualstudio.com/items?itemName=LeandroBisceglie.artscript) for VS Code and Cursor ([source](editors/vscode)) gives `.art` files their icon, highlighting, snippets, live errors with the compiler's fixes, formatting, completion, go to definition, hover and rename; new projects recommend it. It runs `art lsp`, a language server for any editor with LSP, and [editors/tree-sitter-artscript](editors/tree-sitter-artscript) is a tree-sitter grammar (highlighting in Zed, Neovim and Helix). In `art dev`, Alt+A opens the dev tools: mounted components with their states, live.

Other commands: `npm run art -- <command>` (for example `npm run art -- check examples/todo --ai`). Full list: `npm run art -- help`.

On npm: [`@artscript/core`](https://www.npmjs.com/package/@artscript/core) (the compiler and the `art` command) and `create-artscript` (see [docs/PUBLISHING.md](docs/PUBLISHING.md)).

## Layout

```
src/
  lexer.ts      source → tokens
  parser.ts     tokens → AST (Pratt parser for JS expressions)
  ast.ts        AST types (stable, JSON-serializable)
  checker.ts    types, null safety, errors with fixes
  codegen.ts    AST → ES module that builds the DOM directly (no virtual DOM)
  printer.ts    AST → canonical code (fmt, errors, context)
  context.ts    compact context for LLMs
  patch.ts      `art patch`: structured AST edits, atomic and typechecked
  elements.ts   single table of UI primitives
  errors.ts     error catalog and human / AI output formats
  compile.ts    full pipeline
  cli.ts        the `art` command
runtime/runtime.js   signals + DOM helpers + api client (~2.9 KB brotli)
runtime/server.js    api server: REST from models, validation, SQLite or Postgres storage, queries, auth, roles, server fns
examples/            counter, todo, users (full-stack CRUD), notes (auth + private data), catalog (roles, queries), blog (routes, layout), crm (relations, uploads, live data, modal)
benchmarks/          equivalent tasks in ArtScript / React / Svelte + measurement
docs/SPEC.md         compact spec to give an AI (~1.1K tokens)
templates/default/   starter project created by `art init`
tests/               parser, checker, runtime, e2e (in-memory DOM), tools, docs
```

## First measurements

`npm run bench`, `o200k_base` tokenizer:

| Task | ArtScript | React+TS | Svelte 5 |
|---|---|---|---|
| counter | 92 | 181 | 154 |
| todo | 245 | 471 | 400 |

This only measures **source code size**. It doesn't yet include the spec in context, agent iterations or USD cost, so no real savings can be claimed from it (that's what the agent cost eval below is for). Also, `o200k_base` is OpenAI's tokenizer; Claude's differs.

## Agent cost eval

`benchmarks/eval/` has Claude solve the same 8 tasks (6 create, 2 modify) in ArtScript, React+TS and Svelte, and measures what matters: **USD per solved task**. It counts the spec in context, retries until the code compiles, and thinking tokens.

```sh
npm run eval -- --dry-run                         # validates the harness, spends nothing
echo "ANTHROPIC_API_KEY=sk-ant-..." > .env        # .env is gitignored
npm run eval -- --runs 3 --max-usd 10             # full run (claude-opus-5-5)
npm run eval -- --model claude-sonnet-5-5 --tasks counter,todo
```

Validation: ArtScript with its own compiler, React with strict `tsc`, Svelte with its compiler (no type checking, which favors Svelte). It doesn't check runtime behavior yet, only that the code compiles and typechecks. Results are saved to `benchmarks/eval/results/`.

<!-- eval-results:start -->

## Cost eval results

All tasks, USD per solved task (solved runs / runs):

| Model | **ArtScript** | React + TS | Svelte 5 | Vue 3 | SolidJS | Next.js | ArtScript vs React |
|---|---|---|---|---|---|---|---|
| claude-haiku-4-5 | **$0.0088** (90/100) | $0.0137 (88/100) | $0.0156 (89/100) | $0.0154 (88/100) | $0.0157 (87/100) | $0.0123 (96/100) | **−36%** |
| claude-sonnet-5-5 | **$0.0093** (100/100) | $0.0178 (100/100) | $0.0164 (100/100) | $0.0173 (100/100) | $0.0182 (100/100) | $0.0186 (100/100) | **−48%** |
| claude-opus-5-5 | **$0.0220** (100/100) | $0.0397 (99/99) | $0.0363 (100/100) | $0.0377 (100/100) | $0.0395 (100/100) | $0.0403 (100/100) | **−45%** |

### claude-haiku-4-5 (no effort setting)

With `claude-haiku-4-5`, ArtScript cost **30% less** per solved task than React + TS and **50% less** than Svelte 5.

| Stack | Solved | USD per solved task | vs React | Without prompt cache | Avg attempts | Output tokens / run | Final code tokens | App JS (brotli) |
|---|---|---|---|---|---|---|---|---|
| **ArtScript** | 43/52 | **$0.0122** | −30% | $0.0122 | 1.60 | 743 | 365 | 5.2 KB |
| React + TS | 44/52 | $0.0174 | — | $0.0174 | 1.52 | 2568 | 1566 | 58.8 KB |
| Svelte 5 | 41/52 | $0.0244 | +41% | $0.0244 | 1.79 | 3267 | 1544 | 18.4 KB |
| Vue 3 | 41/52 | $0.0228 | +31% | $0.0228 | 1.69 | 3096 | 1554 | 23.7 KB |
| SolidJS | 42/52 | $0.0206 | +18% | $0.0206 | 1.69 | 2858 | 1489 | 5.6 KB |
| Next.js | 48/52 | $0.0158 | −9% | $0.0158 | 1.50 | 2501 | 1370 | 148.0 KB |

```mermaid
xychart-beta
    title "USD per solved task (claude-haiku-4-5)"
    x-axis ["ArtScript", "React + TS", "Svelte 5", "Vue 3", "SolidJS", "Next.js"]
    y-axis "USD" 0 --> 0.030
    bar [0.0122, 0.0174, 0.0244, 0.0228, 0.0206, 0.0158]
```

<details><summary>Per task</summary>

| Task | ArtScript | React + TS | Svelte 5 | Vue 3 | SolidJS | Next.js |
|---|---|---|---|---|---|---|
| counter | $0.0045 (2/2) | $0.0022 (2/2) | $0.0041 (2/2) | $0.0029 (2/2) | $0.0039 (2/2) | $0.0021 (2/2) |
| todo | ✗ (0/2) | ✗ (0/2) | ✗ (0/2) | ✗ (0/2) | ✗ (0/2) | ✗ (0/2) |
| login | $0.0047 (2/2) | $0.0054 (2/2) | $0.0098 (2/2) | $0.0145 (2/2) | $0.0059 (2/2) | $0.0048 (2/2) |
| search | $0.0053 (2/2) | $0.0043 (2/2) | $0.0043 (2/2) | $0.0047 (2/2) | $0.0046 (2/2) | $0.0047 (2/2) |
| cart | ✗ (0/2) | $0.0132 (2/2) | $0.0636 (1/2) | $0.0091 (2/2) | $0.0211 (2/2) | $0.0149 (2/2) |
| tabs | $0.0053 (2/2) | $0.0033 (2/2) | $0.0114 (2/2) | $0.0041 (2/2) | $0.0033 (2/2) | $0.0032 (2/2) |
| counter-mod | $0.0025 (2/2) | $0.0020 (2/2) | $0.0019 (2/2) | $0.0021 (2/2) | $0.0023 (2/2) | $0.0022 (2/2) |
| todo-mod | $0.0030 (2/2) | $0.0041 (2/2) | $0.0025 (2/2) | $0.0033 (2/2) | $0.0032 (2/2) | $0.0035 (2/2) |
| fs-users | $0.0060 (2/2) | $0.0278 (2/2) | $0.0136 (2/2) | $0.0248 (2/2) | $0.0115 (2/2) | $0.0416 (2/2) |
| fs-shopping | $0.0062 (2/2) | $0.0446 (2/2) | $0.0780 (1/2) | $0.0206 (2/2) | $0.0209 (2/2) | $0.0197 (2/2) |
| fs-blog | $0.0413 (1/2) | $0.0878 (1/2) | ✗ (0/2) | ✗ (0/2) | ✗ (0/2) | $0.0334 (2/2) |
| fs-products | ✗ (0/2) | $0.0116 (2/2) | $0.0110 (2/2) | $0.0108 (2/2) | $0.0108 (2/2) | $0.0207 (2/2) |
| fs-avatar | $0.0081 (2/2) | $0.0652 (1/2) | $0.0512 (1/2) | $0.0645 (1/2) | $0.0251 (2/2) | $0.0126 (2/2) |
| routes | $0.0066 (2/2) | ✗ (0/2) | $0.0185 (2/2) | ✗ (0/2) | $0.0450 (1/2) | $0.0039 (2/2) |
| contacts | $0.0058 (2/2) | $0.0063 (2/2) | $0.0144 (2/2) | $0.0058 (2/2) | $0.0381 (1/2) | $0.0067 (2/2) |
| pagination | $0.0053 (2/2) | $0.0039 (2/2) | $0.0070 (2/2) | $0.0042 (2/2) | $0.0040 (2/2) | $0.0038 (2/2) |
| sort-table | $0.0059 (2/2) | $0.0059 (2/2) | $0.0052 (2/2) | $0.0046 (2/2) | $0.0061 (2/2) | $0.0063 (2/2) |
| stopwatch | $0.0051 (2/2) | $0.0083 (2/2) | $0.0030 (2/2) | $0.0057 (2/2) | $0.0033 (2/2) | $0.0037 (2/2) |
| nav-layout | $0.0107 (2/2) | $0.0515 (1/2) | ✗ (0/2) | ✗ (0/2) | ✗ (0/2) | $0.0083 (2/2) |
| query-search | $0.0050 (2/2) | $0.0042 (2/2) | $0.0239 (1/2) | $0.0377 (1/2) | $0.0168 (2/2) | $0.0107 (2/2) |
| wizard | $0.0063 (2/2) | $0.0084 (2/2) | $0.0254 (2/2) | $0.0091 (2/2) | $0.0188 (2/2) | $0.0078 (2/2) |
| inline-edit | $0.0058 (2/2) | $0.0051 (2/2) | $0.0048 (2/2) | $0.0118 (2/2) | $0.0057 (2/2) | $0.0054 (2/2) |
| fs-tasks | $0.0109 (2/2) | $0.0178 (2/2) | $0.0813 (1/2) | $0.0200 (2/2) | $0.0271 (2/2) | ✗ (0/2) |
| fs-votes | $0.0129 (2/2) | $0.0621 (1/2) | $0.0333 (2/2) | $0.0249 (2/2) | $0.0573 (1/2) | $0.0278 (2/2) |
| fs-catalog | ✗ (0/2) | $0.0109 (2/2) | $0.0109 (2/2) | $0.0705 (1/2) | $0.0517 (1/2) | $0.0155 (2/2) |
| fs-notes | $0.0256 (2/2) | $0.0214 (2/2) | $0.0538 (2/2) | $0.0349 (2/2) | $0.0262 (2/2) | $0.0294 (2/2) |

</details>

#### Larger project: 4 modifications to an 11-component shop

Whole project in the prompt ("full") vs. what a good agent would read ("focus": ArtScript gets `art context` of the relevant parts, React/Svelte the file list plus the relevant files). Each change is applied to the whole project and the app is used in the simulated browser.

| Stack | USD per solved task, full | USD per solved task, focus | Input tokens/run, full | Input tokens/run, focus | App JS (brotli) |
|---|---|---|---|---|---|
| **ArtScript** | $0.0051 (7/8) | $0.0023 (8/8) | 3233 | 1607 | 6.2 KB |
| React + TS | $0.0104 (6/8) | $0.0095 (6/8) | 3887 | 1971 | 59.1 KB |
| Svelte 5 | $0.0050 (8/8) | $0.0042 (8/8) | 2504 | 1092 | 20.4 KB |
| Vue 3 | $0.0048 (8/8) | $0.0038 (8/8) | 2266 | 833 | 24.7 KB |
| SolidJS | $0.0128 (6/8) | $0.0081 (7/8) | 4807 | 1819 | 6.3 KB |
| Next.js | $0.0062 (8/8) | $0.0043 (8/8) | 2732 | 915 | 147.8 KB |

Input tokens include ArtScript's spec in the system prompt (~1.9K tokens in the 2026-09-30 runs, ~2.7K from 2026-10-01 17:00 on, after routes and the 0.3 UI; mostly billed at the cache rate) and every retry.

#### Larger project: 4 modifications to a 42-component admin panel

Whole project in the prompt ("full") vs. what a good agent would read ("focus": ArtScript gets `art context` of the relevant parts, React/Svelte the file list plus the relevant files). Each change is applied to the whole project and the app is used in the simulated browser.

| Stack | USD per solved task, full | USD per solved task, focus | Input tokens/run, full | Input tokens/run, focus | App JS (brotli) |
|---|---|---|---|---|---|
| **ArtScript** | $0.0070 (8/8) | $0.0025 (8/8) | 6153 | 1984 | 6.4 KB |
| React + TS | $0.0104 (8/8) | $0.0043 (8/8) | 7622 | 1042 | 59.6 KB |
| Svelte 5 | $0.0099 (8/8) | $0.0044 (8/8) | 7246 | 1091 | 20.3 KB |
| Vue 3 | $0.0113 (8/8) | $0.0069 (7/8) | 7506 | 1707 | 24.8 KB |
| SolidJS | $0.0121 (8/8) | $0.0051 (8/8) | 8201 | 1089 | 6.8 KB |
| Next.js | $0.0107 (8/8) | $0.0051 (8/8) | 7992 | 1213 | 147.9 KB |

Input tokens include ArtScript's spec in the system prompt (~1.9K tokens in the 2026-09-30 runs, ~2.7K from 2026-10-01 17:00 on, after routes and the 0.3 UI; mostly billed at the cache rate) and every retry.

#### Larger project: 4 modifications to a 102-component admin panel

Whole project in the prompt ("full") vs. what a good agent would read ("focus": ArtScript gets `art context` of the relevant parts, React/Svelte the file list plus the relevant files). Each change is applied to the whole project and the app is used in the simulated browser.

| Stack | USD per solved task, full | USD per solved task, focus | Input tokens/run, full | Input tokens/run, focus | App JS (brotli) |
|---|---|---|---|---|---|
| **ArtScript** | $0.0139 (8/8) | $0.0031 (8/8) | 13227 | 2527 | 7.3 KB |
| React + TS | $0.0207 (8/8) | $0.0049 (8/8) | 18176 | 1460 | 60.9 KB |
| Svelte 5 | $0.0199 (8/8) | $0.0050 (8/8) | 17202 | 1569 | 21.4 KB |
| Vue 3 | $0.0215 (8/8) | $0.0054 (8/8) | 17822 | 1475 | 26.0 KB |
| SolidJS | $0.0236 (8/8) | $0.0054 (8/8) | 19550 | 1507 | 7.8 KB |
| Next.js | $0.0216 (8/8) | $0.0056 (8/8) | 18981 | 1751 | 139.3 KB |

Input tokens include ArtScript's spec in the system prompt (~1.9K tokens in the 2026-09-30 runs, ~2.7K from 2026-10-01 17:00 on, after routes and the 0.3 UI; mostly billed at the cache rate) and every retry.

Runs 2026-10-02 to 2026-11-04: 26 tasks × 6 stacks × 2 runs, total $4.84, prices as of 2026-09-25. 2026-10-02T16-45-31-claude-haiku-4-5.json: 50 tasks × 5 stacks × 2 runs; ArtScript solved 76/100 here at $0.0125 per solved task (15% less than React); 50 cell(s) re-run in 2026-10-02T17-35-30-claude-haiku-4-5.json (ArtScript only, after three rounds of compiler fixes from what Haiku wrote (commits bec073d, e257d73, 49a1dc4); a run between them, 2026-10-02T17-10-22, solved 80/100 at $0.0116. The other stacks are unchanged); 2026-10-09T11-02-14-claude-haiku-4-5.json: the imperative task (imp-particles); ArtScript's retries were a typo of the model and an effect that changed a state it read; 5 cell(s) re-run in 2026-10-09T11-24-34-claude-haiku-4-5.json (imp-particles, second full round (all five stacks, two runs), pooled with the first in the imperative table); 2026-10-09T13-14-04-claude-haiku-4-5.json: landing-motion, the round in the table (final harness: working IntersectionObserver, the count-up check waits for the number); 2026-11-04T17-56-39-claude-haiku-4-5.json: Next.js 16, added to the measurement; four of its runs were repeated after fixing three defects of the harness, which had failed them; 1 cell(s) re-run in 2026-11-04T17-56-58-claude-haiku-4-5.json (React's fs-products again: the simulated browser had rejected valid numbers with step="0.01" and failed both runs). Raw data: [`benchmarks/eval/results/2026-10-02T16-45-31-claude-haiku-4-5.json`](benchmarks/eval/results/2026-10-02T16-45-31-claude-haiku-4-5.json), [`benchmarks/eval/results/2026-10-02T17-35-30-claude-haiku-4-5.json`](benchmarks/eval/results/2026-10-02T17-35-30-claude-haiku-4-5.json), [`benchmarks/eval/results/2026-10-09T11-02-14-claude-haiku-4-5.json`](benchmarks/eval/results/2026-10-09T11-02-14-claude-haiku-4-5.json), [`benchmarks/eval/results/2026-10-09T11-24-34-claude-haiku-4-5.json`](benchmarks/eval/results/2026-10-09T11-24-34-claude-haiku-4-5.json), [`benchmarks/eval/results/2026-10-09T13-14-04-claude-haiku-4-5.json`](benchmarks/eval/results/2026-10-09T13-14-04-claude-haiku-4-5.json), [`benchmarks/eval/results/2026-11-04T17-56-39-claude-haiku-4-5.json`](benchmarks/eval/results/2026-11-04T17-56-39-claude-haiku-4-5.json), [`benchmarks/eval/results/2026-11-04T17-56-58-claude-haiku-4-5.json`](benchmarks/eval/results/2026-11-04T17-56-58-claude-haiku-4-5.json).

### claude-sonnet-5-5 (effort medium)

With `claude-sonnet-5-5`, ArtScript cost **52% less** per solved task than React + TS and **48% less** than Svelte 5.

| Stack | Solved | USD per solved task | vs React | Without prompt cache | Avg attempts | Output tokens / run | Final code tokens | App JS (brotli) |
|---|---|---|---|---|---|---|---|---|
| **ArtScript** | 52/52 | **$0.0077** | −52% | $0.0179 | 1.08 | 464 | 401 | 6.8 KB |
| React + TS | 52/52 | $0.0160 | — | $0.0160 | 1.00 | 1516 | 1496 | 58.7 KB |
| Svelte 5 | 52/52 | $0.0148 | −7% | $0.0148 | 1.00 | 1397 | 1363 | 18.3 KB |
| Vue 3 | 52/52 | $0.0160 | +0% | $0.0160 | 1.04 | 1500 | 1395 | 23.6 KB |
| SolidJS | 52/52 | $0.0152 | −5% | $0.0152 | 1.00 | 1431 | 1415 | 5.6 KB |
| Next.js | 52/52 | $0.0161 | +1% | $0.0161 | 1.00 | 1511 | 1444 | 147.7 KB |

```mermaid
xychart-beta
    title "USD per solved task (claude-sonnet-5-5)"
    x-axis ["ArtScript", "React + TS", "Svelte 5", "Vue 3", "SolidJS", "Next.js"]
    y-axis "USD" 0 --> 0.020
    bar [0.0077, 0.0160, 0.0148, 0.0160, 0.0152, 0.0161]
```

<details><summary>Per task</summary>

| Task | ArtScript | React + TS | Svelte 5 | Vue 3 | SolidJS | Next.js |
|---|---|---|---|---|---|---|
| counter | $0.0173 (2/2) | $0.0056 (2/2) | $0.0044 (2/2) | $0.0052 (2/2) | $0.0052 (2/2) | $0.0059 (2/2) |
| todo | $0.0203 (2/2) | $0.0129 (2/2) | $0.0114 (2/2) | $0.0125 (2/2) | $0.0129 (2/2) | $0.0139 (2/2) |
| login | $0.0042 (2/2) | $0.0096 (2/2) | $0.0096 (2/2) | $0.0092 (2/2) | $0.0096 (2/2) | $0.0098 (2/2) |
| search | $0.0050 (2/2) | $0.0094 (2/2) | $0.0085 (2/2) | $0.0099 (2/2) | $0.0097 (2/2) | $0.0099 (2/2) |
| cart | $0.0091 (2/2) | $0.0152 (2/2) | $0.0172 (2/2) | $0.0189 (2/2) | $0.0160 (2/2) | $0.0176 (2/2) |
| tabs | $0.0042 (2/2) | $0.0100 (2/2) | $0.0096 (2/2) | $0.0080 (2/2) | $0.0081 (2/2) | $0.0103 (2/2) |
| counter-mod | $0.0058 (2/2) | $0.0077 (2/2) | $0.0050 (2/2) | $0.0056 (2/2) | $0.0064 (2/2) | $0.0055 (2/2) |
| todo-mod | $0.0024 (2/2) | $0.0123 (2/2) | $0.0050 (2/2) | $0.0076 (2/2) | $0.0063 (2/2) | $0.0055 (2/2) |
| fs-users | $0.0116 (2/2) | $0.0239 (2/2) | $0.0216 (2/2) | $0.0205 (2/2) | $0.0209 (2/2) | $0.0224 (2/2) |
| fs-shopping | $0.0056 (2/2) | $0.0264 (2/2) | $0.0243 (2/2) | $0.0233 (2/2) | $0.0238 (2/2) | $0.0237 (2/2) |
| fs-blog | $0.0181 (2/2) | $0.0299 (2/2) | $0.0272 (2/2) | $0.0265 (2/2) | $0.0298 (2/2) | $0.0285 (2/2) |
| fs-products | $0.0067 (2/2) | $0.0188 (2/2) | $0.0186 (2/2) | $0.0159 (2/2) | $0.0192 (2/2) | $0.0180 (2/2) |
| fs-avatar | $0.0056 (2/2) | $0.0224 (2/2) | $0.0222 (2/2) | $0.0201 (2/2) | $0.0204 (2/2) | $0.0218 (2/2) |
| routes | $0.0043 (2/2) | $0.0111 (2/2) | $0.0132 (2/2) | $0.0140 (2/2) | $0.0118 (2/2) | $0.0096 (2/2) |
| contacts | $0.0057 (2/2) | $0.0148 (2/2) | $0.0118 (2/2) | $0.0129 (2/2) | $0.0123 (2/2) | $0.0137 (2/2) |
| pagination | $0.0049 (2/2) | $0.0080 (2/2) | $0.0085 (2/2) | $0.0084 (2/2) | $0.0075 (2/2) | $0.0080 (2/2) |
| sort-table | $0.0055 (2/2) | $0.0117 (2/2) | $0.0101 (2/2) | $0.0103 (2/2) | $0.0112 (2/2) | $0.0115 (2/2) |
| stopwatch | $0.0044 (2/2) | $0.0076 (2/2) | $0.0077 (2/2) | $0.0065 (2/2) | $0.0066 (2/2) | $0.0084 (2/2) |
| nav-layout | $0.0045 (2/2) | $0.0188 (2/2) | $0.0205 (2/2) | $0.0438 (2/2) | $0.0203 (2/2) | $0.0153 (2/2) |
| query-search | $0.0047 (2/2) | $0.0094 (2/2) | $0.0094 (2/2) | $0.0123 (2/2) | $0.0089 (2/2) | $0.0128 (2/2) |
| wizard | $0.0061 (2/2) | $0.0145 (2/2) | $0.0115 (2/2) | $0.0121 (2/2) | $0.0135 (2/2) | $0.0146 (2/2) |
| inline-edit | $0.0060 (2/2) | $0.0119 (2/2) | $0.0089 (2/2) | $0.0112 (2/2) | $0.0118 (2/2) | $0.0117 (2/2) |
| fs-tasks | $0.0081 (2/2) | $0.0250 (2/2) | $0.0255 (2/2) | $0.0244 (2/2) | $0.0266 (2/2) | $0.0311 (2/2) |
| fs-votes | $0.0113 (2/2) | $0.0216 (2/2) | $0.0235 (2/2) | $0.0193 (2/2) | $0.0200 (2/2) | $0.0231 (2/2) |
| fs-catalog | $0.0106 (2/2) | $0.0233 (2/2) | $0.0177 (2/2) | $0.0228 (2/2) | $0.0199 (2/2) | $0.0215 (2/2) |
| fs-notes | $0.0076 (2/2) | $0.0339 (2/2) | $0.0325 (2/2) | $0.0359 (2/2) | $0.0365 (2/2) | $0.0447 (2/2) |

</details>

#### Larger project: 4 modifications to an 11-component shop

Whole project in the prompt ("full") vs. what a good agent would read ("focus": ArtScript gets `art context` of the relevant parts, React/Svelte the file list plus the relevant files). Each change is applied to the whole project and the app is used in the simulated browser.

| Stack | USD per solved task, full | USD per solved task, focus | Input tokens/run, full | Input tokens/run, focus | App JS (brotli) |
|---|---|---|---|---|---|
| **ArtScript** | $0.0068 (8/8) | $0.0053 (8/8) | 2811 | 2064 | 7.7 KB |
| React + TS | $0.0129 (8/8) | $0.0104 (8/8) | 2784 | 1084 | 59.2 KB |
| Svelte 5 | $0.0126 (8/8) | $0.0090 (8/8) | 2731 | 1086 | 20.4 KB |
| Vue 3 | $0.0118 (8/8) | $0.0095 (8/8) | 2879 | 1109 | 24.8 KB |
| SolidJS | $0.0191 (8/8) | $0.0099 (8/8) | 4172 | 1132 | 6.4 KB |
| Next.js | $0.0139 (8/8) | $0.0112 (8/8) | 2950 | 1218 | 138.5 KB |

Input tokens include ArtScript's spec in the system prompt (~1.9K tokens in the 2026-09-30 runs, ~2.7K from 2026-10-01 17:00 on, after routes and the 0.3 UI; mostly billed at the cache rate) and every retry.

#### Larger project: 4 modifications to a 42-component admin panel

Whole project in the prompt ("full") vs. what a good agent would read ("focus": ArtScript gets `art context` of the relevant parts, React/Svelte the file list plus the relevant files). Each change is applied to the whole project and the app is used in the simulated browser.

| Stack | USD per solved task, full | USD per solved task, focus | Input tokens/run, full | Input tokens/run, focus | App JS (brotli) |
|---|---|---|---|---|---|
| **ArtScript** | $0.0127 (8/8) | $0.0050 (8/8) | 6680 | 2260 | 7.9 KB |
| React + TS | $0.0245 (8/8) | $0.0100 (8/8) | 9534 | 1668 | 59.6 KB |
| Svelte 5 | $0.0228 (8/8) | $0.0081 (8/8) | 8898 | 1421 | 20.3 KB |
| Vue 3 | $0.0238 (8/8) | $0.0083 (8/8) | 9330 | 1405 | 24.8 KB |
| SolidJS | $0.0264 (8/8) | $0.0090 (8/8) | 10254 | 1486 | 6.8 KB |
| Next.js | $0.0255 (8/8) | $0.0114 (8/8) | 9956 | 1625 | 147.9 KB |

Input tokens include ArtScript's spec in the system prompt (~1.9K tokens in the 2026-09-30 runs, ~2.7K from 2026-10-01 17:00 on, after routes and the 0.3 UI; mostly billed at the cache rate) and every retry.

#### Larger project: 4 modifications to a 102-component admin panel

Whole project in the prompt ("full") vs. what a good agent would read ("focus": ArtScript gets `art context` of the relevant parts, React/Svelte the file list plus the relevant files). Each change is applied to the whole project and the app is used in the simulated browser.

| Stack | USD per solved task, full | USD per solved task, focus | Input tokens/run, full | Input tokens/run, focus | App JS (brotli) |
|---|---|---|---|---|---|
| **ArtScript** | $0.0282 (8/8) | $0.0077 (8/8) | 14374 | 3341 | 8.8 KB |
| React + TS | $0.0505 (8/8) | $0.0097 (8/8) | 22654 | 2110 | 60.9 KB |
| Svelte 5 | $0.0468 (8/8) | $0.0094 (8/8) | 21052 | 2102 | 21.3 KB |
| Vue 3 | $0.0493 (8/8) | $0.0096 (8/8) | 22084 | 2026 | 26.0 KB |
| SolidJS | $0.0547 (8/8) | $0.0103 (8/8) | 24364 | 2167 | 7.8 KB |
| Next.js | $0.0527 (8/8) | $0.0132 (8/8) | 23556 | 2426 | 148.5 KB |

Input tokens include ArtScript's spec in the system prompt (~1.9K tokens in the 2026-09-30 runs, ~2.7K from 2026-10-01 17:00 on, after routes and the 0.3 UI; mostly billed at the cache rate) and every retry.

Runs 2026-10-02 to 2026-11-04: 26 tasks × 6 stacks × 2 runs, total $4.46, prices as of 2026-09-25. 2026-10-02T17-07-31-claude-sonnet-5-5.json: 50 tasks × 5 stacks × 2 runs, ArtScript at commit e257d73; 2026-10-09T11-00-28-claude-sonnet-5-5.json: the imperative task (imp-particles: a canvas with physics), reported in its own table; 5 cell(s) re-run in 2026-10-09T11-23-11-claude-sonnet-5-5.json (imp-particles, second full round (all five stacks, two runs), pooled with the first in the imperative table); 2026-10-09T13-12-42-claude-sonnet-5-5.json: landing-motion, the round in the table (final harness: working IntersectionObserver, the count-up check waits for the number); 2026-11-04T16-50-49-claude-sonnet-5-5.json: Next.js 16, added to the measurement; 50 cell(s) re-run in 2026-11-04T17-02-59-claude-sonnet-5-5.json (ArtScript again, with the spec as of the day Next.js was measured). Raw data: [`benchmarks/eval/results/2026-10-02T17-07-31-claude-sonnet-5-5.json`](benchmarks/eval/results/2026-10-02T17-07-31-claude-sonnet-5-5.json), [`benchmarks/eval/results/2026-10-09T11-00-28-claude-sonnet-5-5.json`](benchmarks/eval/results/2026-10-09T11-00-28-claude-sonnet-5-5.json), [`benchmarks/eval/results/2026-10-09T11-23-11-claude-sonnet-5-5.json`](benchmarks/eval/results/2026-10-09T11-23-11-claude-sonnet-5-5.json), [`benchmarks/eval/results/2026-10-09T13-12-42-claude-sonnet-5-5.json`](benchmarks/eval/results/2026-10-09T13-12-42-claude-sonnet-5-5.json), [`benchmarks/eval/results/2026-11-04T16-50-49-claude-sonnet-5-5.json`](benchmarks/eval/results/2026-11-04T16-50-49-claude-sonnet-5-5.json), [`benchmarks/eval/results/2026-11-04T17-02-59-claude-sonnet-5-5.json`](benchmarks/eval/results/2026-11-04T17-02-59-claude-sonnet-5-5.json).

### claude-opus-5-5 (effort medium)

With `claude-opus-5-5`, ArtScript cost **53% less** per solved task than React + TS and **47% less** than Svelte 5.

| Stack | Solved | USD per solved task | vs React | Without prompt cache | Avg attempts | Output tokens / run | Final code tokens | App JS (brotli) |
|---|---|---|---|---|---|---|---|---|
| **ArtScript** | 52/52 | **$0.0188** | −53% | $0.0345 | 1.02 | 792 | 561 | 5.4 KB |
| React + TS | 51/51 | $0.0404 | — | $0.0404 | 1.04 | 1912 | 1689 | 58.8 KB |
| Svelte 5 | 52/52 | $0.0354 | −12% | $0.0354 | 1.02 | 1673 | 1467 | 18.5 KB |
| Vue 3 | 52/52 | $0.0370 | −8% | $0.0370 | 1.02 | 1754 | 1563 | 23.7 KB |
| SolidJS | 52/52 | $0.0372 | −8% | $0.0372 | 1.00 | 1771 | 1641 | 5.7 KB |
| Next.js | 52/52 | $0.0385 | −5% | $0.0385 | 1.02 | 1812 | 1585 | 147.7 KB |

```mermaid
xychart-beta
    title "USD per solved task (claude-opus-5-5)"
    x-axis ["ArtScript", "React + TS", "Svelte 5", "Vue 3", "SolidJS", "Next.js"]
    y-axis "USD" 0 --> 0.049
    bar [0.0188, 0.0404, 0.0354, 0.0370, 0.0372, 0.0385]
```

<details><summary>Per task</summary>

| Task | ArtScript | React + TS | Svelte 5 | Vue 3 | SolidJS | Next.js |
|---|---|---|---|---|---|---|
| counter | $0.0282 (2/2) | $0.0126 (2/2) | $0.0128 (2/2) | $0.0131 (2/2) | $0.0118 (2/2) | $0.0121 (2/2) |
| todo | $0.0171 (2/2) | $0.0278 (2/2) | $0.0247 (2/2) | $0.0267 (2/2) | $0.0308 (2/2) | $0.0330 (2/2) |
| login | $0.0077 (2/2) | $0.0192 (2/2) | $0.0208 (2/2) | $0.0219 (2/2) | $0.0218 (2/2) | $0.0215 (2/2) |
| search | $0.0120 (2/2) | $0.0201 (2/2) | $0.0205 (2/2) | $0.0213 (2/2) | $0.0281 (2/2) | $0.0296 (2/2) |
| cart | $0.0292 (2/2) | $0.0383 (2/2) | $0.0404 (2/2) | $0.0410 (2/2) | $0.0352 (2/2) | $0.0356 (2/2) |
| tabs | $0.0112 (2/2) | $0.0265 (2/2) | $0.0246 (2/2) | $0.0240 (2/2) | $0.0206 (2/2) | $0.0217 (2/2) |
| counter-mod | $0.0096 (2/2) | $0.0175 (2/2) | $0.0107 (2/2) | $0.0113 (2/2) | $0.0141 (2/2) | $0.0119 (2/2) |
| todo-mod | $0.0085 (2/2) | $0.0253 (2/2) | $0.0114 (2/2) | $0.0101 (2/2) | $0.0109 (2/2) | $0.0111 (2/2) |
| fs-users | $0.0143 (2/2) | $0.0445 (2/2) | $0.0410 (2/2) | $0.0348 (2/2) | $0.0364 (2/2) | $0.0466 (2/2) |
| fs-shopping | $0.0132 (2/2) | $0.0544 (2/2) | $0.0516 (2/2) | $0.0561 (2/2) | $0.0569 (2/2) | $0.0607 (2/2) |
| fs-blog | $0.0283 (2/2) | $0.0671 (2/2) | $0.0569 (2/2) | $0.0614 (2/2) | $0.0745 (2/2) | $0.0715 (2/2) |
| fs-products | $0.0259 (2/2) | $0.0477 (2/2) | $0.0378 (2/2) | $0.0428 (2/2) | $0.0501 (2/2) | $0.0461 (2/2) |
| fs-avatar | $0.0211 (2/2) | $0.0588 (1/1) | $0.0505 (2/2) | $0.0540 (2/2) | $0.0575 (2/2) | $0.0618 (2/2) |
| routes | $0.0082 (2/2) | $0.0316 (2/2) | $0.0409 (2/2) | $0.0375 (2/2) | $0.0328 (2/2) | $0.0230 (2/2) |
| contacts | $0.0161 (2/2) | $0.0377 (2/2) | $0.0330 (2/2) | $0.0357 (2/2) | $0.0323 (2/2) | $0.0335 (2/2) |
| pagination | $0.0073 (2/2) | $0.0174 (2/2) | $0.0127 (2/2) | $0.0190 (2/2) | $0.0170 (2/2) | $0.0192 (2/2) |
| sort-table | $0.0130 (2/2) | $0.0262 (2/2) | $0.0191 (2/2) | $0.0220 (2/2) | $0.0266 (2/2) | $0.0239 (2/2) |
| stopwatch | $0.0097 (2/2) | $0.0191 (2/2) | $0.0183 (2/2) | $0.0129 (2/2) | $0.0155 (2/2) | $0.0161 (2/2) |
| nav-layout | $0.0168 (2/2) | $0.0423 (2/2) | $0.0475 (2/2) | $0.0502 (2/2) | $0.0415 (2/2) | $0.0330 (2/2) |
| query-search | $0.0169 (2/2) | $0.0251 (2/2) | $0.0223 (2/2) | $0.0233 (2/2) | $0.0265 (2/2) | $0.0247 (2/2) |
| wizard | $0.0175 (2/2) | $0.0366 (2/2) | $0.0311 (2/2) | $0.0352 (2/2) | $0.0341 (2/2) | $0.0384 (2/2) |
| inline-edit | $0.0209 (2/2) | $0.0256 (2/2) | $0.0234 (2/2) | $0.0270 (2/2) | $0.0276 (2/2) | $0.0250 (2/2) |
| fs-tasks | $0.0325 (2/2) | $0.0627 (2/2) | $0.0547 (2/2) | $0.0567 (2/2) | $0.0607 (2/2) | $0.0656 (2/2) |
| fs-votes | $0.0271 (2/2) | $0.1152 (2/2) | $0.0776 (2/2) | $0.0779 (2/2) | $0.0504 (2/2) | $0.0820 (2/2) |
| fs-catalog | $0.0464 (2/2) | $0.0581 (2/2) | $0.0464 (2/2) | $0.0540 (2/2) | $0.0519 (2/2) | $0.0513 (2/2) |
| fs-notes | $0.0298 (2/2) | $0.1019 (2/2) | $0.0895 (2/2) | $0.0932 (2/2) | $0.1014 (2/2) | $0.1014 (2/2) |

</details>

#### Larger project: 4 modifications to an 11-component shop

Whole project in the prompt ("full") vs. what a good agent would read ("focus": ArtScript gets `art context` of the relevant parts, React/Svelte the file list plus the relevant files). Each change is applied to the whole project and the app is used in the simulated browser.

| Stack | USD per solved task, full | USD per solved task, focus | Input tokens/run, full | Input tokens/run, focus | App JS (brotli) |
|---|---|---|---|---|---|
| **ArtScript** | $0.0167 (8/8) | $0.0108 (8/8) | 2811 | 2059 | 6.2 KB |
| React + TS | $0.0264 (8/8) | $0.0202 (8/8) | 2784 | 1084 | 59.1 KB |
| Svelte 5 | $0.0259 (8/8) | $0.0222 (8/8) | 2731 | 1425 | 20.4 KB |
| Vue 3 | $0.0280 (8/8) | $0.0177 (8/8) | 3378 | 1109 | 24.8 KB |
| SolidJS | $0.0268 (8/8) | $0.0201 (8/8) | 2873 | 1132 | 6.4 KB |
| Next.js | $0.0275 (8/8) | $0.0212 (8/8) | 2950 | 1218 | 147.8 KB |

Input tokens include ArtScript's spec in the system prompt (~1.9K tokens in the 2026-09-30 runs, ~2.7K from 2026-10-01 17:00 on, after routes and the 0.3 UI; mostly billed at the cache rate) and every retry.

#### Larger project: 4 modifications to a 42-component admin panel

Whole project in the prompt ("full") vs. what a good agent would read ("focus": ArtScript gets `art context` of the relevant parts, React/Svelte the file list plus the relevant files). Each change is applied to the whole project and the app is used in the simulated browser.

| Stack | USD per solved task, full | USD per solved task, focus | Input tokens/run, full | Input tokens/run, focus | App JS (brotli) |
|---|---|---|---|---|---|
| **ArtScript** | $0.0310 (8/8) | $0.0119 (8/8) | 7566 | 2565 | 6.4 KB |
| React + TS | $0.0486 (8/8) | $0.0171 (8/8) | 9534 | 1429 | 59.6 KB |
| Svelte 5 | $0.0464 (8/8) | $0.0160 (8/8) | 8898 | 1421 | 20.3 KB |
| Vue 3 | $0.0481 (8/8) | $0.0171 (8/8) | 9330 | 1405 | 24.8 KB |
| SolidJS | $0.0536 (8/8) | $0.0194 (8/8) | 10254 | 1486 | 6.8 KB |
| Next.js | $0.0506 (8/8) | $0.0227 (8/8) | 9956 | 1625 | 147.9 KB |

Input tokens include ArtScript's spec in the system prompt (~1.9K tokens in the 2026-09-30 runs, ~2.7K from 2026-10-01 17:00 on, after routes and the 0.3 UI; mostly billed at the cache rate) and every retry.

#### Larger project: 4 modifications to a 102-component admin panel

Whole project in the prompt ("full") vs. what a good agent would read ("focus": ArtScript gets `art context` of the relevant parts, React/Svelte the file list plus the relevant files). Each change is applied to the whole project and the app is used in the simulated browser.

| Stack | USD per solved task, full | USD per solved task, focus | Input tokens/run, full | Input tokens/run, focus | App JS (brotli) |
|---|---|---|---|---|---|
| **ArtScript** | $0.0681 (8/8) | $0.0142 (8/8) | 16235 | 2932 | 7.3 KB |
| React + TS | $0.1019 (8/8) | $0.0201 (8/8) | 22654 | 2110 | 60.9 KB |
| Svelte 5 | $0.0944 (8/8) | $0.0185 (8/8) | 21052 | 2102 | 21.4 KB |
| Vue 3 | $0.0998 (8/8) | $0.0193 (8/8) | 22084 | 2026 | 26.0 KB |
| SolidJS | $0.1102 (8/8) | $0.0214 (8/8) | 24364 | 2167 | 7.8 KB |
| Next.js | $0.1058 (8/8) | $0.0261 (8/8) | 23556 | 2426 | 148.5 KB |

Input tokens include ArtScript's spec in the system prompt (~1.9K tokens in the 2026-09-30 runs, ~2.7K from 2026-10-01 17:00 on, after routes and the 0.3 UI; mostly billed at the cache rate) and every retry.

Runs 2026-10-02 to 2026-11-04: 26 tasks × 6 stacks × 2 runs, total $10.74, prices as of 2026-09-25. 2026-10-02T17-49-54-claude-opus-5-5.json: 50 tasks × 5 stacks × 2 runs; ArtScript's first run at commit e257d73, its second at 7f81b5e; one React run was a model refusal and is left out; 2026-10-09T11-03-29-claude-opus-5-5.json: the imperative task (imp-particles); one ArtScript run needed a retry because the checker rejected `let b = null` later assigned an object, fixed in 0.2.9; 5 cell(s) re-run in 2026-10-09T11-25-48-claude-opus-5-5.json (imp-particles, second full round (all five stacks, two runs), pooled with the first in the imperative table); 2026-10-09T13-15-50-claude-opus-5-5.json: landing-motion, the round in the table (final harness: working IntersectionObserver, the count-up check waits for the number); 2026-11-04T18-03-56-claude-opus-5-5.json: Next.js 16, added to the measurement. Raw data: [`benchmarks/eval/results/2026-10-02T17-49-54-claude-opus-5-5.json`](benchmarks/eval/results/2026-10-02T17-49-54-claude-opus-5-5.json), [`benchmarks/eval/results/2026-10-09T11-03-29-claude-opus-5-5.json`](benchmarks/eval/results/2026-10-09T11-03-29-claude-opus-5-5.json), [`benchmarks/eval/results/2026-10-09T11-25-48-claude-opus-5-5.json`](benchmarks/eval/results/2026-10-09T11-25-48-claude-opus-5-5.json), [`benchmarks/eval/results/2026-10-09T13-15-50-claude-opus-5-5.json`](benchmarks/eval/results/2026-10-09T13-15-50-claude-opus-5-5.json), [`benchmarks/eval/results/2026-11-04T18-03-56-claude-opus-5-5.json`](benchmarks/eval/results/2026-11-04T18-03-56-claude-opus-5-5.json).

### Imperative code: a canvas with animation and physics

One task where almost all the code is a physics loop (gravity, walls, elastic collisions, drawing): the kind of app where ArtScript is JavaScript with another syntax for statements. Reported apart from the tables above, which are apps of UI and data. USD per solved task (solved runs / runs):

Two rounds of two runs per cell, pooled: four runs per cell. Between them, ArtScript's cells alone were re-run three times while the harness was being fixed (at first it rejected an answer that put the physics in a `.ts` module imported with `use`); those re-runs stay in the raw data and aren't in the table, so every stack has the same runs. No model moved the physics to a `.ts` file by itself, even with the spec suggesting it; Haiku's retries were its own errors (a typo, an effect that changed a state it read).

**What closes the gap (measured, ArtScript only, two runs per cell, 2026-10-09):** the extra cost was the model deliberating in a less familiar syntax (650–1,600 output tokens of thinking per run, against ~10–600 in React) plus retries. With a project rule that puts the physics in a `.ts` file imported with `use` (what a new project's `AGENTS.md` says) and the core spec with a whole app as the example (`docs/SPEC-CORE.md`, ~1,600 tokens instead of 3,400), every model wrote `sim.ts` + `app.art` at the first attempt with React-level thinking: Sonnet $0.0227 (React $0.0209), Opus $0.0618 (React $0.0634), Haiku $0.0084 (React $0.0110). With the spec read from the prompt cache, as in a session: $0.0167, $0.049 and $0.0084. New projects get that rule and the core spec. The core spec was then measured on all 50 tasks (ArtScript cells only, two runs, 2026-10-09, files `12-22-28` Sonnet, `13-4*` Haiku and Opus): Sonnet $0.0092 per solved task against $0.0088 with the full spec (101/102 solved), Haiku $0.0088 against $0.0088 (90/102), Opus $0.0239 against $0.0220 (102/102); the same results and no cheaper, so the tables above keep the full spec and new projects read it first, with the core spec as the shorter option for a small or a canvas app. The retries those runs showed became tolerances of the compiler (`async fn`, `login private`, `event` in actions, an unawaited api call inside `try` named as an error).

| Model | **ArtScript** | React + TS | Svelte 5 | Vue 3 | SolidJS | ArtScript vs React |
|---|---|---|---|---|---|---|
| claude-haiku-4-5 | **$0.0201** (4/4) | $0.0110 (4/4) | $0.0411 (3/4) | $0.0231 (4/4) | $0.0275 (3/4) | **+83%** |
| claude-sonnet-5-5 | **$0.0287** (4/4) | $0.0209 (4/4) | $0.0203 (4/4) | $0.0207 (4/4) | $0.0207 (4/4) | **+37%** |
| claude-opus-5-5 | **$0.0928** (4/4) | $0.0634 (4/4) | $0.0536 (4/4) | $0.0584 (4/4) | $0.0580 (4/4) | **+47%** |

### Motion-heavy design: a landing with entrances, scroll reveals, hover and an animated background

One task of the kind a design-led site is made of: a hero with staggered entrances and a slowly moving gradient, cards that reveal on scroll one after another, a button that grows on hover, a number that counts up, reduced-motion respected. In ArtScript these are flags and props on any element (`reveal`, `animate=`, `stagger`, `hover=`); in the other stacks they are CSS, an IntersectionObserver and a requestAnimationFrame loop the model writes. USD per solved task (solved runs / runs):


| Model | **ArtScript** | React + TS | Svelte 5 | Vue 3 | SolidJS | ArtScript vs React |
|---|---|---|---|---|---|---|
| claude-haiku-4-5 | **$0.0566** (1/2) | $0.0101 (2/2) | $0.0109 (2/2) | $0.0112 (2/2) | $0.0212 (2/2) | **+461%** |
| claude-sonnet-5-5 | **$0.0352** (2/2) | $0.0240 (2/2) | $0.0270 (2/2) | $0.0255 (2/2) | $0.0272 (2/2) | **+47%** |
| claude-opus-5-5 | **$0.1053** (2/2) | $0.0593 (2/2) | $0.1661 (2/2) | $0.0747 (2/2) | $0.0802 (2/2) | **+78%** |

Read with the breakdown (2026-10-09, two runs per cell): the ArtScript answers are 40–55% shorter (Sonnet 1,243 tokens of code against React's 2,313) and, with the final compiler, solved at the first attempt by Sonnet and Opus; what they pay is the spec written to the prompt cache in every fresh conversation (about $0.013 with Sonnet, $0.026 with Opus) and 900–1,200 tokens of deliberation over props the model hasn't seen before, against ~10 for CSS it knows. In a session, with the spec read from the cache, the same single-attempt runs cost 3–9% less than React. Three earlier rounds were lost to harness defects (no working IntersectionObserver, a count-up check that raced the number) and are in the raw data, not here; what the runs taught became tolerances (`in`, a nested `fn`, icon names as models write them, a flag used as an element).

### Methodology and limitations

- **The 2026-10-02 measurement** (the numbers above): 50 tasks, three models, five stacks, two runs per task. Before it, a pilot ran ArtScript alone once per model (USD 2.34, files `2026-10-02T16-1*`); what the models tripped on was fixed in the compiler (accepting what they write, clearer errors, a `for` statement) and the measurement started from that version. Haiku then solved 76/100 ArtScript runs, against 86–89 in the other stacks; two more rounds of the same kind of fixes followed, and its ArtScript cells were run again each time (80/100, then 90/100, the one reported). React, Svelte, Vue and Solid ran once: their toolchains didn't change. Sonnet's and Opus's ArtScript cells ran once, between those rounds. Every answer of every run is in the raw data, and `--replay` re-checks them with the current compiler.
- Each task is the same functional request for every stack: small apps created from scratch (some full-stack), small modifications, and modifications to larger generated projects (11, 42 and 102 components). Claude gets the task, returns files, and the harness validates them: ArtScript with its compiler, React and SolidJS with strict `tsc`, Svelte and Vue with their compilers. Errors are fed back, up to 3 attempts.
- In modification tasks each stack may use its cheapest edit format: ArtScript an `art patch`, React and Svelte search/replace edit blocks (like a coding agent's Edit tool). Full files are also accepted. Runs before 2026-10-01 had no edit formats: every stack returned full files.
- Cost is computed from the real `usage` the API returns: the ArtScript spec in the system prompt, retries and thinking tokens (billed as output) all count.
- ArtScript's system prompt includes its spec (1.2K–3.2K tokens depending on the run date; 3.2K in the 2026-10-02 measurement), which is served from the prompt cache after the first request; the "without prompt cache" column prices those tokens at the full input rate.
- Since 2026-10-01 every app is also **run and used like a person would**: it's mounted in a simulated browser (happy-dom) and a stack-agnostic check clicks, types and reads the screen (e.g. adds and completes todos, reloads the page to check data persisted on the server). A failed check is fed back to Claude like a compiler error. Earlier runs only checked that code compiled and typechecked.
- Next.js (2026-11-04, the three models): every answer has to pass a real `next build`, a real `next start` serves its route handlers, and the pages go through the same checks in the simulated browser, with a small stand-in for Next's client router (`benchmarks/eval/next-stack.ts`). The apps use route handlers and client components with data in memory; Server Actions, and Server Components reading data directly, aren't measured. Its App JS counts all of the build's client chunks.
- Full-stack tasks: the other stacks also write their own `server.ts` (Node `http`, no dependencies, data in memory); ArtScript uses `api`, which also persists to SQLite. Svelte is validated without TypeScript type checking of `.svelte` files, which favors it.
- Since 2026-10-01 18:47, ArtScript modification tasks get docs/SPEC-EDIT.md (~800 tokens) instead of the full spec; creation tasks keep the full spec. Earlier runs sent the full spec everywhere.
- Each run uses the ArtScript spec as of its date (in English since 2026-10-02).
- A model refusal (Opus, on the photo-upload task: twice in React, once in Vue) is not a result: it is left out, and re-run when the run is resumed.
- Task prompts (and the feedback given to the model) are in Spanish; they are the fixed dataset these numbers were measured on.
- App JS: each working app bundled with esbuild (minified, production mode) and compressed with brotli: the JavaScript a browser downloads. ArtScript's includes its runtime; React's includes React DOM; Svelte's includes its client runtime.
- Two runs per task is a signal, not a definitive benchmark: the smaller the model, the more its results move between runs (Haiku's ArtScript cells went 76, 80, 90 out of 100 as the compiler improved, and part of that is noise). Reproduce it with `npm run eval`; `npm run eval -- --dry-run` checks the harness and every reference app offline, and `--replay <results.json>` re-checks stored answers with the current compiler.

<!-- eval-results:end -->

## License

MIT © [Leandro Bisceglie](https://github.com/leb90)
