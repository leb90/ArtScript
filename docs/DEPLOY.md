# Deploying an ArtScript app

`art build` writes everything to `dist/`:

- `index.html`, `app.js` (and `app.css`, prerendered pages, `app.js.map` when asked): the app.
- With apis: `server.js`, one self-contained file that serves the app and its api (no `node_modules`), and a `Dockerfile`.

The data is kept in SQLite (a file next to the server) unless `DATABASE_URL` points to Postgres: then any number of instances share it, and the app can run on serverless hosts. `art build --vercel` builds for Vercel.

The guides below follow from that layout. Docker and plain Node are exercised by the project's tests; the platform-specific steps haven't been run on each platform yet: check their docs if something differs.

## Apps without apis: any static host

Upload `dist/`. Routes are client-side, so unknown paths must serve the app:

- **Netlify**: a `public/_redirects` file with `/* /index.html 200` (files in `public/` are copied to `dist/`).
- **Vercel**: `vercel.json` with `{ "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }] }` (an app with apis: `art build --vercel`, below).
- **Cloudflare Pages**, **GitHub Pages**: copy `index.html` to `404.html` (or use `--prerender` for the routes without params).

With `--prerender`, routes without params are real HTML files; serve `_app.html` (an empty shell) for the rest when the host allows choosing the fallback.

## A full-stack app as a static demo: `art build --demo`

```
art build --demo
```

writes only static files: the app's api, accounts and server fns are bundled in and run **in the visitor's browser**, with the same rules as the server (validation, access, relations, `private`, `readonly`), and the data is kept in that browser's localStorage. Upload `dist/` to any static host (it includes Netlify's `_redirects` and a `404.html`), with no server and no database to pay for.

It's for demos, prototypes and examples: every visitor has their own data (a "Demo · Reset" button erases it), nothing is shared between people, nothing is secret (the server fns' code is in the bundle) and emails aren't sent. The same source builds the real thing with `art build`.

On Netlify, from a repository: build command `npx art build --demo`, publish directory `dist`, `NODE_VERSION=24`.

## Apps with apis: Node 24

```
art build
cd dist && PORT=3000 node server.js
```

Data lives in `dist/data/` (SQLite `art.db`, uploads in `files/`), or in `ART_DATA_DIR`; with `DATABASE_URL`, in Postgres (see below). Keep that directory on persistent storage and back it up (copy `art.db` while the server is stopped, or `sqlite3 art.db ".backup backup.db"` while it runs). Every schema change makes an automatic `art-backup-*.db` before migrating.

Run it under a supervisor (systemd, pm2) so it restarts:

```
[Service]
WorkingDirectory=/srv/app/dist
Environment=PORT=3000 ART_DATA_DIR=/srv/app/data NODE_ENV=production
ExecStart=/usr/bin/node server.js
Restart=always
```

## Docker

```
art build
docker build -t app dist
docker run -p 3000:3000 -v app-data:/data app
```

The image has a health check (`/api/_health`) and keeps data in the `/data` volume.

## Fly.io

From `dist/`, after `fly launch --no-deploy` (it detects the Dockerfile):

```
fly volumes create data --size 1
```

and in `fly.toml`:

```
[mounts]
  source = "data"
  destination = "/data"

[http_service]
  internal_port = 3000
```

then `fly deploy`. With SQLite, use a single machine: the database is a file on its volume. With `DATABASE_URL` (Postgres), any number, and no volume.

## Railway and Render

Deploy `dist/` with its Dockerfile, add a persistent volume mounted at `/data`, and set `PORT` if the platform requires a specific one. One instance (see above), or several with `DATABASE_URL`.

## Postgres: `DATABASE_URL`

```
npm install pg
DATABASE_URL=postgres://user:password@host/db node dist/server.js
```

With `DATABASE_URL` set, the data goes to Postgres instead of SQLite: `art dev`, `dist/server.js` and the Vercel function alike (`art test` always uses a fresh SQLite database, never yours). The app needs the `pg` package, which `art build` bundles into `server.js`. The code doesn't change: each api is a table with the row as JSON, the server creates and migrates the tables when it starts, as with SQLite, and every field is indexed. A field that gets a value too long for an index (more than about 2 KB: a JSON blob, a long text) stops being indexed, for good (it is listed in the table `_noindex`): it's still found and sorted, without an index. A `unique` field has a unique index, so two instances can't give the same value at the same moment; if rows already repeat a value when a field becomes `unique`, the server says which at start and the field keeps a plain index until those rows are fixed.

What a shared database adds: several instances of the app can run at once (they set up the tables one at a time); a `server job` runs once per interval among all of them; `live` data reaches the pages connected to any of them (Postgres `LISTEN`/`NOTIFY` with the changed row's short values, on a connection of its own: `DATABASE_URL_UNPOOLED` when the URL goes through a pooler, as Neon's does); and uploads are kept in the database when there's no bucket (`ART_S3_BUCKET`).

The answers are those of SQLite: text compares and sorts in byte order (`"Z"` before `"a"`), empty values first going up. Two differences: `search` ignores case in every language (SQLite: only A to Z), and there's no automatic copy before a migration: use your host's backups. `ART_PG_SCHEMA=name` puts the tables in a schema of their own, so several apps can share one database.

## Vercel: `art build --vercel`

```
npm install pg
npx art build --vercel
```

