# ArtScript — Spec for AI

A web language that compiles to JavaScript. Files are `.art`. Expressions are JavaScript; only the structure is new.

## Declarations (top level)

```
model User {
  id: ID
  name: String
  bio: String?
  tags: String[]
}

component UserCard(user: User, onDelete: Fn, big: Bool = false) {
  ...members and view
}

page Users "/users" {
  ...members and view
}
```

- Types: `String Number Bool ID Email Date Fn Any File`, `model` names, `T[]` list, `T?` optional (may be null).
- Field rules, enforced by the server: `name: String min=2 max=50` (length; for a Number, its value; for a list, its size), `code: String match="^[A-Z]{3}$"`, `email: Email unique` (the database keeps it so even for two requests at the same moment). On the accounts' `password`, they apply to the password as typed (sign-up, reset, a change), never to its stored hash.
- Defaults: `stock: Number = 0` (a literal); `create` may omit the field.
- Files: `photo: File? max=2000000 accept="image/*"` (max in bytes). Pass the File from `file picked` straight to `create`/`update`: it's uploaded and stored as `{ url, name, type, size }` (`image post.photo.url`).
- Changing a stored model needs no migration code; a new required field needs a default (or `?`); a renamed one: `title: String was="name"`.
- `page Product "/products/:id"`: a component with a route; inside it `params.id` (String) and `query.tab` (from `?tab=`). `page NotFound "*"` catches unknown paths. Without a route: `/lowercase-name`.
- `meta title="..." description="..." image="/og.png"` in a page sets its title, description and Open Graph tags; also `imageAlt=`, `siteName=`, `locale="es_ES"`, `themeColor=`, `lang="es"` (the page's language: `<html lang>`, and the default of every page when a layout sets it), `theme="light"` (`light|dark|auto`: that page's colors whatever the system says) and `jsonld=(obj)` (structured data, built from the app's own data: `jsonld=({ "@type": "Store", name: SHOP })`). A `head.html` at the project root goes into every page's `<head>` as written (a verification tag, a font preload).
- `layout Main { ... slot ... }` wraps pages and stays mounted while they change (the only top-level layout applies to every page; `page X "/x" layout Main` picks one; `layout Docs layout Main` goes inside Main). Links to the current page get `aria-current="page"`. `link "x" to="/path"` and `navigate("/path")` change pages without reloading (`"#plans"` or `"/#plans"` on the current page scrolls to `id="plans"` and keeps the page). `notify("Saved", "success")` shows a short message (`info`, `success`, `danger`), above an open `modal` too. `page Admin "/admin" requires admin` (or `requires login`) only shows to them (others go to `/login` or `/`). `setTheme("dark" | "light" | "auto")`, `theme()`.

## Imports: `use`

```
use "date-fns" { format, addDays as plus } // npm package (install it with npm first)
use "canvas-confetti" as confetti       // default export
use "./sim.ts" { step, draw }           // your own .ts: code that drives a canvas or runs every frame

const TAX = 0.21                        // module level, shared by every component: constants,
const PEOPLE = [{ name: "Ana" }]        // data (literals may span lines), caches (`const cache = new Map()`)
fn toUSD(n) {                           // formatters and helpers are fns here, not a .ts module
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n)
}
```

- Imported names work in every component and server fn, typed `Any`: the checker can't verify them, and it warns (`MODULE_COULD_BE_ART`) about a local module that only holds data and functions.

## Members (inside component/page, before the view)

```
state count = 0                  // reactive; type inferred
state users: User[] = []         // explicit type
computed total = count * 2       // derived; assigning it overrides it until count changes
fn add(x) {                      // function; body = JS statements
  if x == "" { return }
  users.push({ id: crypto.randomUUID(), name: x, tags: [] })
}
```

- `state`, `computed` and `fn` written outside any component are shared by all of them (`state cart: Item[] = []`: one cart for every page). A top-level `fn` or `const` that doesn't touch the page (a state, `api`, `navigate`, the DOM) also runs in `server fn`s: one price function for the page and the server.
- Assigning to a `state` updates the UI: `count++`, `name = "x"`, `users.push(u)`, `user.name = "x"`, also through a fn parameter (`fn sell(p) { p.stock-- }`).
- A component that assigns its prop (`items = items.filter(...)`) changes the parent's state: pass a state (`List items=items`).
- No hooks, setters or manual dependencies.
- Statements: expression, `let x = ...`, `if cond { } else { }`, `for x in xs { }`, `for (let i = 0; i < n; i++) { }`, `while cond { }`, `break`, `continue`, `return`, `throw`, `try { } catch (e) { } finally { }`. Operators are JavaScript's, bitwise ones included (`& | ^ ~ << >> >>>`), and `in` / `instanceof`. Destructuring works in parameters, `let` and `for`: `({ name }) => name`, `fn f({ a, b = 1 })`, `let [first, ...rest] = xs`, `for [k, v] in Object.entries(o)`, `for { name } in people` (defaults are literals). `fn`, `let` and `ref` compile to plain JavaScript (no overhead in a loop); a `const` (at the top level or in a component) keeps its keyword and reads like a `computed`; a `let` member is written `computed`. Write everything in `.art`: data, constants, helpers and formatting (`Intl`, `Date` and string methods cover most of it); when you do need an npm package, call it from `.art` too (`use "pkg" { x }`). Imperative code goes in a `.ts` file instead: code that drives the DOM or a canvas, or runs heavy loops (an animation or physics loop, canvas or WebGL drawing, a parser), and the wrapper of a library that owns its DOM (a map, a chart). Not in `.ts`: mock data, constants, date or money formatters, small wrappers around npm functions. What you import from `.ts` arrives as `Any`: the checker can't verify it, and `art check` warns (`MODULE_COULD_BE_ART`) when a module could be ArtScript.
- For DOM libraries (charts, maps), timers and subscriptions:
  ```
  ref box                          // the element marked `canvas ref=box` (set before mount runs)
  ref chart                        // a ref also holds any value that isn't state
  mount {                          // once, when the view is in the page
    chart = new Chart(box, { data: points })
    cleanup { chart.destroy() }    // on unmount
  }
  effect {                         // re-runs when the states it reads change
    document.title = `${count} items`
  }
  ```

## Backend: `api` and `data`

```
api users: User                    // REST at /api/users: validated against the model, data stored
```

- The model needs an `ID` field (if `create` omits it, the server assigns it).
- Relations: `author: User` (or `tags: Tag[]`) in a stored model stores the id; writes take the row or its id, reads return the row (`post.author.name`; deeper with `api.comments.list({ include: ["post.author"] })`), `where: { author: id }` filters. Deleting a referenced row fails unless the field is `cascade` (`post: Post cascade`).
- Typed client in any component: `api.users.list(query?)`, `count(query?)`, `get(id)`, `create(obj)`, `update(id, changes)`, `remove(id)`.
- Query: `list({ where: { active: true }, search: "pan", sort: "-price", limit: 20, offset: 40 })` (`-` = descending; `search` matches text fields); `count({ where, search })`. Inside `data` they re-run when the states they use change (`offset: page * 20`).
- `data users = api.users.list()` loads on mount and **reloads by itself** after any write, login or logout. A list starts as `[]`, a count as `0`, `get` as `null` (`T?`). `users.loading` (until the first response), `users.error` (message or `null`), `users.reload()`. `... live` also reloads when someone else changes what it read: the row of a `get`, a row that matches (or matched) a `where`, any row of an api a server fn read (over a WebSocket, or server-sent events where one can't connect).
- `await` and `try { } catch (e) { }` work as in JS; `e.message` explains a validation error (`e.details.field` names the field; `e.status` is 409 when a `unique` value is taken).
- Access: `api notes: Note login` needs a session; `private` also scopes rows per user (the model needs `owner: ID`, filled in; an account of a private accounts api is its own owner, so `api.users` reads and changes your own row); `readonly` after it (`api orders: Order private readonly`): clients only read, server fns write; `admin`: anyone reads, admins write (accounts need `role: String`; the first account is "admin", later ones "user").
- `auth users` (the model needs `email: Email` and `password: String`): `auth.signup(obj)`, `auth.login(email, password)`, `auth.logout()`, `auth.logoutAll()`, `data me = auth.me()` (`T?`). `auth users with google, github`: `auth.loginWith("google", "/back/to?")` (the path is optional; if they don't sign in it comes back with `?auth=cancelled`, `expired` or `failed`).
- `auth.requestReset(email)` emails a link to `/reset-password?token=...`, a page that calls `auth.resetPassword(query.token, password)`. With `verified: Bool` in the model, sign-up emails `/verify-email?token=...` (`auth.verifyEmail(query.token)`).
- `server fn name(a, b) { ... }` runs on the server; call it as `server.name(a, b)` (also in `data`). Inside: `db.<api>` (no `await`: each call in the fn's body is awaited for you, so only call it there, never pass `db.x` around, and loop with `for` instead of `map`/`forEach`; not scoped per user), `me` (logged-in user or `null`), `fail("message", status?)` and `await email(to, subject, text)`. A top-level `fn` that uses `db` is a server helper: server fns (and jobs) call it as a plain fn, with the same `db`, `me`, `fail` and `email`, and its calls are awaited for you, so the same writes live in one place; a page can't call it (it calls a server fn that does). Called from an action, a server fn reloads the page's `data`; `server fn ping(id) quiet { ... }` doesn't (a heartbeat, a search).
- `server job cleanup every "1h" { ... }` (`s m h d`): on the server, with `db`, `fail`, `email`. `server hook paid(req) { ... }`: another service's webhook, at `/api/_hook/paid` (`req.method`, `headers`, `query`, `body`: its JSON or form, `text`: the raw body, to check its signature).

## View

One line per element: `tag content prop=value flag -> action { children }`

```
column gap=4 align=center {
  title "Users"
  text `Total: ${total}` muted
  input draft placeholder="Name" -> add(draft)
  button "Add" primary -> add(draft)
  if users.length == 0 {
    text "Empty"
  } else {
    for u, i in users {
      UserCard user=u onDelete=(id => users = users.filter(x => x.id != id))
    }
  }
}
```

| Element | Content | `->` fires on | Props | Flags |
|---|---|---|---|---|
| `text` | text, and/or inline `{ children }` | — | | bold muted small large danger |
| `title` | text, and/or inline `{ children }` (`title tag=h1 { text "Your "; text "club" class="hl" }`) | — | | muted small large |
| `button` | text | click | disabled | primary danger small |
| `input` | **state to bind** (two-way) | Enter | placeholder type disabled label autocomplete inputmode name | required |
| `textarea` | state to bind | — | placeholder rows disabled label autocomplete inputmode name | required |
| `select` | state to bind | change | **options** placeholder disabled label autocomplete name | |
| `radio` `tabs` | state to bind | change | **options** label | |
| `checkbox` | Bool state | change | label disabled | |
| `file` | state (`File`, or list with `multiple`) | change | accept label disabled | multiple |
| `modal` | Bool state (open) | — | gap pad align justify | |
| `image` | src | — | alt width height loading decoding fetchpriority srcset sizes | |
| `video` `audio` | src | — | video: width height poster | controls autoplay loop muted |
| `link` | text | — | to href target | muted bold |
| `badge` | text | — | | primary success danger |
| `icon` | Lucide name (`"check" "trash" "edit" "search" "user" "home"`...) | — | size label | muted primary success danger |
| `spinner` `divider` | — | — | | |
| `canvas` | — | — | width height | |
| `svg` > `g` `rect` `circle` `ellipse` `line` `path` `polygon` `text` `defs` `linearGradient`... | only `text` `tspan` `title` `desc` | click | any SVG attribute: `viewBox fill stroke stroke-width d cx r transform`... | |
| `row` `column` `card` | — | — | gap pad align justify | row: wrap |
| `grid` | — | — | gap pad align justify cols | |
| `form` | — | submit | gap pad align justify | |
| `list` > `item` | item: text | item: click | | item: muted |
| `table` > `tr` > `th` `td` | th/td: text | tr: click | | td: muted bold |

- All take `class style id title role lang dir translate aria-* data-*` (`title=` is the tooltip; `button "Menu" aria-expanded=open`); texts and containers take `tag=` for the HTML element (`title "Plans" tag=h1`, `column tag=nav`; default: `title` is an h2, `text` a span; a cell stays a cell: `td x bold`, `td { text x tag=strong }`); a field without `label=` is named by its `placeholder`. `style { .box { ... } }` in a component: CSS only for its elements. `.css` files in the project are bundled; theme: `:root { --a-primary: #e11d48; --a-radius: 4px; --a-font: Inter }` (also `--a-bg --a-fg --a-surface --a-border --a-muted --a-danger --a-success`; the defaults meet WCAG AA contrast in light and dark). The page sits in `#app` (`max-width: 960px; padding: 24px`): `#app { max-width: none; padding: 0 }` for full-width sections.
- Motion without code, as flags and props on any element (reduced-motion respected; a prerendered page shows everything without JavaScript):
  ```
  title "Nimbus" animate=rise                 // on mount: rise fade zoom slide-left slide-right pop
  button "Start" primary animate=pop delay=240 hover=grow     // delay/duration in ms; hover: lift grow glow
  grid cols=3 stagger {                       // children one after another
    card reveal hover=lift { text "Fast" }    // appears when scrolled into view
  }
  ```
  An animated background or a count-up are components added as source: `art add MeshBackground Particles Marquee Counter`; in a single file, write a `style { }` block with `@keyframes`.
- Conditional flag: `text t.title muted=t.done`.
- Drawings: `svg viewBox="0 0 100 60" aria-label="Field" { rect width=100 height=60 fill="var(--a-success)"; for p in players { circle cx=p.x cy=p.y r=3 aria-label=p.name -> pick(p) } }`. Attributes keep their SVG names (`stroke-width=2`) and take expressions; `if`/`for` work inside; `text "Label" x=50 y=55` inside an svg is SVG text, `image href="/logo.png" width=10 height=10` an SVG picture; a part with `->` is a button (focusable, Enter presses it) and needs `aria-label=` or a `title "..."` child. No HTML elements inside an svg, no motion flags on its parts (use `style { }` with `@keyframes`). Shapes are `svg` in `.art`; a `.ts` is for a canvas or a loop that draws every frame.
- `gap=4` and `pad=4`: 1 unit = 4px. `align=start|center|end|stretch`. `justify=start|center|end|between|around`. `cols=3`.
- `type=text|number|range|email|password|checkbox|date`. With `type=number` or `range`, `input` binds a Number; with `type=checkbox`, a Bool.
- `options=["S", "M"]` or objects (`value`/`id`, `label`/`name`); the state gets the option's value. `label="Email"` adds a visible label. `modal open { ... }` shows while `open` is true (Esc or the backdrop set it to false).
- `item`, `th`, `td`, `link` take text and/or `{ children }` (`link to="/p/1" { card { ... } }`).
- Prop values: literal, name, `a.b`, call, or `( expression )` in parentheses.
- Component: `Name prop=value`. Children `Card { ... }` go where it puts `slot`; `slot header` is filled by `Card { header { ... } }`. `onPick: Fn(User)` types a callback (`onPick=(u => ...)` gets `u: User`).
- Other events: `on:<event>=statement` with `event`: `card on:mouseenter=(hover = true)`, `input q on:keydown=(event.key == "Escape" ? q = "" : null)`.
- `for p in products key p.id { }`: rows matched by key keep their DOM and focus.
- Responsive: `grid cols=1 md:cols=3 lg:gap=6` (`sm md lg xl` = 640/768/1024/1280px; `cols gap pad`).
- Multi-statement action: `-> { a(); b = 1 }`.

## Tests

`test "adds a task" {` then one step per line, `}`; `art test` runs them in a simulated browser (`art test --grep "tasks"`: only those whose name has the text). Steps: `open "/path"`, `see "x"`, `notSee "x"`, `click "Label" [n]` (a button or `role="button"`/`"tab"` element by its text or aria-label; else an element with a click action, `item "x" -> ...`, `tr on:click=...`), `link "Label"`, `fill "Placeholder" "value"`, `press "Placeholder" "Enter"`, `select 0 "Option"`, `check 0`, `respond "https://api.example.com/*" [200] [{ "ok": true }]` (what a request to another site gets in this test: without it, such a request fails). Labels match with no-break spaces (`Intl` money) as spaces.

## Expressions

JavaScript: literals, `/regex/`, `` `template ${x}` ``, `a.b`, `a?.b`, `a[i]`, `f(x)`, `x => x * 2`, `{ a, ...b, [key]: 1 }`, `[...xs]`, `? :`, `??`, `&&`, `||`.
`==` and `!=` compile to `===` and `!==`. A line starting with `?`, `:`, `.`, `&&`, `||` or `??` continues the previous one. JS globals work (`Math JSON Date crypto fetch localStorage`...; in a server fn too: `fetch(url, { signal: AbortSignal.timeout(5000) })`).

## Rules the compiler checks

- `list.find(...)` and `api.x.get(id)` are `T?`: use `?.field`, `?? value` or `if x { }`.
- Inside `if x { }`, `if x != null`, `x && ...`, `x ? ... : ...` or after `if !x { return }`, `x` is no longer null.
- Objects passed as a `model` need every non-optional field and no extra fields.
- Unknown names, elements, props and flags → error with a suggestion.

## Changing existing code

Answer with a ```` ```patch ```` block instead of rewriting files: `replace Todos/column/title` with the new code indented below it; also `insert before|after <path>`, `append <path>`, `remove <path>`, `set Todos/column gap=6`, `add` (paths: `Component/tag/tag[n]`, `Component.member`, `Model.field`). The full format is in SPEC-EDIT.md.
