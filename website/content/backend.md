# Data and backend

The backend lives in the same `.art` files as the UI. `art dev` runs it next to the app, and `art build` bundles it into one Node file.

## Models

A `model` is a typed shape. Field types: `String Number Bool ID Email Date File Any`, other models, lists (`T[]`) and optional values (`T?`).

```art
model Product {
  id: ID
  name: String min=2 max=80
  sku: String match="^[A-Z]{3}-[0-9]{4}$" unique
  price: Number min=0
  stock: Number = 0
  tags: String[]
  photo: File? max=2000000 accept="image/*"
}
```

- **Rules** run on the server for every write: `min` and `max` (length for text, value for numbers, size for lists), `match` (a regular expression), `unique`.
- **Defaults** (`= 0`) let `create` leave the field out.
- **Changing a model needs no migrations.** A new required field needs a default (or `?`); a renamed one keeps its data with `was="oldName"`. Every schema change makes a backup of the database first.

## Apis

```art
api products: Product
```

One line serves `/api/products` with list, get, create, update and remove, validates every write against the model and stores the rows in SQLite (built into Node), or in Postgres with `DATABASE_URL`. The model needs an `ID` field; if `create` leaves it out, the server assigns one.

From any component, the typed client:

```art
api.products.list(query)
api.products.count(query)
api.products.get(id)
api.products.create({ name, sku, price, tags: [] })
api.products.update(id, { price: 10 })
api.products.remove(id)
```

`create` is checked against the model at compile time: a missing field, an extra one or a wrong type is an error before anything runs.

## Loading data

`data` loads when the component mounts and **reloads by itself after any write**, login or logout:

```art
data products = api.products.list({ sort: "-price", limit: 20 })
data total = api.products.count()
data product = api.products.get(params.id)
```

A list starts as `[]`, a count as `0` and `get` as `null`. Each has `.loading` (until the first answer), `.error` (a message or `null`) and `.reload()`. Add `live` to also reload when someone else changes the data:

```art
data messages = api.messages.list({ sort: "-sent" }) live
```

## Queries

```art
state search = ""
state page = 0

data products = api.products.list({ where: { active: true }, search, sort: "-price", limit: 20, offset: page * 20 })
data total = api.products.count({ where: { active: true }, search })
```

- `where` matches fields exactly.
- `search` matches the text fields.
- `sort` is a field, `-field` for descending.
- `limit` and `offset` page through the results.

Inside `data`, the query re-runs when a state it uses changes: typing in a search box or going to the next page just works.

## Relations

A field typed as another stored model keeps that row's id, and reads back as the row:

```art
model Author {
  id: ID
  name: String
}

model Post {
  id: ID
  title: String
  author: Author
  tags: Tag[]
}

model Tag {
  id: ID
  label: String
}

model Comment {
  id: ID
  post: Post cascade
  text: String
}

api authors: Author

api posts: Post

api tags: Tag

api comments: Comment
```

- Writes take the row or its id: `create({ title, author: me, tags: [] })`.
- Reads return the row: `post.author.name`. Deeper levels are opt-in: `api.comments.list({ include: ["post.author"] })`.
- `where: { author: id }` filters by the related row.
- Deleting a row that others point to fails with a clear message, unless the field is `cascade`, which deletes them too.

## Files

A `File` field takes the `File` from a `file` input. It's uploaded, checked against `max` and `accept`, and stored as `{ url, name, type, size }`:

```art
page NewProduct "/products/new" {
  state name = ""
  state photo: File? = null

  form gap=3 -> api.products.create({ name, sku: "ABC-0001", price: 1, tags: [], photo }) {
    input name label="Name"
    file photo accept="image/*" label="Photo"
    button "Save" primary
  }
}
```

Uploads go to the data directory, or to S3 and compatible stores (Cloudflare R2, MinIO) with the `ART_S3_*` variables.

## Server functions

Logic that must run on the server goes in a `server fn`. Call it as `server.name(...)`, also inside `data`:

