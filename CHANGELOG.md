# Changelog

ArtScript follows [semantic versioning](https://semver.org) from 1.0. Before 1.0, a minor version (0.x) may change the syntax; every change of that kind is listed here with what to write instead.

## 0.3.11 (2026-12-23)

**ArtScript works on Windows**, from PowerShell, cmd, Git Bash and MSYS2. In 0.3.10 `art build` answered `build ok` without writing `app.js`, `art dev` served a blank page and `art test` didn't start. On Linux and macOS a project builds to the same files as before.

- **Security: the production server's own files can't be asked for by another name.** Where a file's name has no upper or lower case (Windows, and macOS as it comes), `/SERVER.JS` returned the server's code and `/DATA/art.db` the database; on Windows also `/server.js::$DATA`. If you serve an app with `node dist/server.js` on one of those, build it again with this version. Vercel, Docker and Linux servers weren't affected.
- **A file saved with CRLF line endings is the same program**: a text of several lines had a `\r` in each. `art fmt --write`, `art patch` and the editor keep each file's line endings, and `art check` no longer calls the instructions of a project checked out with CRLF outdated.
- **A toast stays when its window goes.** Since 0.3.10 a `notify` from inside a `modal` that is then taken out of the page (its `if` turned false, as after "Save") disappeared with it, on every system.
- `use "./x.ts"` in a server fn, the files of `public/` in `art dev` and code split with `import()` work on Windows.
- The `.css` files are joined in the same order on every system. On Windows a project with folders could end up with another rule winning.
- Messages, `art context` and the names of built files are written with `/` everywhere.
- `art build --base /shop` from Git Bash or MSYS2: the shell turned the path into `C:/msys64/shop` before `art` saw it. It's undone, also for `--reset` and `--grep` in `art test`.
- The language server finds an open file whatever way the editor writes its address. In VS Code on Windows, go to definition, rename and the errors in other files read the copy on disk instead of what was on the screen.
- `npm create artscript "my app"` with a space in the name created a project called `my` on Windows (create-artscript 0.2.2), and the VS Code extension didn't start in a folder with spaces (0.2.8).

## 0.3.10 (2026-12-22)

- **A toast shows above an open window.** `notify` from inside a `modal` (the answer to "Save", an error) was drawn under the window: a modal dialog is in the browser's top layer, over the rest of the page, and what is outside it is hidden from screen readers. The toasts now go inside the newest open window and are shown as a popover after it, so they are seen above it and read. When the window closes they go back to the page. Without popovers (older browsers) they are at least inside the window.

## 0.3.9 (2026-12-18)

What a game with accounts, payments and two languages still needed from the framework, and two security fixes in accounts.

- **Security: an email proves who owns an account.** Somebody could sign up with another person's email and a password, and keep that password after the owner signed in with Google. Now the first sign-in with Google or GitHub to an account whose email nobody had proven replaces its password and ends its sessions, and the app is told with `?auth=linked`. Accounts with `verified`, or that opened a link mailed to them, keep their password. Accounts that Google created before 0.3.9 have no proof stored: their next sign-in ends their other sessions once.
- **Security: only the emailed link verifies an email.** A signed-in user could send `verified: true` for their own account with `api.users.update`. It's a 403 now. Changing the email sets `verified` back to false, sends a link to the new address, and the links mailed to the old one stop working.
- **Signing in with Google or GitHub comes back to the app whatever happens.** Saying no on Google's page left the person looking at a JSON error. They come back with `?auth=cancelled`, `?auth=expired` or `?auth=failed`, and the reason of a failure goes to the server's log. `auth.loginWith("google", "/checkout")` comes back to that path (one of the app's own, never another site).
- **`server hook paid(req) { ... }`**: a webhook, at `/api/_hook/paid`. Other services couldn't call a `server fn`: it takes only the page's own JSON. `req` has `method`, `headers`, `query`, `body` (JSON or a form) and `text` (the raw body, to check a signature). It answers what it returns, or `{"ok":true}`.
- **`server fn ping(id) quiet { ... }`**: a call from an action that doesn't reload the page's `data`. A page that says "still here" every few seconds reloaded everything each time.
- **`lang`, `dir` and `translate` on any element**: `text "Español" lang="es"` inside an English page, `text user.name translate=no` so the browser's translator leaves a name alone. They were an `UNKNOWN_PROP` error, and only the whole page could say its language (`meta lang=`).
- `art dev` takes `PORT` and `ART_DATA_DIR` from the environment, as the built server does.
- `art test`: leaving a page that never stops asking (a `live` connection that reconnects, a page that polls) could hang the run for good. What it stops is stopped again until nothing starts, for 0.3 s at most.
- `art test`: the page finds the files of `public/`, and the app's hooks answer.
- The tables are set up again once on the first start of 0.3.9 (a new `_proven` table).

## 0.3.8 (2026-12-17)

Two gaps in 0.3.7's drawings, found when the game's stadium drawing went from `.ts` to `.art`, and a leak in `art test`.

- ARIA states on a drawing's parts are written out, as on HTML elements: `aria-pressed=on` gives `"true"` or `"false"`. Before, `true` gave an empty attribute and `false` removed it, which screen readers don't read as a state.
- Inside an `svg`, `image` is SVG's picture: `image href="/logo.png" x=0 y=0 width=10 height=10`. Outside, it is the HTML image as before. Before, it was an `HTML_IN_SVG` error.
- A root-relative `href=` in a drawing (`image`, `use`) gets the app's base path (`art build --base`), as `src=` and `href=` do on HTML elements.
- **`art test` frees each test's app.** It imported the app as a module under a new URL for every page it opened, and Node keeps every module it imports until the process ends: a run held one copy of the app, with all its data, per test. A game with 99 tests needed more than 3.5 GB and could not test its full world. The app now runs as a script that is freed when its page is left, and the same 99 tests peak at about 1 GB. An app that needs to be a module (top-level `await`) is still imported as one.

## 0.3.7 (2026-12-17)

**Drawings in `.art`: `svg` and its parts are elements.** Asked for by a game that draws its stadium and its sports complex; before, a drawing had to be a `.ts` file writing `innerHTML` into a `ref`.

- `svg`, `g`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `path`, `text`, `tspan`, `title`, `defs`, `use`, `symbol`, `linearGradient`, `radialGradient`, `stop`, `pattern`, `clipPath`, `mask`, `marker`, the common `fe*` filters and `animate`/`animateTransform`/`animateMotion` are created in the SVG namespace. Attributes keep their SVG names and case (`viewBox`, `stroke-width=2`, `text-anchor="middle"`) and take any expression: `circle cx=p.x r=(big ? 8 : 4)` updates when the state changes. `if` and `for` work inside a drawing.
- Inside an `svg`, `text` and `title` are SVG's (a label at `x=`/`y=`, a part's tooltip); outside, they are the HTML elements as before.
- A part with `->` is a button: it gets `role="button"`, `tabindex="0"`, and Enter or Space press it. `on:click=` and other `on:` events work as on any element.
- The checker: an HTML element inside an `svg` is an error (`HTML_IN_SVG`); a value on a part that doesn't take text is `NO_CONTENT` (only `text`, `tspan`, `title`, `desc` do); motion flags and responsive props (`sm:width=`) on a part are `UNKNOWN_PROP`; a clickable part without `aria-label=` or a `title` child is a warning (`SVG_UNNAMED`).
- Prerendered and server-rendered HTML keep the attributes' case (`viewBox`, `linearGradient`).
- `art test`'s `click "Name"` finds a part with `->` by its `aria-label`, as it finds a button.
- The editor offers `svg` among the elements.

## 0.3.6 (2026-12-17)

Two Postgres bugs found running a game built for Vercel against Postgres, as Vercel runs it.

- **`unique` holds when two requests come at the same moment.** The server read before writing, and on Postgres two requests could both read "free" and both write (two players took the same seat in a room, 10 times out of 10). Each `unique` field, and the accounts' email, now has a UNIQUE index: the second write answers 409 like the check before it (`room "R1" is already used`, with `field`). On SQLite it also covers requests a server fn interleaves. If rows already repeat a value when a field becomes `unique`, the app still starts: a warning names the field, which keeps a plain index until the rows are fixed.
- **Postgres stores values too long to index.** Every field had an index, and Postgres refuses an index entry over about 2.7 KB: saving a 700 KB text answered 500 ("index row requires 700016 bytes"). A field that gets a value over 2 KB now stops being indexed, for good and in every instance (table `_noindex`); its rows are still found and sorted. The other fields keep their indexes.
- The tables are set up again once on the first start of 0.3.6 (to create the unique indexes).
- Where there is no WebSocket (Vercel without `ART_WEBSOCKET=on`), `POST /api/_live` answers `{ "pass": null }` instead of a 404, which the browser logged as an error on every page; the page goes to the event stream the same way.

## 0.3.5 (2026-12-17)

`live` data over a WebSocket, and only for what each page shows. Asked for by a real-time card game: a match room was reloaded by every write of every other room.

- **Each `data ... live` reloads only when someone else changes what it read.** While its expression runs, its reads are collected: the row of a `get(id)`, the `where` of a `list` or `count`, and for a server fn the apis it read (the server answers each server fn with an `x-art-reads` header). A change reloads the data whose `get` is that row, whose `where` its values match (before or after the change: a row that leaves a list reloads it too), whose server fn read its api, or whose rows show it through a relation. Before, every write anywhere reloaded every `data` of every page that had one `live`.
- **A WebSocket at `/api/_live`** (in `art dev`, `node dist/server.js` and `art test`; on Vercel with `ART_WEBSOCKET=on`, below). The page asks for a one-time pass with its cookie (`POST /api/_live`, a JSON request a cross-site page can't send), opens the socket with it, and tells the server what each live data read; the server says which data a change concerns, never the rows themselves. Rows of a `private` api are only followed by their owner, and an anonymous page can't follow `login` apis. No new dependency: the server side is a small RFC 6455 implementation (`runtime/ws.js`).
- **Where there is no WebSocket** (the server has none, as on Vercel by default, or a proxy doesn't pass upgrades and two tries fail) the page uses the event stream as before (`/api/_events`), which now names the apis that changed, so the data that didn't read them don't reload.
- **Reconnects catch up.** After each (re)connection every live data reloads once: a change made while the page was disconnected (Vercel closes a function's connections at its max duration, 300 s on Hobby) is no longer missed.
- With Postgres, each change goes between instances with the row's id and its short plain values (strings up to 200 characters, numbers, booleans), so an instance can match it against its own pages; a change too large for a NOTIFY reloads every read of its api. An instance of an older version that sends only the api's name is still understood.
- On Vercel `live` stays on the event stream unless `ART_WEBSOCKET=on`: then `art build --vercel`'s function is exported as an `http.Server` with the WebSocket on it, as Vercel documents for WebSockets. Not yet tried on Vercel itself (the test loads the function the way Vercel does); a page that can't open the socket falls back to the event stream. `ART_WEBSOCKET=off` keeps any server on the event stream.
- The connection closes 15 seconds after the last live data of the page is gone (another page is shown), so an idle tab doesn't keep a function running.
- `/api/_metrics` counts the open live WebSockets (`art_live_sockets`).

## 0.3.4 (2026-12-17)

Two bugs found by the game.

- An effect made before an `if` (an `effect` block, which starts once the page is mounted) could empty what the `if` reads while the bindings inside it still ran in the same update: `if step >= 0 && box { text box.label }` threw "Cannot read properties of null (reading 'label')" and the rest of that update was lost (a counter and a button label stayed stale). It happened once the branch had opened again, because its bindings were then newer than the effect. Every effect now knows the `if`, `for` or `effect` it was made in, and waits for it when that one is due again in the same update; the `if` runs first and removes what it no longer shows. Apps worked around it with `box?.label` inside the `if`.
- `art dev` and `art test` load the local modules of server fns the way the build does: an import without its extension (`import { x } from "./rules"`), of a folder (`"./lib"`, its `index.ts`) or with `.js` for a `.ts` file now resolves. Node itself needs the extension, so a project that built and deployed fine stopped `art dev` with ERR_MODULE_NOT_FOUND as soon as a server fn used a module written that way (apps worked around it with `.ts` in every import).

## 0.3.3 (2026-12-16)

From the shop app on Vercel and Postgres.

- **Server helpers.** A top-level `fn` that uses `db` (directly or through another fn) is a server helper: server fns and jobs call it as a plain fn, with the same `db`, `me`, `fail` and `email`, and the compiler awaits the call and the helper's own `db` calls. The same write (a balance, a stock movement) used to be copied into every server fn that made it: a top-level fn with `db` was `UNDEFINED_NAME` (E1001), and passing `db` to it was `DB_VALUE` (E1041). A page or component that calls a helper gets `SERVER_ONLY` (E1043), with the fix: call a server fn that calls it. A helper called inside a callback is `DB_IN_CALLBACK`, as a `db` call is. A `fail()` in a helper ends the server fn that called it.
- A parameter or `let` with the same name as a page's fn no longer stops a top-level fn from running on the server: `fn label(quien) { ... }` was said to read the client fn `quien`, and a server fn that called it failed `art check`.
- The default Content-Security-Policy allows WebAssembly (`'wasm-unsafe-eval'`), still not `eval`: a library that compiles WebAssembly (a barcode reader, a PDF tool) failed in production with "WebAssembly.instantiate(): Refused to compile", while `art dev` ran it. Serve its `.wasm` from `public/`.

## 0.3.2 (2026-12-16)

Bugs found by two apps built on 0.3 (a game and a shop app on Vercel and Postgres).

**Runtime**
- An inner `if`, `for` or binding no longer runs again after the `if` around it has turned false: `if p { if !p.free { ... } }` threw "Cannot read properties of null (reading 'free')" when `p` became null, if the inner condition had subscribed again after the outer one, or read a computed of `p` used above the `if` (apps worked around it with `for y in (x ? [x] : []) key ...`). Effects now run in the order they were created, so an `if`, `else if` or `for` removes what it no longer shows before any of it (text, attributes, conditions, a child's computeds) reads the new value.
- Links that appear after a navigation get `aria-current="page"`: the router marked the links once, when a page was shown, so a section's sub-menu shown by the page's `mount` stayed unmarked, and a link whose `to` changed kept its old mark until the next navigation. Each `link to=` now keeps its own mark against the page shown. A link to another site's home is no longer marked on `/`.

**Accounts and server**
- Accounts: the rules of `password` (`password: String min=8 max=100`) apply to the password a person types (sign-up, reset, a change), never to its stored hash. The hash is 104 characters, so with `max=100`, changing any other field of an account (`api.users.update`, a server fn's `db.users.update`, confirming the email) failed with "invalid password: expected at most 100 characters". A `max` under 48 or a `match=` also made OAuth sign-ins fail on the password the server makes up. A typed password is always hashed, even one that looks like a hash.
- `api users: User private`: a new account is its own owner (sign-up, OAuth, the first account), so the person reads and changes their own row through `api.users`. Sign-up with `owner: ID` failed ("invalid owner: expected ID, got null"), and with `owner: ID?` the row had no owner, so `api.users.get(me.id)` was a 404. Accounts created before keep working: their user sees them, and their next change gives them their owner. The client can't choose the owner at sign-up; a server fn can (`db.users.create({ ..., owner: me.id })`), and every user still sees their own account.
- A server fn with a parameter named `email`, `me`, `db` or `fail` (`server fn invite(email)`) stopped the server with a SyntaxError (duplicate parameter). The parameter now hides the built-in, as in JavaScript.

**Language and checker**
- Escapes in strings and templates mean what they mean in JavaScript. `\u00a0`, `\x41` and `\u{1F600}` were read as the letters after the backslash: `button "＋\u00a0Producto"` showed "＋u00a0Producto" in the app, and `art fmt` wrote it that way into the file. `\b`, `\f` and `\v` work too, and a backslash at the end of a line continues it.
- `art check` knew too few web globals: `fetch(url, { signal: AbortSignal.timeout(6000) })` in a server fn was `UNDEFINED_NAME` (E1001). It now knows `AbortSignal` and the other globals that browsers and Node 24 share (`Event`, `EventTarget`, `DOMException`, `encodeURI`, `TypeError`…, the streams, `BroadcastChannel`, `MessageChannel`).
- `title=` (the tooltip) goes on any element, as `id` and `class` do: `button "+" title="Add one"` was `UNKNOWN_PROP` (E2002). `tag=` on a `td`, `th`, `button` or `link` is still an error (a cell is always a `<td>`), now with the fix: `td x bold`, or `td { text x tag=strong }`.
- `input x type=range` binds a Number, as `type=number` does. It set the state to a string ("7"), so `x + 1` was "71".
- `NOT_BINDABLE` (E2006) on a `computed` (`select total options=...`) says what to write: a `state` that starts from it (`state picked = total`, plus `effect { picked = total }` to follow it), bound, with the change handled in `->` or `on:change=`.

**Tools**
- `art fmt a.art b.art c.art` formats every file and folder given; it formatted only the first (`--write` said "formatted a.art" and left the others as they were). Without `--write`, several files print each under a `--- file` line.
- `art fmt` keeps the text of strings and templates as written: no-break and other Unicode spaces, escapes, a literal tab (a single-quoted string still becomes double-quoted). It also keeps the parentheses after `if`, `while`, `for ... in` and around an element's content when what's inside starts with a regex: `if (/x/.test(s))` became `if /x/.test(s)`, which didn't parse. The others it drops there (`for x in (a ? [a] : [])`) mean the same without them.
- `art <command> --help` (or `-h`) prints that command's usage and does nothing else, and so does `art help <command>`. `art test --help` ran the whole suite, `art fmt --help` printed the project formatted, `art dev --help` started the server and `art init -h` created a project named `-h`.
- `art test --grep "torneos"` runs only the tests whose name has that text (in any case), and the summary says how many it skipped. A name written where the path goes (`art test torneos`) says to use `--grep`.
- `art test`: `click "Label"` also finds an element the app made clickable that isn't a button, when no button has the label: `item "x" -> ...`, `tr ... on:click=...`. A table row with `on:click` and an aria-label but no `role="button"` couldn't be clicked. The error now lists those elements after the buttons, and an aria-label with a no-break space matches like the text does.
- `art dev` rebuilds when a `.ts` or `.js` module the app or a server fn imports with `use` changes, or a file that module imports, also outside `src/`; a `.css` or `head.html` at the project root counts too. Server fns get the new code: their local modules are imported again, where Node kept the first copy until a restart. A module that fails to load is shown like a compile error instead of stopping the server, and a `.art` file with "dist" in its name is no longer ignored.

## 0.3.1 (2026-12-16)

From the first deploy on Vercel itself (0.3.0 was tested against a local copy of Vercel's routing).

- `art build --vercel`: the pages are rendered on the server on Vercel too. The function's folder had no `package.json`, and Vercel's Node, which doesn't guess the module format, loaded `app.js` as CommonJS: each page logged "server rendering failed" and was sent empty, to be drawn in the browser. The function now carries `{ "type": "module" }` (never served), and the test loads it on its own the way Vercel does.
- Postgres: a `DATABASE_URL` with `sslmode=require` (Neon's, and most hosts') no longer logs pg's "SECURITY WARNING" on every start. pg 8 already checks the certificate for that mode; the server now names it `verify-full`, which keeps the same checks.

## 0.3.0 (2026-12-15)

Postgres and Vercel, from an app that had to run on Vercel's free plan (no disk to keep SQLite on).

- **Postgres:** with `DATABASE_URL` (and the app's `pg` package: `npm install pg`), the data goes to Postgres instead of SQLite, in `art dev`, `dist/server.js` and on Vercel. Nothing in the code changes: each api is a table with the row as JSON, created, migrated and indexed when the server starts. Queries answer as SQLite's (a test runs the same requests on both and compares): text compares and sorts in byte order, empty values first going up. Several instances can share the database: they set up the tables one at a time, a `server job` runs once per interval among them, `live` changes reach the pages of every instance (`LISTEN`/`NOTIFY`), and uploads are kept in the database when there's no bucket. `ART_PG_SCHEMA` puts an app's tables in a schema of its own; `art test` always uses a fresh SQLite database, never the one in `DATABASE_URL`.
- **`art build --vercel`:** Vercel's Build Output API in `.vercel/output`: the built files on its CDN, and one function (Node 24) for the api, the pages rendered with their data and the jobs, which Vercel Cron calls on the new `/api/_jobs` (it only runs the jobs that are due). The guide is in docs/DEPLOY.md.
- **Calls to `db` are awaited** where they are written: `db.users.count() > 0` in a server fn compiles as `(await db.users.count()) > 0`, since Postgres answers over the network. Code written for 0.2 compiles as it was, except two things that were never awaited and are now errors with the fix: a `db` call inside a callback (`DB_IN_CALLBACK`, E1042), as in `old.forEach(i => db.items.remove(i.id))`: write `for i in old { db.items.remove(i.id) }`; and `db.<api>` passed around or kept in a variable (`DB_VALUE`, E1041), as in `page(db.items, ...)`: call `db.items.list(...)` where it is and pass the rows.
- `db.<api>.get(id)` in a server fn answers `null` only for a row that doesn't exist; a failure of the database is an error, no longer `null`.
- `search` escapes `\` as well as `%` and `_`, and on SQLite those three were searched as wildcards (the escape was never declared); now they are searched as written.
- The server runtime (not part of the package's public api) changed shape: `createApi` is async, and `createHandler` is the whole app as one handler, which `serve` puts behind Node's server.
- A theme saved with `setTheme` is applied before the page is first painted. It was applied when `app.js` ran, so a visitor who picked dark on a light system saw every page load light and then switch (on artscript.dev too). The built page carries a one-line script in its `<head>` for it, and the server's Content-Security-Policy allows that script by its hash, so the CSP stays strict (`docs/DEPLOY.md` gives the hash for a CSP of your own). The page also declares `<meta name="color-scheme" content="light dark">`: on a dark system the browser's blank page before the first paint is dark, not white.

## 0.2.19 (2026-11-04)

From the retries in a measurement of the 50 tasks (replayed on the stored answers: 4 of its 5 retries are gone, nothing else changed):

- An `api`, `server` or `auth` call in a `try` is awaited: `try { api.users.create(o) } catch (e) { ... }` compiles as `await api.users.create(o)`, so its error reaches the `catch`, and `art fmt` writes the word. It was the error `NOT_AWAITED` (E1025), which had only that one fix and cost a retry each time.
- `api.posts.list({ include: ["post.author"] })`, a path written from the row itself, means `["author"]`. The spec's example now names what it lists (`api.comments.list`), since it read as if it were this case.
- The tree-sitter grammar (highlighting in Zed, Neovim and Helix) reads a `const` at the top level; it was a parse error, and agents are told to keep constants in `config.art`.
- The package description says what apps ship today: about 8 KB of JavaScript, not 5.

## 0.2.18 (2026-11-04)

- `art build --demo`: a `server job` that came due while the page was closed runs before the page's first requests are answered (they wait 2 s at most). Before, it ran a second after the page opened: a visitor coming back after weeks saw an empty dashboard until reloading, with the job's new data already stored.

## 0.2.17 (2026-10-26)

- `art build --prerender`: links and `navigate` to the app's pages end in `/` (`/about/`, `/docs/?tab=cli`), the address of the `about/index.html` the build writes. Static hosts answered `/about` with a redirect, so every internal link cost a visitor a round trip and showed in Google Search Console as "Page with redirect". Files, api paths and pages with params keep the address as written; a build without `--prerender` is unchanged.

## 0.2.16 (2026-10-23)

From building a Spanish-language static site with 0.2.15 (chipaclub, GitHub Pages, prerendered):

- A page's language: `meta lang="es"`. The prerendered page is `<html lang="es">`, the visitor's browser updates it between pages, and a server-rendered page carries it too. When a layout sets it (or every page that sets one agrees), the app's shell uses it; otherwise `en`. Screen readers pronounce the page in its language and search engines see it (WCAG 3.1.1).
- `meta` also takes `imageAlt=` (`og:image:alt`), `siteName=` (`og:site_name`), `locale=` (`og:locale`), `themeColor=` (`theme-color`) and `jsonld=(obj)`: structured data as `<script type="application/ld+json">`, built from the app's own data, in the prerendered page and kept (not doubled) when the app starts; it leaves with its page. A prerendered page with a PNG, JPEG or GIF `image=` from `public/` gets `og:image:width` and `og:image:height`.
- `head.html` at the project root goes into every page's `<head>` as written (a verification tag, a font preload), in `art dev`, `art build` and the prerendered pages.
- `input`, `textarea` and `select` take `autocomplete` (phones autofill a checkout; WCAG 1.3.5) and `name`; `input` and `textarea` take `inputmode` (`numeric`, `tel`...). `image` takes `loading` (`lazy`), `decoding`, `fetchpriority`, `srcset` and `sizes`. They are written as attributes, so the prerendered HTML has them; a word value needs no quotes (`loading=lazy`) and a wrong one is an error with the fix.
- `title` and `text` take inline children, to style a word inside a heading: `title tag=h1 { text "Your "; text "club" class="hl" }` (it was NO_CHILDREN).
- `art fmt` keeps the author's layout, as 0.2.15 meant to: a call, an arrow's block, an array or an object written over lines stays over lines (arguments hug the call: `new X(e => {` ... `}, { threshold: 0.1 })`, `[` ... `].join("\n")`, `await fetch(url, {` ... `})`), a trailing comma stays, a list written one item per line stays that way, and the blank lines the author left between declarations, members, statements, view nodes and comment blocks stay (one at most). An arrow called in place keeps its parentheses when it breaks over lines (`(() => { ... })()`); before, it lost them.

From a second report on the same site:

- `link "Plans" to="#plans"` and `navigate("/#plans")` on the current page scroll to `id="plans"` and move the focus there. Before, the page was mounted again: its state reset and its entrance animations played again. Opening a page at `/#plans` scrolls there too; any other page change starts at the top.
- A prerendered page no longer plays its entrance animations (`animate=`, `reveal`) again when the app starts over it: what the visitor already sees stays put, and what appears later (scrolling, another page) still animates. The largest content paint isn't delayed by an animation that starts from transparent.
- `art test`: `respond "https://api.example.com/*" [200] [{ "ok": true }]` answers the requests to that address for the rest of the test. A request to another origin without one fails with the step to add: a test never reaches a real service (a form that emails sent mail on every run). Labels with a no-break space (`Intl` money: `10,00 €`) match the same text typed with a space.
- An image with `width=` keeps its proportions when the page is narrower than that width (`height: auto`).
- `art build --site https://me.github.io/repo/` implies `--base /repo`. `app.css` is minified in a production build; a lifted `@charset` is written first.
- `meta theme="light"` (`light|dark|auto`): the page's colors whatever the system's dark setting says; in the prerendered page too (`<html data-theme>`).
- `art check` warns `CSP_BLOCKS` (W1054) in an app with a server when a `.art` file fetches another site or a project stylesheet `@import`s a remote one: the server's Content-Security-Policy blocks both in the browser (it passed in `art dev`).
- `on:input` and `on:change` on a bound field run after the binding: `input q on:input=search()` reads the new `q` (it read the one before, so a search started one keystroke late, or never). The same for `select`, `checkbox` and the choice fields.
- Docs: a static-site recipe that emails a form through a form service (with a per-browser limit, a hidden field for bots and a test that never sends mail); the `#app` container (`#app { max-width: none; padding: 0; }` for full-width sections); `dist/` served by any static server for screenshots.

## 0.2.15 (2026-10-23)

From a report on an app built with 0.2.14:

- `art fmt` keeps `const` as written (at the top level or in a component; it reads like a `computed`, as before), instead of rewriting it as `computed`. A `let` member is still written `computed`.
- `art fmt` keeps an object or array written with a line break after its bracket over several lines (one entry per line), and anything holding one; before, every literal that fit in 100 columns was joined into one line.
- `throw` is a statement (`throw new Error("...")`): it was an unknown name, and `art fmt` split `throw new Error(...)` into two lines, changing the code. Like `return`, it ends a branch for null narrowing.
- `art build --prerender --base /sub --site https://host/sub`: `og:image` had the base twice (`/sub/sub/og.png`). Canonical addresses and the sitemap were already right.
- A top-level `state` can start from a `const`, `computed` or `state` declared in another file. Files are read in alphabetical order, so `state cart = Object.fromEntries(PRODUCTS.map(...))` in `cart.art` failed when the app started (`Cannot read properties of undefined (reading 'v')`) with `PRODUCTS` in `config.art`, while `art check` passed. Top-level computeds and fns are now made first, and each state after the states its initial value reads.
- The agent instructions (the prompt on the site, `AGENTS.md`, the Claude Code skill and the Cursor rule) tell agents to split an app into files from the start: pages in `app.art`, one component per file, the data people change in `config.art`, the tests in `tests.art`. `npx art upgrade` brings existing projects the new text.

## 0.2.14 (2026-10-20)

- `art build --prerender --site <url>`: every page gets its canonical address, `og:url`, `og:type` and a `twitter:card` (large when the page has an image); the sitemap lists addresses ending in `/` (the form static hosts serve without a redirect; before, every sitemap URL answered 301 on GitHub Pages) with the build date as `lastmod`; the not-found page is not given a canonical address.
- Fixed: a literal `tabindex=` compiled to `el.tabindex = ...`, a property browsers ignore (it's `tabIndex`): it never reached the page. It is now an attribute.
- The default `success` color meets WCAG AA contrast for text: `#15803d` on light (5.0:1, was 3.3:1), `#22c55e` on dark; success toasts take their text color from `--a-on-success`.
- `art test`: leaving a page (`open` in the middle of a test, or the end of a test) stops its pending requests while the page is still there, as a browser does. A stopped request is no longer counted as the page's error (`open` right after a click that saves something failed with `the page threw: ... The operation was aborted`), and happy-dom's report of each one (`DOMException [AbortError]` with its stack) is no longer printed.

## 0.2.13 (2026-10-17)

From the same app, after updating to 0.2.12:

- `art upgrade`: refreshes the agent instructions `art init` copied into a project (the three specs, the Claude Code skill, the Cursor rule and `AGENTS.md`), so an update reaches projects that already exist. `AGENTS.md` now has its ArtScript part between `<!-- artscript:start -->` and `<!-- artscript:end -->`: only that block is replaced and what the project wrote outside it stays. An `AGENTS.md` from before the markers is replaced; if the project had edited it, the previous one is kept as `AGENTS.md.old`. `art check` (and `art_check`) warns `INSTRUCTIONS_OUTDATED` (W1053) while a copy is older than the installed package, with the fix.
- `art fmt` keeps a page's `meta` at the top (it used to go below the members) and keeps the parentheses of a ternary used as content (`button (busy ? "Saving" : "Save")`).
- `art test --api <url> [--reset <path>]`: tests for an app with a server of its own. The page's api requests go to that server, from the page's origin so sessions work, and the tests see its answers and messages; `--reset` is POSTed before each test.
- `art test` no longer stops the whole run when the page throws: an error the page doesn't catch (a failed request in an event handler without `try`) fails the test it happens in, as `the page threw: ...`, and a request still running when a test ends is stopped while the page is there, instead of failing later without a DOM (`history is not defined`).
- `art test --api` forwards the requests with the page's `Host`, so a server that checks `Origin` or `Referer` against `Host` (CSRF) accepts the page's writes.

## 0.2.12 (2026-10-16)

Fixes from an app built with 0.2.11 (Node server + Postgres of its own, server rendering with `renderRequest`, Capacitor):

- `app.css`: an `@import` whose URL has a `;` (Google Fonts weights, `family=Fraunces:wght@400;500`) was cut at that `;` and broke the whole stylesheet without an error. The statement now ends at the first `;` outside quotes and parentheses.
- `app.css` takes the `.css` files of the folder holding the `.art` files (`src/` and below) and those at the project root, instead of every `.css` in the project: copies of the build inside native projects (Capacitor's `ios/` and `android/`) were bundled again (an `app.css` of 896 KB). Without a `src/` folder, the whole project as before, minus `public/`, `ios/` and `android/`.
- `use` of a local module: its exports are read again when it (or a module it re-exports from) changes. In `art dev`, adding an export to a `.ts` file gave a false E1051 UNKNOWN_EXPORT until the server restarted.
- `art fmt`: an arrow returning an object, in a line too long for 100 columns, lost its code (`... }` and `defined))` on the next line) when the object alone fitted; it now breaks the object over lines.
- `renderRequest` (server rendering from your own server): `apiFetch` can use the global `fetch` (also after an `await`): it gets the real one, not the page's, which made every render hang. `apiFetch(url, init, nativeFetch)` also receives the original fetch, and `renderRequest` documents its arguments and result.
- `art test`: `click "Label"` finds a button by its text or by its `aria-label`, also when it has text (a button whose text changes can be clicked by a fixed `aria-label`). The error lists both.
- Static files: `.mjs` (and `.map`, `.webmanifest`, fonts, `.avif`, `.gif`, audio, video, `.wasm`) are served with their content type, by `art dev` and by `dist/server.js`, from one map (`runtime/mime.js`).
- The rule about `.ts` files is inverted, word for word in `AGENTS.md`, the Claude Code skill, the Cursor rule, both specs and the site's prompt (a test keeps the copies equal): write everything in `.art` (data, constants, helpers, formatting with `Intl` and `Date`, and calls to an npm package when one is needed); imperative code goes in a `.ts` file instead (the DOM or a canvas, heavy loops such as an animation or physics loop or a parser, a library that owns its element). Measured on three models (see `benchmarks/eval/rules/README.md`): sample data and formatters went from `.ts` in every answer to `.art`, canvas engines stayed in `.ts`, Sonnet −21% per solved task.
- `art check` warns (`MODULE_COULD_BE_ART`, W1052; also in the editor and `art_check`) when a local `.ts`/`.js` module imported with `use` only holds data and functions: no DOM or canvas, no loops, no class, not configuring a package it re-exports. Warnings don't stop the build; `art check --ai` prints them with `"severity":"warning"`.
- Destructuring in `fn` and arrow parameters, `let` and both kinds of `for`: `({ name }) => name`, `fn f({ a, b = 1 })`, `let [first, ...rest] = xs`, `for [k, v] in Object.entries(o)`, `for { name } in people` (defaults inside a pattern are literals; anything else is an error with the fix). `ref x = value` is accepted at the top level too (a shared variable, written as `state`). The tree-sitter grammar knows the patterns.
- `link` takes the `bold` flag (measured: models wrote `link t.name to=... bold` in seven answers, each a retry).
- Tolerances from the same measurement: a prop value in JSX braces when it isn't an object literal (`to={"/p/" + id}`, `style={`...`}`), and several declarations in one `let`/`const` (`const w = 400, h = 300`).
- Tolerance: `use "./data.art" { X }` (importing between `.art` files, as in JavaScript) is accepted and dropped by `art fmt`: every declaration of a `.art` file is already visible from the others. Measured: with the new rule an agent split data and formatters into `.art` files and wrote these imports, which cost a retry.
- A top-level `fn` or `const` that doesn't touch the page (a state, `api`, `navigate`, the DOM) runs in `server fn`s too: the page and the server share one price or validation function. One that does touch the page is an error that says what it reads. A `use` whose names only server fns mention (a Node-only package like `pg` or `node:crypto`) stays out of the browser bundle, which it used to break.
- Docs: the spec's `use` example is a module that earns its place (`use "./sim.ts" { step, draw }`) and the spec shows what goes at the top level of a `.art` file (constants, data, a cache, formatters as `fn`); the JavaScript libraries guide and the dates-and-money recipe write formatters in `.art`.
- `live`: after sign-up, login or logout the event stream is opened again with the new session, so a server that sends each user only their events keeps working. ArtScript's own server sends every stream the name of the api that changed and each page reloads with its current session, so it wasn't affected.

## 0.2.11 (2026-10-13)

- Security (thanks to @hercase, #2): the links in verification and password-reset emails point to `ART_ORIGIN`, never to the `Origin`/`Host` a request claims (a request with a forged host could have made the token travel to another site); without `ART_ORIGIN` only a local address is used, with a warning. `ART_ORIGIN` is documented in the deploy guide.
- Robustness (thanks to @hercase, #1): a malformed URL or escape (`GET http://[x`, `/%E0%A4%A`) answers 400 instead of ending the server; an error in one request answers 500 instead of ending the process. `art dev` too.

## 0.2.10 (2026-10-09)

- Tolerances from the measurements: `in` and `instanceof`; a `fn` declared inside a block (as models write inner helpers) is a `let` with an arrow; icon names as models write them (`"ArrowRight"`, `"arrow_right"`); a `let` named by a callback in its own initializer; `reveal { }` written as an element says it is a flag.
- The eval's browser has a working IntersectionObserver (scroll reveals and count-ups run) and a motion-heavy landing task reported in its own table.
- Motion without code, on every element: `reveal` (appears when scrolled into view, siblings one after another), `animate=rise|fade|zoom|slide-left|slide-right|pop` with `delay=` and `duration=` (ms), `stagger` on a container, `hover=lift|grow|glow`. Pure CSS plus one shared IntersectionObserver; reduced-motion settings are respected; a prerendered page shows everything without JavaScript. Bad values are errors with the fix. `art add MeshBackground Particles Marquee Counter`: an animated gradient, floating dots on a canvas, a scrolling strip and a count-up number, as source.
- `npm create artscript` always uses the latest `@artscript/core` (`create-artscript` 0.2.1): before, npx could reuse an older copy it had cached and the new project got an old version range.

- Tolerances from what the models wrote: `async fn` and `async x => ...` (the word is dropped: a fn or arrow with `await` is async by itself), `api x: M login private` (the strongest word wins), `event` available in `->` actions.
- Checker: an `api`, `server` or `auth` call inside `try` without `await` is the error NOT_AWAITED with the fix (its rejection would skip the `catch`). A page may name a state `query` or `params`. `input` takes `type=search|tel|url|color|range|time|datetime-local|month|week` too.
- The core spec's main example is a plain app (local state), with the server version as the next step; it also spells out accounts (`api users` + `auth users`), `await` inside `try`, the test steps and what a `File` field holds. In the eval, an app that declares an `api` gets its server whether or not the task is full-stack, as `art dev` would.

- New projects get `ARTSCRIPT-CORE.md` (`docs/SPEC-CORE.md`, ~1,900 tokens): the structure of the language with a whole app as the example, enough for a small app or a canvas one; `ARTSCRIPT.md` stays what the agent instructions say to read first (measured on the 50 tasks, the core spec gives the same results at the same cost). Together with an explicit rule in `AGENTS.md`, the Cursor rule and the Claude Code skill (heavy imperative code goes in a `.ts` file imported with `use`), the imperative task of the cost eval went from costing 37–83% more than React to parity or less with the three models, at the first attempt and with React-level thinking (see the benchmarks page). The 50-task tables were measured with the full spec and are not re-measured.
- The eval takes `--spec-file <path>` and `--art-rules <path>` to measure other specs and project rules.

## 0.2.9 (2026-10-09)

- Guidance, in the spec, `AGENTS.md`, the Cursor rule, the Claude Code skill and the site's prompt: heavy imperative code (a physics loop, a parser, canvas drawing) goes in a `.ts` or `.js` file imported with `use`, where it is plain JavaScript with no restrictions; ArtScript is for what it shortens (pages, state, the api, forms, lists, tests). The status page says where the saving is and where it isn't.
- The cost eval has an imperative task (`imp-particles`: a canvas with gravity, walls and elastic collisions), reported in its own table, so that case has a number too. The simulated browser now gives canvases a recording 2D context and paces `requestAnimationFrame` at 60 fps.

## 0.2.8 (2026-10-09)

- Fixed: assigning a field of a `fn` parameter or of a computed's item (`fn move(d) { d.x++ }`) notified every state of the app on every assignment, which re-ran every effect; in a loop that runs per frame it froze the page. Now the runtime notifies only the states that hold the mutated object, once per flush, and an object no state holds (a local of a physics loop) notifies nothing.
- `art fmt` keeps long objects, arrays and calls readable: one entry per line past 100 columns (a list of plain values fills each line), and an arrow with several statements always breaks over lines. Before, a 10,000-character dictionary ended up on one line.
- `art patch` rewrites only the files an operation changed; the others are left exactly as they are.
- `art build --prerender` and server rendering: a `mount` that fails asynchronously, or that uses `canvas.getContext`, `matchMedia`, `requestAnimationFrame`, observers or `getComputedStyle`, no longer stops the build (inert stand-ins on the server).
- `@import` and `@charset` in a project's CSS are lifted to the top of `app.css`, where CSS requires them (a Google Fonts import was silently ignored).
- Checker: typed arrays (`Uint8Array`...) and other browser globals are known; `tabindex` is accepted on any element; a `let` arrow may call itself (`let tick = () => requestAnimationFrame(tick)`); `tag=` takes `pre`, `code`, `kbd`, `dl`, `dt`, `dd`, `ul`, `ol`, `li`, `details`, `summary` and a few more.
- New projects have `@happy-dom/global-registrator` in their devDependencies, so `art test` works out of the box.
- `break` and `continue` in loops (`break` outside one is the error BREAK_OUTSIDE_LOOP), and the bitwise operators `& | ^ ~ << >> >>>` with their compound assignments. Number literals keep the form they were written in (`0xff`, `1e3`).
- The spec says that `fn`, `let` and `ref` compile to plain JavaScript and that a `let` member is a `computed`.
- New projects recommend the ArtScript extension for VS Code and Cursor (`.vscode/extensions.json`): the editor offers to install it when the project is opened. The extension (0.2.7, `editors/vscode`) now has file icons for `.art`, snippets, and highlighting for every element.

## 0.2.7 (2026-10-07)

- Lists render faster and use less memory. A `for` whose rows are elements, text and bindings (no `if`, nested list, component or icon inside) is compiled to a template built once and cloned per row, so rows share their attributes in the browser and cost one call instead of one per node. In the runtime: a row's effects keep their sources in a field instead of a Set, scopes link what they dispose instead of holding an array, single-element rows need no marker comments or fragment of their own, new rows next to each other go into the page in one insertion, text bindings are an effect with no closure around them, and click handlers are delegated to one listener on the document (a list of thousands of rows registers none; `event.currentTarget` is still the element). Measured with js-framework-benchmark's harness against Solid on the same machine: memory after creating 1,000 rows 3.39 → 2.7 MB (Solid 2.7), creating 10,000 rows 1.20× Solid → 1.05×, clearing rows now faster than Solid.
- Disposal of a scope runs last-registered first.

## 0.2.6 (2026-10-03)

- README on npm: the current status (it still said "v0.1, MVP foundation"), the one-prompt start and the author. No code changes.

## 0.2.5 (2026-10-03)

- Every scalar field of a model gets an index (and `owner` for private apis), created on start and dropped when the field goes. `where`, `sort`, `unique` checks and private scopes no longer scan the table: measured on 64,000 rows, an insert with a `unique` field went from 3.3 ms (growing with the table) to 0.3 ms (constant); `where` and `sort` answer in 2 ms. `search` still scans (it is a LIKE).
- The session cookie is `Secure` when the request came over HTTPS (`x-forwarded-proto: https` from the proxy, or TLS on the server itself).
- `use "./x.ts"` where `x.ts` imports a package that isn't installed: the error names the package and the fix is `npm install <package>`, instead of "module './x.ts' not found".
- New projects get a Claude Code skill (`.claude/skills/artscript/SKILL.md`) next to `AGENTS.md`, `CLAUDE.md` and the Cursor rule.

## 0.2.4 (2026-10-03)

- The runtime's styles ship in `app.css` (first, in their cascade layer) instead of a `<style>` added by JavaScript: the first paint has them, and an app with a strict `style-src 'self'` policy works when it uses no responsive props or `style { }` blocks (those still add rules at runtime). js-framework-benchmark's CSP check passes.
- `link ... target="_blank"`; `meta image=` gets the app's base path.

## 0.2.3 (2026-10-02)

- `art build --demo`: a full-stack app published as static files. The api, accounts and server fns are bundled in and run in the visitor's browser with the server's rules (validation, access, relations, `private`, `readonly`, jobs), keeping the data in that browser. For demos and examples on any static host, with no server to pay for; `art build` still makes the real one. Tests send the same requests to the server and to the demo backend and compare the answers.

## 0.2.2 (2026-10-02)

- Fixed (a 0.2.1 regression): a dynamic `class=(expr)` was missing from prerendered and server-rendered HTML.
- `h1`–`h6` and `p` (from `tag=`) have no default margin, like `title`; `novalidate` is in the static HTML; the build's size table shows the prerendered pages.
- A `title` looks the same whatever its `tag=` (`title "Orders" tag=h1`).
- `server job`: when each job last ran is stored, so on a server that restarts or sleeps an `every "1d"` job still runs once a day (it used to wait a full interval after every start).
- `art test`: `see`/`notSee` ignore what is `aria-hidden`; `link` finds links by their `aria-label` too. `globalThis` is known to the checker.

## 0.2.1 (2026-10-02)

From building three apps with the published package (a shop, a backoffice, a landing page):

- `aria-*` and `data-*` on any element (`button "Menu" aria-expanded=open`), and `tag=` on texts and containers for the HTML element (`title "Plans" tag=h1`, `column tag=nav`). `form ... novalidate`.
- The runtime's base styles and the rules of responsive props are in a cascade layer (`@layer art`): any rule of your own CSS wins, whatever its specificity (before, `.footer-grid { grid-template-columns: ... }` lost to `md:cols=4`, and `:root { --a-bg: ... }` to the dark theme).
- Fixed: `style="..."` together with `gap`/`pad` crashed (and replaced the element's styles; it now adds to them); prerender wrote a string `style` as garbage; browser-only code in `mount` (an observer, `matchMedia`) aborted `art build --prerender`; a `class` on `icon` dropped its own class; links to a section of the current page (`/#plans`) were marked `aria-current`.
- Shared state: `state`, `computed` and `fn` written outside any component are one value for the whole app (a cart every page sees).
- `api orders: Order private readonly`: clients only read, server fns write (an order's total can't be forged over REST).
- Regular expressions (`/^\d+$/.test(x)`), computed keys (`{ [field]: msg }`), `try { } finally { }` without `catch`, `canvas`, `step`/`min`/`max` on `input`, `bold` on `td`, `matchMedia` and the observers known to the checker. A `ref` can be assigned (to keep a chart instance).
- Fixed: a closed `modal` with `gap` was visible; a custom `class` removed `primary`/`small`/`muted`, and written after responsive props it removed theirs; `art test` crashed when a server fn used a local module; a page behind `requires login` now goes to `/login?next=<where>`; `data x = server.fn()` of a list starts as `[]`.
- `art test`: `click`, `link` and `fill` wait for what they act on, buttons without text are found by their `aria-label`, and failures show more of the screen.
- `art build --prerender` writes `404.html` (the `"*"` page), links `public/favicon.*` from every page, and with `--site` makes `og:image` absolute.

## 0.2.0 (2026-10-02)

### Language
- `use` for npm packages and your own JS/TS modules, checked at compile time.
- Real routes: `page X "/products/:id"` with typed `params`, `query`, `"*"`, layouts with `slot`, `navigate()`.
- UI elements: `select`, `radio`, `tabs`, `checkbox`, `textarea`, `file`, `modal`, `table`, `list`, `badge`, `spinner`, `divider`, `video`, `audio`, `icon` (Lucide), `meta`; `label=` on inputs; `notify()` toasts.
- `on:<event>`, `ref`, `mount`, `effect`, `cleanup`; component children with `slot` and named slots; typed callbacks `Fn(User)`.
- Keyed lists (`for p in xs key p.id`) that keep their DOM; responsive props (`md:cols=3`).
- Assignable `computed`, two-way props, mutations through parameters update the screen, TS-style annotations and defaults accepted in params.
- `test "..." { ... }` blocks run by `art test`; steps find inputs by placeholder or label.
- Layouts inside layouts (`layout Docs layout Site`); a slot inside an `if` renders its page when it appears. Links to the current page get `aria-current="page"`.
- Accessibility: `role` on any element (`column role="main"`); a field without `label=` gets its `placeholder` as its accessible name. The website scores 100 in Lighthouse accessibility, SEO, best practices and agentic browsing.
- `link` takes children (a clickable card: `link to="/p/1" { card { ... } }`); `table` rows go in a `<tbody>`; an element's text next to its children updates without removing them; `link on:click=...` with no text parses.
- Faster updates: bindings write the DOM only when their value changed, and keyed lists move only the rows outside the longest unchanged run (a swap moves two rows, not all of them).
- Faster in-place updates: a callback over a state (`rows.forEach(r => r.done = true)`) notifies that state once instead of every state per item, and a list whose rows stayed in place skips reconciling ("update every 10th row" in js-framework-benchmark: 26.7 → 13 ms, 1.1× Solid).
- A row of a `computed` changed in place (`for t in open { button "x" -> t.done = true }`) now updates the state it came from.
- `table` renders inside a block of its own: a wide table scrolls sideways instead of stretching the page, and Chrome lays it out faster than as a direct child of a `column` or `card`. An empty `text ""` (an icon-font class) gets `aria-hidden="true"`.
- `for x in xs { }` (and `for x, i in xs`) in functions and actions; JavaScript's `for (const x of xs)` and `for (let i = 0; i < n; i++)` are accepted too.
- Accepted as models write them (from the pilot of the 1.0 measurement; `art fmt` writes the canonical form): lists and objects with one item per line and no commas, `fn save { }`, `let x = ...` in a component (a `computed`), `ref timer = null` (a `state`), `computed x = { ...statements }`, the content after a prop (`image alt="x" user.photo`), `title ... bold`, `auth users: User` (declares the api too), `auth users with password`, a page with the same name as a model, an app with no `page` (its root component is shown), and `else` in an `art patch` path without its `if`.
- Also accepted (from the Haiku run of that measurement): an action that names a function without calling it (`-> save`), `state x: File?` and `state xs: T[]` without a value, inline object types, `data x = [literal]` (a `state`), `view { }` around the view, `"Hi, ${name}"` in a plain string (a template), `["a" "b"]`, a block `computed` whose last expression is its value, `server fn` inside a page, a `component` named as a layout, `onAdd=(a, b) => ...` without parentheses, children in a `button`, and a list field left out of `create` (it starts empty).
- `while cond { }` and `try { } catch (e) { } finally { }`. A toast (`notify`) goes away when the user types or clicks again, not only after 4 seconds. The spec says how to tell validation errors apart (`e.details.field`, `e.status`).
- And from its second run: `auth User` (the model), `api`/`model`/`auth` written inside a page, members written among the elements, `Card()` and `Card(title="x", big)`, a flag on a component (`Badge big`), `=> save()` (an arrow without parameters), assigning a `ref`, `title ... danger`.
- A call written where an element goes (`navigate("/")` in the view) is its own error, with where it belongs. A write that fails outside a `try` shows a toast instead of failing silently.
- Fixed: an optional state narrowed by `if x == null { return }` didn't accept `x = null` afterwards.
- `use "x" { a as b }` renames an import. `URL`, `history`, `Blob`, `FormData` and other browser globals are known to the checker.
- `new` expressions (`new Chart(box, opts)`); `process` and `Buffer` in server functions; setting properties of a `ref` (`box.innerHTML = html`).
- A button with `->` inside a `form` only runs its action (it no longer submits the form too).

### Backend
- Field rules (`min`, `max`, `match`, `unique`), defaults, automatic migrations (`was=`), relations with `cascade`.
- `File` fields with uploads (local or S3/R2/MinIO), live data (`data ... live`), `server job ... every`, `email()`.
- Accounts: password reset, email verification, sessions that expire, `logoutAll()`, sign-in with Google and GitHub.
- Security defaults (CSRF, rate limits, CSP and headers, body limits) and `/api/_health`, `/api/_metrics`.

### Tools
- `art patch` accepts the variants models write and keeps comments; `art fmt` keeps comments.
- Every syntax error of a file in one compile; source maps; `art lsp` (errors, format, completion, definition, hover, rename) and a VS Code extension.
- `art mcp` (MCP server), `art add` (official components as source), `art init --template`, `art build --prerender --site`, self-contained `dist/server.js` with a Dockerfile.
- `docs/SPEC-EDIT.md`, a ~800-token spec for changing code.
- Server rendering per request: `dist/server.js` renders every page with its `data` loaded, as the visitor, embeds those responses so the browser doesn't fetch them again, and answers `requires login` with a redirect. `ART_SSR=off` turns it off.
- `art build` splits dynamic `import()` into chunks loaded on demand.
- An ArtScript implementation for js-framework-benchmark (`benchmarks/js-framework-benchmark`), passing its `isKeyed` check.
- Dev tools in `art dev` (Alt+A): every mounted component with its props, states, computed and data, live; states can be edited, updates flash on the page, and `__art.snapshot()` gives the same to the console or an agent. Not in production builds.
- A tree-sitter grammar (`editors/tree-sitter-artscript`) for highlighting in Zed, Neovim and Helix; CI checks that every `.art` file in the repository parses with it.
- Cost eval: 11 more tasks (50 in total) with reference apps in the five stacks: pagination, a sortable table, a stopwatch, a layout with routes, the query string, a multi-step form, inline editing, and full-stack edits, server-side logic, server-side search with pages, and accounts with private data. `node benchmarks/eval/check-refs.ts <task>` checks a task's references alone. `--checkpoint <name>` saves every finished run as it ends and continues from there.
- `art init` adds a Cursor rule (`.cursor/rules/artscript.mdc`).
- `art build --base /sub` for apps served under a subpath; same-page `#section` links scroll, and links to files that aren't routes load them.
- Several files may `use` the same names; the compiler also bundles for the browser without shims.
- The website is an ArtScript app (`website/`), with `llms.txt`, `llms-full.txt` and every guide as Markdown.

### Changes to existing code
- Indexing a list (`xs[i]`) is `T` instead of `T?`, as in TypeScript; `find()` and `get()` are still `T?`.
- `index.html` loads `/app.js` as a module that starts the app itself (no inline script).

## 0.1 (2026-09-30)

First version: `model`, `component`, `page`, `state`, `computed`, `fn`, the view, `api`/`data`, `auth`, roles, `server fn`, `art check --ai`, `art context`, `art patch`, `art fmt`, `art dev`, `art build`, and the cost eval.