writes Vercel's Build Output in `.vercel/output`: the built files go to Vercel's CDN, and one function answers the rest (the api, the pages rendered with their data, the jobs). On Vercel the data goes to Postgres:

1. Create the project from the repository (framework preset "Other"). Build command `npx art build --vercel`; Node.js 24.
2. Add a Postgres database: Storage → Neon (free plan available) sets `DATABASE_URL` and `DATABASE_URL_UNPOOLED` for the project.
3. Set `ART_ORIGIN` to the app's address when it sends emails or signs in with Google/GitHub.

Or from your machine: `vercel link`, `vercel env pull`, then `npx art build --vercel && vercel deploy --prebuilt`.

What changes on a serverless host: request bodies are limited to 4.5 MB (larger uploads need a bucket), rate limits count per instance, `live` data uses the event stream, which lasts as long as the function may run and then reconnects (with `ART_WEBSOCKET=on` a WebSocket instead, which also lasts until the function's max duration: 300 s on the Hobby plan, up to 800 s on Pro; each reconnection reloads the page's live data), and jobs run when Vercel Cron calls `/api/_jobs` (the build schedules it from the shortest `every`; it only runs the jobs that are due, so an early call is harmless; with `CRON_SECRET` set it needs that secret). Vercel's Hobby plan runs cron jobs once a day at most and is for non-commercial use.

## Behind a proxy (HTTPS)

Terminate HTTPS at Caddy, nginx or the platform and forward to `PORT`. `live` data opens a WebSocket at `/api/_live`: Caddy passes it as it is; nginx needs `proxy_http_version 1.1`, `proxy_set_header Upgrade $http_upgrade` and `proxy_set_header Connection "upgrade"` (without them the page falls back to server-sent events). Pass `X-Forwarded-Proto: https` and `X-Forwarded-For` so the server sends HSTS and rate-limits by the real address, and set `ART_ORIGIN=https://app.example.com` for the links in emails.

```
app.example.com {
  reverse_proxy localhost:3000
}
```

## Environment variables

| Variable | What it does |
|---|---|
| `PORT` | Port to listen on (3000); `art dev` takes it too (`--port` wins). |
| `ART_DATA_DIR` | Data directory (database, uploads, outbox); `art dev` takes it too (its default is `.art/data/`). |
| `DATABASE_URL` | Postgres instead of SQLite (needs `npm install pg`). |
| `DATABASE_URL_UNPOOLED` | A direct connection for `live` data, when `DATABASE_URL` goes through a pooler. |
| `ART_PG_SCHEMA` | The Postgres schema of the app's tables (default: the database's `public`). |
| `ART_PG_POOL` | Postgres connections per instance (10; 3 on Vercel). |
| `CRON_SECRET` | Asked by `/api/_jobs` when set (Vercel Cron sends it). |
| `ART_WEBSOCKET` | `off`: `live` data uses server-sent events instead of a WebSocket. `on`: on Vercel, the function is exported as an `http.Server` and `live` data uses a WebSocket (by default it uses server-sent events there). |
| `ART_LOG=json` | One JSON log line per request. |
| `ART_SSR=off` | Don't render pages on the server (they're rendered per request by default, with their data). |
| `ART_CSP` | Replaces the Content-Security-Policy, or `off`. The default lets the page request and load styles only from its own origin: a `fetch` to another site or a remote `@import` (Google Fonts) is blocked, and `art check` warns about both (`CSP_BLOCKS`). Call other sites from a `server fn`, and serve fonts from `public/`. The page's one inline script, which applies a theme saved with `setTheme` before the first paint, is allowed by its hash: a CSP of your own keeps `script-src 'self' 'sha256-nlwWVYbbfscvkJADzpUJUCCDB/RtCBuSXGSEsxXRjSU='`, or the saved theme waits for `app.js` (the page shows the system's theme for a moment). The default also has `'wasm-unsafe-eval'`, so a library that uses WebAssembly (a barcode reader, a PDF tool) works; `eval` stays blocked. Serve its `.wasm` from `public/`: loading it from a CDN is a request to another site. |
| `ART_MAX_JSON`, `ART_MAX_UPLOAD` | Body limits in bytes (1 MB, 10 MB). |
| `ART_RATE_LIMIT` | Api requests per address per minute (600; 0 = off). |
| `ART_ORIGIN` | The app's public address (`https://app.example.com`), for the links in verification and password reset emails and the Google/GitHub callback. Required for those emails outside localhost. |
| `ART_RESEND_KEY`, `ART_EMAIL_FROM` | Send emails through Resend. |
| `ART_EMAIL_WEBHOOK` | Send emails as a JSON POST to this URL. |
| `ART_S3_BUCKET`, `ART_S3_KEY`, `ART_S3_SECRET`, `ART_S3_REGION`, `ART_S3_ENDPOINT` | Keep uploads in S3 or a compatible store (Cloudflare R2, MinIO, ...) instead of the data directory. |
| `ART_GOOGLE_ID`, `ART_GOOGLE_SECRET`, `ART_GITHUB_ID`, `ART_GITHUB_SECRET` | Sign-in with Google / GitHub. |

## Monitoring

- `GET /api/_health` → `{"ok":true}`.
- `GET /api/_jobs`: runs the `server job`s that are due and answers `{"ran":[...]}` (for a scheduler such as Vercel Cron).
- `GET /api/_metrics`: Prometheus text (requests by method and status, total time, open live WebSockets and event streams).