```art
server fn restock(id, amount) {
  if !me {
    fail("Sign in first", 401)
  }
  let p = db.products.get(id)
  if !p {
    fail("No such product", 404)
  }
  db.products.update(id, { stock: p.stock + amount })
  return db.products.get(id)
}
```

Inside: `db.<api>` (not scoped to the user; write no `await`: each call in the fn's body is awaited for you, Postgres included), `me` (the signed-in user or `null`), `fail(message, status)` and `await email(to, subject, text)`. A top-level `fn` or `const` that doesn't touch the page (a state, `api`, `navigate`, the DOM) works here too, so the page and the server share one price or validation function; one that does is an error that says what it reads. A `use` that only server fns mention (a Node-only package like `pg`) stays out of the browser's bundle.

A server fn called from an action may have written something, so the page's `data` reloads when it answers. One that shouldn't (a heartbeat every few seconds, a search as they type) says `quiet`:

```art
server fn stillHere(roomId) quiet {
  db.rooms.update(roomId, { seen: Date.now() })
}
```

Other pages still hear what it writes through their `live` data.

## Jobs

```art
server job lowStock every "1d" {
  let empty = db.products.list().filter(p => p.stock == 0)
  if empty.length > 0 {
    await email("owner@example.com", "Out of stock", empty.map(p => p.name).join(", "))
  }
}
```

Intervals are `s`, `m`, `h` or `d`. Jobs have `db`, `fail` and `email`.

## Webhooks

When another service has to tell your app something (a payment went through, a form was sent), give it a `server hook`. This one is at `https://your-app.example/api/_hook/paid`:

```art
use "node:crypto" { createHmac }

server hook paid(req) {
  let expected = createHmac("sha256", process.env.PAY_SECRET).update(req.text).digest("hex")
  if req.headers["x-signature"] != expected {
    fail("bad signature", 401)
  }
  let order = db.orders.get(req.body.order)
  if order && !order.paid {
    db.orders.update(order.id, { paid: true })
  }
}
```

`req` has `method`, `headers` (in lowercase), `query`, `body` (the JSON or the form it sent, `null` for anything else) and `text` (the body as it came, which is what a signature is computed on). There is no `me`: anyone can call the address, so check the signature, or ask the service whether what it says is true before you act on it. Services repeat a call they think was lost: the second one has to do nothing.

It answers 200 with `{"ok":true}`, or with what you return (a text goes as it is, for services that want their own word back to check the address). `fail("message", status)` answers that status, and most services then try again later.

## Where the data lives

In development, in `.art/data/` inside your project (ignored by git). In production, in `dist/data/` (or `ART_DATA_DIR`): `art.db` is the SQLite database and `files/` the uploads. With `DATABASE_URL` (and `npm install pg`), in Postgres instead, in development and production alike: several instances can share it, and it runs on Vercel (`art build --vercel`). See [Deploying](/learn/deploy) for backups, volumes and Postgres.

A `db` call goes in the server fn's own body: `for p in db.products.list() { db.products.update(p.id, { stock: 0 }) }`. Inside a callback (`list.forEach(p => db.products.update(...))`) it wouldn't be awaited, and `db.products` passed to another function would arrive as a table whose calls nobody awaits: the checker says so (`DB_IN_CALLBACK`, `DB_VALUE`).

When several server fns write the same thing (a balance, a stock movement), put it in a top-level `fn` that uses `db`: it's a server helper. Server fns and jobs call it as a plain fn, with the same `db`, `me`, `fail` and `email`, and its calls are awaited for you:

```art
fn move(id, amount) {
  let p = db.products.get(id)
  if !p {
    fail("No such product", 404)
  }
  db.products.update(id, { stock: p.stock + amount })
}

server fn sell(id) {
  move(id, -1)
}

server fn restock(id, amount) {
  move(id, amount)
}
```

A page can't call a helper (`SERVER_ONLY`): it calls a server fn that does.
