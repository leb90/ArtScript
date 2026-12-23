// ArtScript server runtime: REST apis generated from models (validation, storage in SQLite or
// Postgres, queries), email + password auth with cookie sessions and roles, per-user private data
// and server functions. Node only; Postgres needs the app's `pg` package. `art dev` mounts
// createApi in its dev server; `art build` emits a server.js that calls serve(), and
// `art build --vercel` a function that is createHandler().
import { createHash, createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderRequest } from "./ssr.js";
import { acceptWebSocket, rejectUpgrade } from "./ws.js";
import { TYPES } from "./mime.js";
import { THEME_JS } from "./theme.js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const COOKIE = "art_session";
const MIN_PASSWORD = 8;
const SESSION_DAYS = 30;
// Largest JSON body accepted (bytes).
const MAX_JSON = Number(process.env.ART_MAX_JSON ?? 1024 * 1024);
// Failed logins allowed per email and address in LOGIN_WINDOW before answering 429.
const LOGIN_TRIES = 10;

const LOGIN_WINDOW = 15 * 60_000;
// Largest upload accepted (bytes); a `File` field's `max=` can only lower it.
const MAX_UPLOAD = Number(process.env.ART_MAX_UPLOAD ?? 10 * 1024 * 1024);
// Uploaded files shown inline; anything else is downloaded (an uploaded page can't run here).
const INLINE = /^(image\/(png|jpeg|gif|webp|avif)|video\/|audio\/|application\/pdf$|text\/plain$)/;

// What a live event says about a row: its short plain values, to match the `where` of each live
// `data`. It stays on the server (and between instances, in a Postgres NOTIFY): browsers only hear
// which of their data changed.
function snapshot(row) {
  if (!row) return null;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === "password") continue;
    if (v === null || typeof v === "boolean" || typeof v === "number" || (typeof v === "string" && v.length <= 200)) out[k] = v;
  }
  return out;
}

// An error with an HTTP status; its body is sent as JSON. `fail(message)` in server fns throws one.
export class HttpError extends Error {
  constructor(status, error, message, extra = {}) {
    super(message);
    this.status = status;
    this.body = { error, message, ...extra };
  }
}

// Returns { field, expected, actual } if `value` doesn't match `type` ("String", "User[]", "Email?"), else null.
export function validate(schema, type, value, path = "") {
  if (type.endsWith("?")) {
    if (value === null || value === undefined) return null;
    type = type.slice(0, -1);
  }
  const fail = (expected, actual) => ({ field: path || "(body)", expected, actual });
  const kind = value === null || value === undefined ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (kind === "null") return fail(type, "null");
  if (type.endsWith("[]")) {
    if (kind !== "array") return fail(type, kind);
    for (let i = 0; i < value.length; i++) {
      const e = validate(schema, type.slice(0, -2), value[i], `${path}[${i}]`);
      if (e) return e;
    }
    return null;
  }
  switch (type) {
    case "String": case "ID": return kind === "string" ? null : fail(type, kind);
    case "Email": return kind === "string" && EMAIL.test(value) ? null : fail("Email", kind === "string" ? JSON.stringify(value) : kind);
    case "Number": return kind === "number" && Number.isFinite(value) ? null : fail("Number", kind);
    case "Bool": return kind === "boolean" ? null : fail("Bool", kind);
    case "Date": case "Any": case "Fn": return null;
    case "File": return kind === "object" && typeof value.url === "string" ? null : fail("File (upload it first: a File value in create/update)", kind);
  }
  const model = schema.models[type];
  if (!model) return null;
  if (kind !== "object") return fail(type, kind);
  for (const k of Object.keys(value)) if (!(k in model)) return { field: path ? `${path}.${k}` : k, expected: `a field of ${type}`, actual: "unknown field" };
  for (const [k, t] of Object.entries(model)) {
    const e = validate(schema, t, value[k], path ? `${path}.${k}` : k);
    if (e) return e;
  }
  return null;
}

// The primary key of a model: its first `ID` field.
export const idField = (model) => Object.keys(model).find((k) => model[k] === "ID") ?? null;

// ---------- passwords ----------
const isHashed = (p) => typeof p === "string" && p.startsWith("scrypt$");
export function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  return `scrypt$${salt}$${scryptSync(password, salt, 32).toString("hex")}`;
}
export function checkPassword(password, stored) {
  if (!isHashed(stored) || typeof password !== "string") return false;
  const [, salt, hash] = stored.split("$");
  const a = Buffer.from(hash, "hex"), b = scryptSync(password, salt, 32);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---------- storage: SQLite (built into Node) or Postgres (DATABASE_URL) ----------
// One table per api: id, owner (private apis) and the row as JSON; rows keep insertion order.
// The statements are written once, with `?` placeholders; a store runs them and `sql` holds the
// few pieces that differ (how a JSON field is read, compared and indexed). Every call is async:
// Postgres answers over the network.
const MAX_LIMIT = 1000;
// Passed as `me` by trusted server code (server fns, sessions): no per-user scoping.
const ALL = Symbol("all");
// The owner a private api is scoped to without a session: no row has it.
const NOBODY = "\uffffnobody";

async function sqliteStore(dataDir) {
  // Imported here, so a Postgres app never loads SQLite.
  const { DatabaseSync } = await import("node:sqlite");
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, "art.db"));
  db.exec("PRAGMA journal_mode = WAL");
  const field = (f) => `json_extract(data, '$.${f}')`;
  const store = {
    kind: "sqlite",
    table: (name) => `"${name}"`,
    get: async (q, args = []) => db.prepare(q).get(...args),
    all: async (q, args = []) => db.prepare(q).all(...args),
    // The number of rows changed.
    run: async (q, args = []) => Number(db.prepare(q).run(...args).changes),
    exec: async (q) => { db.exec(q); },
    // Statements that are written together or not at all. SQLite runs them in one go: nothing
    // else can run in between.
    batch: async (stmts) => {
      db.exec("BEGIN");
      try {
        for (const [q, args = []] of stmts) db.prepare(q).run(...args);
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    // Setting up the tables: nothing else runs yet in this process.
    setup: (fn) => fn(store),
    backup: (file) => db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`),
    close: async () => db.close(),
    sql: {
      bigint: "INTEGER",
      columns: "id TEXT PRIMARY KEY, owner TEXT, data TEXT NOT NULL",
      order: "rowid",
      json: "?",
      // A field equal to a value (SQLite has no booleans: JSON true/false read back as 1/0). `kind`
      // (see `kindOf`) matters to Postgres only.
      eq: (f, _kind) => `${field(f)} = ?`,
      value: (v, _kind) => (typeof v === "boolean" ? (v ? 1 : 0) : v),
      isNull: (f) => `${field(f)} IS NULL`,
      like: (f) => `${field(f)} LIKE ? ESCAPE '\\'`,
      // A list field that holds an id.
      has: (f) => `EXISTS (SELECT 1 FROM json_each(data, '$.${f}') WHERE value = ?)`,
      item: (id) => id,
      sort: (f, desc, _kind) => `${field(f)} ${desc ? "DESC" : "ASC"}`,
      index: (f, _kind) => ({ name: f, on: `(${field(f)})` }),
      indexes: (table, prefix) => ["SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND name LIKE ?", [table, `${prefix}%`]],
      index_: (name) => `"${name}"`,
    },
  };
  // Databases from before sessions expired get the column; their sessions expire like new ones.
  db.exec(`CREATE TABLE IF NOT EXISTS _sessions (token TEXT PRIMARY KEY, "user" TEXT NOT NULL, expires INTEGER)`);
  if (!db.prepare("PRAGMA table_info(_sessions)").all().some((c) => c.name === "expires")) {
    db.exec(`ALTER TABLE _sessions ADD COLUMN expires INTEGER; UPDATE _sessions SET expires = ${Date.now() + SESSION_DAYS * 86_400_000}`);
  }
  const legacy = join(dataDir, "_sessions.json");
  if (existsSync(legacy)) {
    for (const [token, user] of Object.entries(JSON.parse(readFileSync(legacy, "utf8")))) db.prepare(`INSERT INTO _sessions (token, "user", expires) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`).run(token, user, Date.now() + SESSION_DAYS * 86_400_000);
    renameSync(legacy, legacy + ".imported");
  }
  return store;
}

// Postgres through the `pg` package (installed by the app: `npm install pg`). ART_PG_SCHEMA puts
// the tables in a schema of their own (several apps in one database).
// pg 8 already checks the server's certificate for sslmode=require, prefer and verify-ca (as
// verify-full), and warns on every start that pg 9 will stop doing it. Neon's and most hosts' URLs
// say require: naming verify-full keeps today's checks and the warning out of the logs.
function strictSsl(url) {
  if (/[?&]uselibpqcompat=/.test(url)) return url;
  return url.replace(/([?&]sslmode=)(require|prefer|verify-ca)(?=&|#|$)/, "$1verify-full");
}

async function postgresStore(url, schemaName) {
  let pg;
  try {
    pg = (await import("pg")).default;
  } catch {
    throw new Error("DATABASE_URL is set, so the data goes to Postgres: install its driver with `npm install pg`");
  }
  if (schemaName && !/^\w+$/.test(schemaName)) throw new Error(`ART_PG_SCHEMA must be a plain name (letters, digits, _), not '${schemaName}'`);
  const serverless = !!process.env.VERCEL;
  url = strictSsl(url);
  const pool = new pg.Pool({
    connectionString: url,
    // BIGINT columns (times in ms, COUNT) as numbers.
    types: { getTypeParser: (oid, format) => (oid === 20 ? Number : pg.types.getTypeParser(oid, format)) },
    max: Number(process.env.ART_PG_POOL ?? (serverless ? 3 : 10)),
    idleTimeoutMillis: serverless ? 5_000 : 30_000,
    allowExitOnIdle: true,
  });
  pool.on("error", (e) => console.error(`postgres: ${e.message}`)); // an idle connection that dropped
  const S = schemaName ? `"${schemaName}".` : "";
  const numbered = (q) => { let i = 0; return q.replace(/\?/g, () => `$${++i}`); };
  const query = async (client, q, args = []) => {
    try {
      return await client.query(numbered(q), args);
    } catch (e) {
      // Text Postgres can't keep (the NUL character) is the request's fault, not the server's.
      if (e.code === "22P05" || e.code === "22021") throw new HttpError(400, "VALIDATION", "text can't contain the NUL character (\\u0000)", { field: "(body)", expected: "text without \\u0000", actual: "\\u0000" });
      throw e;
    }
  };
  const on = (client) => ({
    get: async (q, args) => (await query(client, q, args)).rows[0],
    all: async (q, args) => (await query(client, q, args)).rows,
    run: async (q, args) => (await query(client, q, args)).rowCount ?? 0,
    exec: async (q) => { await query(client, q); },
  });
  const field = (f) => `(data->'${f}')`;
  const text = (f) => `((data->>'${f}') COLLATE "C")`;
  const store = {
    kind: "postgres",
    table: (name) => `${S}"${name}"`,
    ...on(pool),
    batch: async (stmts) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const [q, args = []] of stmts) await query(client, q, args);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    // Setting up the tables, in one transaction that holds a lock: instances starting at the same
    // time (serverless) don't create or migrate the same table twice.
    setup: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`artscript:${schemaName ?? "public"}`]);
        if (schemaName) await client.query(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
        const inTx = { ...store, ...on(client), batch: async (stmts) => { for (const [q, args = []] of stmts) await query(client, q, args); } };
        const r = await fn(inTx);
        await client.query("COMMIT");
        return r;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    backup: () => {}, // Postgres hosts keep their own backups
    close: () => pool.end(),
    // A connection of its own for LISTEN (`live` data across instances); not through a pooler.
    listen: async (channel, onMessage) => {
      const client = new pg.Client({ connectionString: process.env.DATABASE_URL_UNPOOLED ? strictSsl(process.env.DATABASE_URL_UNPOOLED) : url });
      client.on("error", (e) => console.error(`postgres (live): ${e.message}`));
      await client.connect();
      client.on("notification", (n) => onMessage(n.payload));
      await client.query(`LISTEN "${channel}"`);
      return () => client.end().catch(() => {});
    },
    notify: (channel, payload) => pool.query("SELECT pg_notify($1, $2)", [channel, payload]),
    sql: {
      bigint: "BIGINT",
      columns: "seq BIGSERIAL, id TEXT PRIMARY KEY, owner TEXT, data JSONB NOT NULL",
      order: "seq",
      json: "?::jsonb",
      // Text fields compare as text in byte order (as SQLite does: "Z" before "a"); the others as
      // JSON (numbers as numbers, true as true).
      eq: (f, kind) => (kind === "text" ? `${text(f)} = ?` : `${field(f)} = ?::jsonb`),
      value: (v, kind) => (kind === "text" ? (typeof v === "string" ? v : JSON.stringify(v)) : JSON.stringify(v)),
      isNull: (f) => `(data->>'${f}') IS NULL`,
      like: (f) => `(data->>'${f}') ILIKE ?`,
      has: (f) => `${field(f)} @> ?::jsonb`,
      item: (id) => JSON.stringify([id]),
      // Empty values first going up and last going down, as SQLite sorts them.
      sort: (f, desc, kind) => `${kind === "text" ? text(f) : field(f)} ${desc ? "DESC NULLS LAST" : "ASC NULLS FIRST"}`,
      // The expression the queries repeat; its name says which, so a field that changes kind is
      // indexed again.
      index: (f, kind) => (kind === "text" ? { name: `${f}$t`, on: `(${text(f)})` } : { name: f, on: `(${field(f)})` }),
      indexes: (table, prefix) => ["SELECT indexname AS name FROM pg_indexes WHERE schemaname = COALESCE(?, current_schema()) AND tablename = ? AND indexname LIKE ?", [schemaName ?? null, table, `${prefix}%`]],
      index_: (name) => `${S}"${name}"`,
    },
  };
  return store;
}

// The store for this process: Postgres when DATABASE_URL is set, else SQLite in the data directory.
function openStore(dataDir, { databaseUrl = process.env.DATABASE_URL, pgSchema = process.env.ART_PG_SCHEMA } = {}) {
  return databaseUrl ? postgresStore(databaseUrl, pgSchema || null) : sqliteStore(dataDir);
}

// The tables every app has: sessions, uploaded files, one-time tokens, model versions and jobs.
async function baseTables(s) {
  const B = s.sql.bigint;
  await s.exec(`CREATE TABLE IF NOT EXISTS ${s.table("_sessions")} (token TEXT PRIMARY KEY, "user" TEXT NOT NULL, expires ${B})`);
  await s.exec(`CREATE TABLE IF NOT EXISTS ${s.table("_files")} (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, size ${B} NOT NULL)`);
  // Uploaded files kept in Postgres when there is no bucket (ART_S3_BUCKET) and no disk to rely on.
  if (s.kind === "postgres") await s.exec(`CREATE TABLE IF NOT EXISTS ${s.table("_file_data")} (id TEXT PRIMARY KEY, body BYTEA NOT NULL)`);
  // One-time tokens for password resets and email verification (only their hash is stored).
  await s.exec(`CREATE TABLE IF NOT EXISTS ${s.table("_tokens")} (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, "user" TEXT NOT NULL, expires ${B} NOT NULL)`);
  // The accounts whose email was proven to be theirs: signed in through a provider, or opened a link
  // mailed to it. The others were made by someone who typed that email (see the OAuth callback).
  await s.exec(`CREATE TABLE IF NOT EXISTS ${s.table("_proven")} ("user" TEXT PRIMARY KEY)`);
  await s.exec(`CREATE TABLE IF NOT EXISTS ${s.table("_schema")} (api TEXT PRIMARY KEY, fields TEXT NOT NULL)`);
  await s.exec(`CREATE TABLE IF NOT EXISTS ${s.table("_jobs")} (name TEXT PRIMARY KEY, last ${B} NOT NULL)`);
}

// How Postgres compares a field: as text (strings, emails, ids, relations) or as JSON (numbers,
// booleans, dates, files, lists).
const kindOf = (type) => (/^(String|Email|ID)\??$/.test(type) || (/^[A-Z]\w*\??$/.test(type) && !/^(Number|Bool|Date|File|Any|Fn)\??$/.test(type)) ? "text" : "json");

// Brings the stored rows of an api in line with its model when the model changed since the last
// start: renamed fields (`was="old"`) move, removed fields are dropped, added fields get their
// default (an optional one stays null). A copy of a SQLite database is saved before the first
// change. A new required field without a default stops the server with the fix.
async function migrate(s, name, model, schema, defaults, backup) {
  const T = s.table(`api_${name}`);
  const fields = schema.models[model] ?? {};
  const current = JSON.stringify(fields);
  const stored = (await s.get(`SELECT fields FROM ${s.table("_schema")} WHERE api = ?`, [name]))?.fields;
  if (stored === current) return;
  const before = stored ? JSON.parse(stored) : null;
  const renames = Object.entries(schema.rules?.[model] ?? {}).filter(([, r]) => r.was).map(([f, r]) => [r.was, f]);
  const rows = await s.all(`SELECT id, data FROM ${T}`);
  const changed = [];
  const missing = new Set();
  for (const { id, data } of rows) {
    const row = typeof data === "string" ? JSON.parse(data) : data;
    const next = { ...row };
    for (const [from, to] of renames) if (from in next && !(to in next)) { next[to] = next[from]; delete next[from]; }
    for (const k of Object.keys(next)) if (!(k in fields) && k !== "owner" && (before === null || k in before || renames.some(([f]) => f === k))) delete next[k];
    for (const [f, t] of Object.entries(fields)) {
      if (next[f] !== undefined) continue;
      if (f in defaults) next[f] = structuredClone(defaults[f]);
      else if (t.endsWith("?")) continue;
      else if (t.endsWith("[]")) next[f] = [];
      else missing.add(f);
    }
    if (JSON.stringify(next) !== JSON.stringify(row)) changed.push([id, next]);
  }
  if (missing.size) {
    const f = [...missing][0];
    throw new Error(`ArtScript: ${name} has rows without '${f}', a new required field of ${model}. Give it a default (\`${f}: ${fields[f]} = ...\`) or make it optional (\`${f}: ${fields[f]}?\`).`);
  }
  if (changed.length) {
    backup();
    await s.batch(changed.map(([id, row]) => [`UPDATE ${T} SET data = ${s.sql.json} WHERE id = ?`, [JSON.stringify(row), id]]));
  }
  await s.run(`INSERT INTO ${s.table("_schema")} (api, fields) VALUES (?, ?) ON CONFLICT (api) DO UPDATE SET fields = excluded.fields`, [name, current]);
}

// One expression index per scalar field (and one on owner), so `where`, `sort`, `unique` and
// private scopes don't scan the table; the database uses them when the query repeats the
// expression. Indexes of fields that no longer exist are dropped.
// - A `unique` field (and the accounts' email) gets a UNIQUE index: two requests at the same
//   moment can't both take a value (the read before the write can't see the other one). If rows
//   already share a value, the field keeps a plain index and a warning says which.
// - Postgres can't index a value longer than about 2.7 KB: a field that gets one (a JSON blob, a
//   long text) stops being indexed, and stays so (table _noindex; see `unindex`).
const MAX_INDEXED = 2000; // bytes: below Postgres' limit even without compression
async function index(s, name, fields, unique = new Set()) {
  const T = s.table(`api_${name}`);
  const prefix = `idx_${name}_`;
  let skip = new Set();
  if (s.kind === "postgres") {
    await s.exec(`CREATE TABLE IF NOT EXISTS ${s.table("_noindex")} (api TEXT NOT NULL, field TEXT NOT NULL, PRIMARY KEY (api, field))`);
    skip = new Set((await s.all(`SELECT field FROM ${s.table("_noindex")} WHERE api = ?`, [name])).map((r) => r.field));
  }
  const want = Object.keys(fields)
    .filter((f) => !/\[\]|^File/.test(fields[f]) && f !== "password" && (unique.has(f) || !skip.has(f)))
    .map((f) => ({ f, ...s.sql.index(f, kindOf(fields[f])) }));
  const names = new Set(want.flatMap((i) => (unique.has(i.f) ? [i.name, `${i.name}$u`] : [i.name])));
  const [q, args] = s.sql.indexes(`api_${name}`, prefix);
  for (const { name: idx } of await s.all(q, args)) {
    if (!names.has(idx.slice(prefix.length)) && idx !== `${prefix}owner`) await s.exec(`DROP INDEX ${s.sql.index_(idx)}`);
  }
  await s.exec(`CREATE INDEX IF NOT EXISTS "${prefix}owner" ON ${T}(owner)`);
  for (const i of want) {
    if (unique.has(i.f)) {
      const e = await attempt(s, `CREATE UNIQUE INDEX IF NOT EXISTS "${prefix}${i.name}$u" ON ${T}(${i.on})`);
      if (!e) {
        await s.exec(`DROP INDEX IF EXISTS ${s.sql.index_(`${prefix}${i.name}`)}`);
        continue;
      }
      console.warn(`ArtScript: ${name}.${i.f} is unique, but some rows share a value, so the database can't enforce it (${e.message}). Fix those rows and restart.`);
    }
    const e = await attempt(s, `CREATE INDEX IF NOT EXISTS "${prefix}${i.name}" ON ${T}(${i.on})`);
    if (e && s.kind === "postgres" && e.code === "54000") await s.run(`INSERT INTO ${s.table("_noindex")} (api, field) VALUES (?, ?) ON CONFLICT DO NOTHING`, [name, i.f]);
    else if (e) throw e;
  }
}

// A statement that may fail without spoiling the transaction it runs in (Postgres aborts the
// whole transaction on an error; a savepoint keeps the rest). Resolves to the error, or null.
async function attempt(s, q) {
  if (s.kind !== "postgres") {
    try { await s.exec(q); return null; } catch (e) { return e; }
  }
  await s.exec("SAVEPOINT art_attempt");
  try {
    await s.exec(q);
    await s.exec("RELEASE SAVEPOINT art_attempt");
    return null;
  } catch (e) {
    await s.exec("ROLLBACK TO SAVEPOINT art_attempt");
    await s.exec("RELEASE SAVEPOINT art_attempt");
    return e;
  }
}

// The fields Postgres no longer indexes, by api (read once at start; `unindex` adds to it).
async function loadNoIndex(s) {
  s.noindex = new Map();
  if (s.kind !== "postgres") return;
  const rows = await s.all(`SELECT api, field FROM ${s.table("_noindex")}`).catch(() => []);
  for (const r of rows) (s.noindex.get(r.api) ?? s.noindex.set(r.api, new Set()).get(r.api)).add(r.field);
}

// A value too long for an index arrived in field `f`: its index goes, for good, in every
// instance (they read _noindex at start; one that still has the index drops it the same way).
async function unindex(s, name, f, kind) {
  const set = s.noindex?.get(name) ?? (s.noindex ??= new Map()).set(name, new Set()).get(name);
  set.add(f);
  await s.exec(`CREATE TABLE IF NOT EXISTS ${s.table("_noindex")} (api TEXT NOT NULL, field TEXT NOT NULL, PRIMARY KEY (api, field))`);
  await s.run(`INSERT INTO ${s.table("_noindex")} (api, field) VALUES (?, ?) ON CONFLICT DO NOTHING`, [name, f]);
  await s.exec(`DROP INDEX IF EXISTS ${s.sql.index_(`idx_${name}_${s.sql.index(f, kind).name}`)}`);
}

// Creates an api's table, migrates its rows and indexes it.
async function setupTable(s, schema, dataDir, name, { model }, backup) {
  const fields = schema.models[model] ?? {};
  const T = s.table(`api_${name}`);
  await s.exec(`CREATE TABLE IF NOT EXISTS ${T} (${s.sql.columns})`);
  await migrate(s, name, model, schema, schema.defaults?.[model] ?? {}, backup);
  const rules = schema.rules?.[model] ?? {};
  const unique = new Set(Object.keys(rules).filter((f) => rules[f].unique && fields[f]));
  if (schema.auth === name && fields.email) unique.add("email");
  await index(s, name, fields, unique);
  // Older JSON-file data (<api>.json) is imported once on first start.
  const legacy = dataDir && join(dataDir, `${name}.json`);
  if (s.kind === "sqlite" && legacy && existsSync(legacy)) {
    const key = idField(fields);
    for (const row of JSON.parse(readFileSync(legacy, "utf8"))) await s.run(`INSERT INTO ${T} (id, owner, data) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`, [String(row[key]), row.owner ?? null, JSON.stringify(row)]);
    renameSync(legacy, legacy + ".imported");
  }
}

// A table: validated CRUD and queries over one api's rows. `me` scopes private apis to their owner.
function makeTable(schema, s, name, { model, access, readonly }) {
  const fields = schema.models[model] ?? {};
  const key = idField(fields);
  const isAuth = schema.auth === name;
  const userKey = schema.auth ? idField(schema.models[schema.apis[schema.auth].model]) : null;
  const T = s.table(`api_${name}`);
  const sql = s.sql;
  const kind = (f) => kindOf(fields[f] ?? "Any");
  const defaults = schema.defaults?.[model] ?? {};
  // Writes (see `index`): a value too long for Postgres to index first takes its field's index
  // away; a unique value another request took in between answers 409, as the check before does.
  const rules = schema.rules?.[model] ?? {};
  const unique = new Set(Object.keys(rules).filter((f) => rules[f].unique && fields[f]));
  if (isAuth && fields.email) unique.add("email");
  const indexed = Object.keys(fields).filter((f) => !/\[\]|^File/.test(fields[f]) && f !== "password" && !unique.has(f));
  const bytes = (v) => (typeof v === "string" ? Buffer.byteLength(v) : v && typeof v === "object" ? Buffer.byteLength(JSON.stringify(v)) : 0);
  const conflict = (e, row) => {
    const idx = e?.constraint ?? /UNIQUE constraint failed: index '([^']+)'/.exec(e?.message ?? "")?.[1] ?? "";
    const prefix = `idx_${name}_`;
    if (!idx.startsWith(prefix) || !idx.endsWith("$u")) return null;
    const f = idx.slice(prefix.length, -2).replace(/\$t$/, "");
    if (isAuth && f === "email") return new HttpError(409, "CONFLICT", `email '${row.email}' is already registered`);
    return new HttpError(409, "CONFLICT", `${f} ${JSON.stringify(row[f])} is already used`, { field: f });
  };
  const write = async (q, args, row) => {
    if (s.kind === "postgres") {
      for (const f of indexed) if (bytes(row[f]) > MAX_INDEXED && !s.noindex?.get(name)?.has(f)) await unindex(s, name, f, kind(f));
    }
    for (let tries = 0; ; tries++) {
      try {
        return await s.run(q, args);
      } catch (e) {
        const taken = conflict(e, row);
        if (taken) throw taken;
        // index row too big: another instance still had the index, or it was close to the limit
        if (e?.code !== "54000" || tries > 0) throw e;
        for (const f of indexed) if (bytes(row[f]) > MAX_INDEXED / 2) await unindex(s, name, f, kind(f));
      }
    }
  };
  const parse = (r) => (r ? (typeof r.data === "string" ? JSON.parse(r.data) : r.data) : null);
  // Relations (`author: User`): stored as the referenced row's id, returned as that row (one level).
  const refs = schema.refs?.[model] ?? {};
  let tables = {};
  // Validation sees a relation as its id.
  const vschema = Object.keys(refs).length
    ? { ...schema, models: { ...schema.models, [model]: Object.fromEntries(Object.entries(fields).map(([f, t]) => [f, refs[f] ? t.replace(/^\w+/, "ID") : t])) } }
    : schema;
  let changedHook = async () => {};
  const peek = async (id) => parse(await s.get(`SELECT data FROM ${T} WHERE id = ?`, [String(id)]));
  // Auth passwords never leave the server.
  // `include`: deeper relations to expand, as paths below this row ("author.company").
  const out = async (row, deep = true, include = []) => {
    if (!row) return row ?? null;
    let r = row;
    if (isAuth) { const { password, ...rest } = r; r = rest; }
    if (deep) {
      for (const [f, { api, list }] of Object.entries(refs)) {
        const t = tables[api];
        if (!t || r[f] === null || r[f] === undefined) continue;
        const below = include.filter((p) => p.startsWith(f + ".")).map((p) => p.slice(f.length + 1));
        const one = async (id) => t.out(await t.peek(id), below.length > 0, below);
        r = { ...r, [f]: list ? (await Promise.all(r[f].map(one))).filter(Boolean) : await one(r[f]) };
      }
    }
    return r;
  };
  // A private accounts api also shows each user their own account, whoever owns it.
  const scope = (me) => {
    if (access !== "private" || me === ALL) return null;
    const id = me ? String(me[userKey]) : NOBODY;
    return isAuth ? { sql: "(owner = ? OR id = ?)", args: [id, id] } : { sql: "owner = ?", args: [id] };
  };

  // { where, search, sort, limit, offset } → SQL. Field names are checked against the model.
  const field = (f) => {
    if (!(f in fields)) throw new HttpError(400, "BAD_QUERY", `${model} has no field '${f}'`, { field: f, expected: Object.keys(fields).join("|") });
    return f;
  };
  function query(q = {}, me) {
    if (typeof q !== "object" || q === null) throw new HttpError(400, "BAD_QUERY", "the query must be an object");
    const conds = [], args = [];
    const sc = scope(me);
    if (sc) { conds.push(sc.sql); args.push(...sc.args); }
    for (const [f, v] of Object.entries(q.where ?? {})) {
      if (v === null) conds.push(sql.isNull(field(f)));
      else { conds.push(sql.eq(field(f), kind(f))); args.push(sql.value(v, kind(f))); }
    }
    if (q.search) {
      const text = Object.keys(fields).filter((f) => /^(String|Email)\??$/.test(fields[f]) && !(isAuth && f === "password"));
      if (text.length) {
        conds.push(`(${text.map((f) => sql.like(f)).join(" OR ")})`);
        args.push(...text.map(() => `%${String(q.search).replace(/[\\%_]/g, "\\$&")}%`));
      }
    }
    const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
    let order = `ORDER BY ${sql.order}`;
    if (q.sort) {
      const desc = String(q.sort).startsWith("-");
      const f = field(String(q.sort).replace(/^-/, ""));
      order = `ORDER BY ${sql.sort(f, desc, kind(f))}, ${sql.order}`;
    }
    const limit = Math.min(Math.max(Number(q.limit ?? MAX_LIMIT) | 0, 0), MAX_LIMIT);
    const offset = Math.max(Number(q.offset ?? 0) | 0, 0);
    return { where, order, limit, offset, args };
  }

  const find = async (id, me) => {
    const sc = scope(me);
    const r = await s.get(`SELECT data FROM ${T} WHERE id = ?${sc ? ` AND ${sc.sql}` : ""}`, [String(id), ...(sc?.args ?? [])]);
    if (!r) throw new HttpError(404, "NOT_FOUND", `${name}/${id} does not exist`);
    return parse(r);
  };
  const byEmail = async (email) => parse(await s.get(`SELECT data FROM ${T} WHERE ${sql.eq("email", kind("email"))}`, [sql.value(email, kind("email"))]));
  // `typed`: the row's password is one a person typed (sign-up, reset, a change of password): the
  // field's rules apply to it, then it is hashed. Otherwise it is the stored hash (another field
  // changes) or one the server made up (OAuth), and the rules of `password` don't apply to it.
  const check = async (row, me, typed = true) => {
    // A relation takes the referenced row or its id, and the row must exist (and be visible).
    for (const [f, { api, list }] of Object.entries(refs)) {
      const t = tables[api];
      const v = row[f];
      if (!t || v === null || v === undefined) continue;
      const idOf = (x) => (x && typeof x === "object" ? x[t.key] : x);
      row[f] = list && Array.isArray(v) ? v.map(idOf) : list ? v : idOf(v);
      for (const id of list ? (Array.isArray(row[f]) ? row[f] : []) : [row[f]]) {
        if (typeof id !== "string") continue; // reported by validate below
        try { await t.find(id, me ?? ALL); } catch {
          throw new HttpError(400, "VALIDATION", `invalid ${f}: ${api}/${id} does not exist`, { field: f, expected: `an id of ${api}`, actual: JSON.stringify(id) });
        }
      }
    }
    // `File` fields: the descriptor must point to an uploaded file; its name, type and size come
    // from the server's record (not from the client), and `max` (bytes) and `accept` apply to them.
    for (const [f, t] of Object.entries(fields)) {
      if (!/^File(\[\])?\??$/.test(t) || row[f] === null || row[f] === undefined) continue;
      const r = schema.rules?.[model]?.[f] ?? {};
      const one = async (v) => {
        const id = typeof v?.url === "string" ? /^\/api\/_files\/([\w-]+)$/.exec(v.url)?.[1] : null;
        const meta = id && (await s.get(`SELECT id, name, type, size FROM ${s.table("_files")} WHERE id = ?`, [id]));
        if (!meta) throw new HttpError(400, "VALIDATION", `invalid ${f}: expected an uploaded file`, { field: f, expected: "File", actual: JSON.stringify(v) });
        if (r.max !== undefined && meta.size > r.max) throw new HttpError(400, "VALIDATION", `invalid ${f}: expected at most ${r.max} bytes, got ${meta.size}`, { field: f, expected: `at most ${r.max} bytes`, actual: `${meta.size} bytes` });
        if (r.accept !== undefined && !accepts(r.accept, meta)) throw new HttpError(400, "VALIDATION", `invalid ${f}: expected ${r.accept}, got ${meta.type}`, { field: f, expected: r.accept, actual: meta.type });
        return { url: `/api/_files/${meta.id}`, name: meta.name, type: meta.type, size: meta.size };
      };
      row[f] = t.startsWith("File[]") ? (Array.isArray(row[f]) ? await Promise.all(row[f].map(one)) : row[f]) : await one(row[f]);
    }
    const e = validate(vschema, model, row);
    if (e) throw new HttpError(400, "VALIDATION", `invalid ${e.field}: expected ${e.expected}, got ${e.actual}`, e);
    // Field rules: min/max (length of text or lists, value of numbers), match, unique.
    for (const [f, r] of Object.entries(schema.rules?.[model] ?? {})) {
      const v = row[f];
      if (v === null || v === undefined || /^File/.test(fields[f]) || (isAuth && f === "password" && !typed)) continue;
      const size = typeof v === "number" ? v : v.length;
      const unit = typeof v === "number" ? "" : Array.isArray(v) ? " items" : " characters";
      const bad = (expected, actual) => { throw new HttpError(400, "VALIDATION", `invalid ${f}: expected ${expected}, got ${actual}`, { field: f, expected, actual }); };
      if (r.min !== undefined && size < r.min) bad(`at least ${r.min}${unit}`, `${size}${unit}`);
      if (r.max !== undefined && size > r.max) bad(`at most ${r.max}${unit}`, `${size}${unit}`);
      if (r.match !== undefined && !new RegExp(r.match).test(v)) bad(`text matching /${r.match}/`, JSON.stringify(v));
      if (r.unique) {
        const other = parse(await s.get(`SELECT data FROM ${T} WHERE ${sql.eq(f, kind(f))}`, [sql.value(v, kind(f))]));
        if (other && other[key] !== row[key]) throw new HttpError(409, "CONFLICT", `${f} ${JSON.stringify(v)} is already used`, { field: f });
      }
    }
    if (isAuth && (typed || !isHashed(row.password))) {
      if (typed && row.password.length < MIN_PASSWORD) throw new HttpError(400, "VALIDATION", `invalid password: expected at least ${MIN_PASSWORD} characters`, { field: "password", expected: `String (min ${MIN_PASSWORD})`, actual: `${row.password.length} characters` });
      row.password = hashPassword(row.password);
    }
    if (isAuth) {
      const other = await byEmail(row.email);
      if (other && other[key] !== row[key]) throw new HttpError(409, "CONFLICT", `email '${row.email}' is already registered`);
    }
  };

  // The rows a delete takes with it: rows that reference this one block it (409), unless their
  // field is `cascade`: then they go too, and the rows that reference them. Nothing is deleted
  // until all of them are known.
  const doomed = async (id, into) => {
    for (const t of Object.values(tables)) {
      for (const [f, r] of Object.entries(t.refs)) {
        if (r.api !== name) continue;
        const users = await t.referencing(f, r.list, id);
        if (!users.length) continue;
        if (!schema.rules?.[t.model]?.[f]?.cascade) {
          throw new HttpError(409, "CONFLICT", `${name}/${id} is used by ${users.length} row(s) of ${t.name} (${f}); remove them first or mark ${t.model}.${f} \`cascade\``, { field: f, api: t.name });
        }
        for (const other of users) {
          if (into.some(([tt, i]) => tt === t && i === other)) continue;
          into.push([t, other]);
          await t.doomed(other, into);
        }
      }
    }
    return into;
  };

  return {
    name, model, access, readonly, key, isAuth, out, byEmail, find, doomed, T,
    async list(me, q) {
      const { where, order, limit, offset, args } = query(q, me);
      const include = Array.isArray(q?.include) ? q.include.map(String) : [];
      const rows = await s.all(`SELECT data FROM ${T} ${where} ${order} LIMIT ? OFFSET ?`, [...args, limit, offset]);
      return Promise.all(rows.map((r) => out(parse(r), true, include)));
    },
    async count(me, q) {
      const { where, args } = query({ where: q?.where, search: q?.search }, me);
      return Number((await s.get(`SELECT COUNT(*) AS n FROM ${T} ${where}`, args)).n);
    },
    get: async (id, me) => out(await find(id, me)),
    hasAdmin: async () => !!(await s.get(`SELECT 1 FROM ${T} WHERE ${sql.eq("role", kind("role"))} LIMIT 1`, [sql.value("admin", kind("role"))])),
    // `typed`: see `check` (false only for the password OAuth makes up).
    async create(body, me, typed = true) {
      const row = { ...body };
      for (const [f, v] of Object.entries(defaults)) if (row[f] === undefined) row[f] = structuredClone(v);
      // A list left out starts empty.
      for (const [f, t] of Object.entries(fields)) if (row[f] === undefined && t.endsWith("[]")) row[f] = [];
      if (key && (row[key] === undefined || row[key] === null)) row[key] = randomUUID();
      if (access === "private" && me && me !== ALL) row.owner = String(me[userKey]);
      // An account of a private accounts api is its own owner (unless a server fn gave it one).
      if (access === "private" && isAuth && (row.owner === undefined || row.owner === null)) row.owner = String(row[key]);
      await check(row, me, typed);
      const taken = () => new HttpError(409, "CONFLICT", `${key} '${row[key]}' already exists`);
      if (await s.get(`SELECT 1 FROM ${T} WHERE id = ?`, [String(row[key])])) throw taken();
      try {
        await write(`INSERT INTO ${T} (id, owner, data) VALUES (?, ?, ${sql.json})`, [String(row[key]), row.owner ?? null, JSON.stringify(row)], row);
      } catch (e) {
        if (e?.code === "23505" || /UNIQUE constraint/.test(e?.message ?? "")) throw taken(); // the same id, created in between
        throw e;
      }
      await changedHook(name, key ? row[key] : null, [snapshot(row)]);
      return out(row);
    },
    // The key and the owner never change; `replace` (PUT) drops omitted fields, update (PATCH) merges.
    // `typed`: false for a password the server makes up.
    async update(id, changes, me, replace = false, typed = !isAuth || changes.password !== undefined) {
      const prev = await find(id, me);
      // An account stored without an owner (before 0.3.2) becomes its own.
      const owner = isAuth ? (prev.owner ?? String(prev[key])) : prev.owner;
      const fixed = { ...(key ? { [key]: prev[key] } : {}), ...(access === "private" ? { owner } : {}) };
      const row = { ...(replace ? {} : prev), ...changes, ...fixed };
      if (isAuth && changes.password === undefined) row.password = prev.password;
      // Another email: nobody has proven it yet, and the links mailed to the old one stop working.
      const moved = isAuth && row.email !== prev.email;
      if (moved && "verified" in fields && changes.verified === undefined) row.verified = false;
      await check(row, me, typed);
      if (access === "private") await write(`UPDATE ${T} SET data = ${sql.json}, owner = ? WHERE id = ?`, [JSON.stringify(row), row.owner ?? null, String(prev[key])], row);
      else await write(`UPDATE ${T} SET data = ${sql.json} WHERE id = ?`, [JSON.stringify(row), String(prev[key])], row);
      if (moved) {
        await s.run(`DELETE FROM ${s.table("_proven")} WHERE "user" = ?`, [String(prev[key])]);
        await s.run(`DELETE FROM ${s.table("_tokens")} WHERE "user" = ? AND kind IN ('reset', 'verify')`, [String(prev[key])]);
      }
      await changedHook(name, key ? prev[key] : null, [snapshot(row), snapshot(prev)]);
      return out(row);
    },
    // All or nothing: this row and the `cascade` rows that go with it are deleted together.
    async remove(id, me) {
      const prev = await find(id, me);
      const rows = await doomed(prev[key], []);
      await s.batch([...rows.map(([t, i]) => [`DELETE FROM ${t.T} WHERE id = ?`, [String(i)]]), [`DELETE FROM ${T} WHERE id = ?`, [String(prev[key])]]]);
      // The rows deleted with it: not known one by one, so every live read of their apis reloads.
      for (const n of new Set(rows.map(([t]) => t.name))) if (n !== name) await changedHook(n, null, null);
      if (isAuth) await s.run(`DELETE FROM ${s.table("_proven")} WHERE "user" = ?`, [String(prev[key])]);
      const alone = !rows.some(([t]) => t.name === name);
      await changedHook(name, alone && key ? prev[key] : null, alone ? [snapshot(prev)] : null);
      return null;
    },
    refs, peek,
    link: (all, onChange) => { tables = all; changedHook = onChange; },
    referencing: async (f, list, id) => (await s.all(`SELECT id FROM ${T} WHERE ${list ? sql.has(f) : sql.eq(f, "text")}`, [list ? sql.item(String(id)) : sql.value(String(id), "text")])).map((r) => r.id),
  };
}

// Sends an email: through Resend (ART_RESEND_KEY, from ART_EMAIL_FROM), through any service that
// takes a JSON POST (ART_EMAIL_WEBHOOK: { to, subject, text }), or, with neither, written to the
// console and to <data>/outbox.jsonl (development).
export async function sendEmail(dataDir, { to, subject, text }) {
  const env = process.env;
  if (env.ART_RESEND_KEY) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env.ART_RESEND_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: env.ART_EMAIL_FROM ?? "onboarding@resend.dev", to, subject, text }),
    });
    if (!res.ok) throw new Error(`email not sent (${res.status})`);
    return;
  }
  if (env.ART_EMAIL_WEBHOOK) {
    const res = await fetch(env.ART_EMAIL_WEBHOOK, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to, subject, text }) });
    if (!res.ok) throw new Error(`email not sent (${res.status})`);
    return;
  }
  mkdirSync(dataDir, { recursive: true });
  appendFileSync(join(dataDir, "outbox.jsonl"), JSON.stringify({ t: new Date().toISOString(), to, subject, text }) + "\n");
  console.log(`[email to ${to}] ${subject}\n${text}\n`);
}

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// OAuth providers (`auth users with google, github`). Credentials: ART_<P>_ID and ART_<P>_SECRET;
// ART_<P>_AUTHORIZE / _TOKEN / _USER replace the endpoints (a self-hosted provider, or tests).
const PROVIDERS = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token",
    user: "https://openidconnect.googleapis.com/v1/userinfo", scope: "openid email profile",
    profile: (u) => (u.email && u.email_verified !== false ? { email: u.email, name: u.name ?? "" } : null),
  },
  github: {
    authorize: "https://github.com/login/oauth/authorize", token: "https://github.com/login/oauth/access_token",
    user: "https://api.github.com/user", scope: "read:user user:email",
    profile: (u) => (u.email ? { email: u.email, name: u.name ?? u.login ?? "" } : null),
  },
};
const providerConf = (name) => {
  const P = name.toUpperCase(), env = process.env, base = PROVIDERS[name];
  return { ...base, id: env[`ART_${P}_ID`], secret: env[`ART_${P}_SECRET`], authorize: env[`ART_${P}_AUTHORIZE`] ?? base.authorize, token: env[`ART_${P}_TOKEN`] ?? base.token, user: env[`ART_${P}_USER`] ?? base.user };
};

// AWS Signature V4 for S3 and compatible stores (R2, MinIO): the Authorization header for a request.
// `headers` must include host, x-amz-date and x-amz-content-sha256.
export function signV4({ method, url, headers, region, secret, key, service = "s3" }) {
  const u = new URL(url);
  const date = headers["x-amz-date"];
  const day = date.slice(0, 8);
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const query = [...u.searchParams].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
  const canonical = [method, u.pathname.split("/").map((p) => encodeURIComponent(decodeURIComponent(p))).join("/"), query, ...names.map((h) => `${h}:${lower[h]}`), "", names.join(";"), lower["x-amz-content-sha256"]].join("\n");
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", date, scope, sha256(canonical)].join("\n");
  const hmac = (k, s) => createHmac("sha256", k).update(s).digest();
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), service), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(toSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${key}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`;
}

// Where uploads live: an S3-compatible bucket (ART_S3_BUCKET, ART_S3_KEY, ART_S3_SECRET,
// ART_S3_REGION, ART_S3_ENDPOINT for R2/MinIO/...), else the database when it is Postgres (a
// serverless host has no disk to keep them), else the data directory. Objects are always served
// through the api, with this server's headers.
function fileStore(dataDir, s) {
  const env = process.env;
  if (!env.ART_S3_BUCKET && s.kind === "postgres") {
    const T = s.table("_file_data");
    return {
      put: async (id, body) => { await s.run(`INSERT INTO ${T} (id, body) VALUES (?, ?)`, [id, body]); },
      open: async (id) => [(await s.get(`SELECT body FROM ${T} WHERE id = ?`, [id]))?.body ?? Buffer.alloc(0)],
    };
  }
  if (!env.ART_S3_BUCKET) {
    const dir = join(dataDir, "files");
    return {
      put: async (id, body) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, id), body); },
      open: async (id) => createReadStream(join(dir, id)),
    };
  }
  const region = env.ART_S3_REGION ?? "us-east-1";
  const endpoint = (env.ART_S3_ENDPOINT ?? `https://s3.${region}.amazonaws.com`).replace(/\/$/, "");
  const call = async (method, id, body, type) => {
    const url = `${endpoint}/${env.ART_S3_BUCKET}/uploads/${id}`;
    const headers = { host: new URL(url).host, "x-amz-date": new Date().toISOString().replace(/[-:]|\.\d{3}/g, ""), "x-amz-content-sha256": body ? createHash("sha256").update(body).digest("hex") : sha256(""), ...(type ? { "content-type": type } : {}) };
    const authorization = signV4({ method, url, headers, region, secret: env.ART_S3_SECRET, key: env.ART_S3_KEY });
    const res = await fetch(url, { method, headers: { ...headers, authorization }, body });
    if (!res.ok) throw new HttpError(502, "STORAGE", `file storage answered ${res.status}`);
    return res;
  };
  return {
    put: async (id, body, type) => { await call("PUT", id, body, type); },
    open: async (id) => (await call("GET", id)).body,
  };
}

// `accept="image/*,.pdf"`: MIME types (with `type/*`) or extensions, like <input accept>.
function accepts(accept, { name, type }) {
  return accept.split(",").map((a) => a.trim().toLowerCase()).some((a) =>
    a.startsWith(".") ? name.toLowerCase().endsWith(a) : a.endsWith("/*") ? type.startsWith(a.slice(0, -1)) : type === a);
}

// POST /api/_files (the raw body, `content-type` and `x-file-name` headers) → { url, name, type, size };
// GET /api/_files/<id> → the file.
async function files(req, res, id, s, store) {
  const T = s.table("_files");
  if (req.method === "POST" && !id) {
    const tooLarge = () => { req.resume(); return new HttpError(413, "TOO_LARGE", `the file is larger than ${MAX_UPLOAD} bytes`); };
    if (Number(req.headers["content-length"] ?? 0) > MAX_UPLOAD) throw tooLarge();
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_UPLOAD) throw tooLarge();
      chunks.push(chunk);
    }
    const meta = {
      id: randomUUID(),
      name: decodeURIComponent(String(req.headers["x-file-name"] ?? "file")).replace(/[\\/]/g, "_").slice(0, 200) || "file",
      type: String(req.headers["content-type"] ?? "application/octet-stream").split(";")[0].trim().toLowerCase(),
      size,
    };
    await store.put(meta.id, Buffer.concat(chunks), meta.type);
    await s.run(`INSERT INTO ${T} (id, name, type, size) VALUES (?, ?, ?, ?)`, [meta.id, meta.name, meta.type, meta.size]);
    return send(res, 201, { url: `/api/_files/${meta.id}`, name: meta.name, type: meta.type, size: meta.size });
  }
  const meta = req.method === "GET" && id && (await s.get(`SELECT id, name, type, size FROM ${T} WHERE id = ?`, [id]));
  if (!meta) throw new HttpError(404, "NOT_FOUND", "no such file");
  const body = await store.open(meta.id); // before the headers, so a storage error is a proper 502
  res.writeHead(200, {
    "content-type": meta.type,
    "content-length": meta.size,
    "content-disposition": `${INLINE.test(meta.type) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(meta.name)}`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox",
    "cache-control": "public, max-age=31536000, immutable",
  });
  for await (const chunk of body) res.write(chunk);
  res.end();
}

function send(res, status, body, headers = {}) {
  if (body === undefined) return res.writeHead(status, headers).end();
  res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
}

async function readText(req) {
  // Too large: the rest is discarded (unread, the client would see a reset instead of the 413).
  const tooLarge = () => { req.resume(); return new HttpError(413, "TOO_LARGE", `the request body is larger than ${MAX_JSON} bytes`); };
  if (Number(req.headers["content-length"] ?? 0) > MAX_JSON) throw tooLarge();
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_JSON) throw tooLarge();
  }
  return raw;
}
async function readJson(req) {
  const raw = await readText(req);
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new HttpError(400, "BAD_JSON", "invalid JSON body"); }
}

// What a `server hook` gets: the other service's request. `body` is the JSON or the form it sent
// (else null) and `text` the body as it came, which is what a signature is computed on.
async function hookRequest(req, url) {
  const text = req.method === "GET" || req.method === "HEAD" ? "" : await readText(req);
  let body = null;
  if (/^application\/x-www-form-urlencoded/.test(req.headers["content-type"] ?? "")) body = Object.fromEntries(new URLSearchParams(text));
  else if (text) try { body = JSON.parse(text); } catch { /* neither: `text` has it */ }
  return { method: req.method, headers: { ...req.headers }, query: Object.fromEntries(url.searchParams), body, text };
}

// A path of this site to go back to after signing in with a provider ("/" for anything else: the
// address comes from the link, and it must never lead to another site).
const localPath = (path) => {
  const u = typeof path === "string" && path.length < 1000 && path.startsWith("/") ? URL.parse(path, "http://app") : null;
  const local = u && u.host === "app" ? u.pathname + u.search + u.hash : "/";
  return local.startsWith("//") ? "/" : local;
};
const withAuth = (path, what) => {
  const u = new URL(path, "http://app");
  u.searchParams.set("auth", what);
  return u.pathname + u.search + u.hash;
};

const cookieOf = (req) => Object.fromEntries((req.headers.cookie ?? "").split(";").map((c) => c.trim().split("=")).filter((p) => p.length === 2))[COOKIE];
// The visitor's address. On Vercel the platform sets x-forwarded-for (a visitor can't); elsewhere
// it's the connection's.
const addressOf = (req) => (process.env.VERCEL ? req.headers["x-forwarded-for"]?.split(",")[0].trim() : null) ?? req.socket?.remoteAddress ?? "";

// Resolves to an async (req, res) => boolean handler; true when the request was an /api/ call.
// `fns`: the compiled server functions ({ name: async ({ db, me, fail }, ...args) => any }).
// `jobs`: what the page doesn't call: the scheduled `server job`s ({ name: { every: ms, run } };
// `handler.stop()` cancels them) and the `server hook`s ({ name: { hook: true, run } }).
// The data goes to Postgres when DATABASE_URL is set (`options.databaseUrl`), else to SQLite in
// `dataDir`. Rejects when the stored rows can't follow the models (see `migrate`).
export async function createApi(schema, dataDir, fns = {}, background = {}, options = {}) {
  const hooks = Object.fromEntries(Object.entries(background).filter(([, j]) => j.hook));
  const jobs = Object.fromEntries(Object.entries(background).filter(([, j]) => !j.hook));
  // The app's public address for links in emails: ART_ORIGIN (https://app.example.com). The Origin
  // and Host headers come from whoever sends the request, so a reset link built from them could
  // carry the token to another site; without ART_ORIGIN only a local address is trusted.
  const ORIGIN = process.env.ART_ORIGIN && URL.parse(process.env.ART_ORIGIN)?.origin;
  if (process.env.ART_ORIGIN && (!ORIGIN || ORIGIN === "null")) throw new Error(`ART_ORIGIN must be an address like https://app.example.com, not '${process.env.ART_ORIGIN}'`);
  const s = await openStore(dataDir, options);
  let saved = false; // one backup per start, before the first migration
  const backup = () => {
    if (saved || s.kind !== "sqlite") return;
    saved = true;
    s.backup(join(dataDir, `art-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.db`));
  };
  const tables = Object.fromEntries(Object.entries(schema.apis).map(([n, a]) => [n, makeTable(schema, s, n, a)]));
  // Tables and migrations. Postgres skips them when the models are those of its last start (one
  // query instead of dozens: a serverless function starts often).
  const version = JSON.stringify({ storage: 3, models: schema.models, rules: schema.rules ?? {}, defaults: schema.defaults ?? {}, apis: schema.apis });
  const known = s.kind === "postgres" && (await s.get(`SELECT fields FROM ${s.table("_schema")} WHERE api = '*'`).catch(() => null))?.fields === version;
  try {
    if (!known) {
      await s.setup(async (tx) => {
        await baseTables(tx);
        for (const [n, a] of Object.entries(schema.apis)) await setupTable(tx, schema, dataDir, n, a, backup);
        if (tx.kind === "postgres") await tx.run(`INSERT INTO ${tx.table("_schema")} (api, fields) VALUES ('*', ?) ON CONFLICT (api) DO UPDATE SET fields = excluded.fields`, [version]);
      });
    }
    await loadNoIndex(s);
    // A job's first run is one interval after its first start.
    for (const name of Object.keys(jobs)) await s.run(`INSERT INTO ${s.table("_jobs")} (name, last) VALUES (?, ?) ON CONFLICT DO NOTHING`, [name, Date.now()]);
  } catch (e) {
    await s.close();
    throw e;
  }

  // Live data (`data ... live`). Each change is an event: the api, the row's id and its short plain
  // values before and after (`snapshot`). With Postgres every instance hears every change
  // (LISTEN/NOTIFY), when the app has `live`. Browsers never get the values:
  // - over a WebSocket (/api/_live), each page says what its live data read (`liveSpecs`) and hears
  //   only which of them changed, so a page reloads only the data a change concerns;
  // - the event stream (/api/_events, when a WebSocket can't connect) names the apis that changed.
  const streams = new Set();
  const sockets = new Set(); // { conn, me, subs: Map<data key, specs> }
  // The apis whose rows show another api's rows (a relation, expanded when read): their data also
  // changes when those rows do.
  const readers = Object.fromEntries(Object.keys(tables).map((n) => [n, new Set()]));
  for (let grew = true; grew; ) {
    grew = false;
    for (const [a, t] of Object.entries(tables)) {
      for (const { api: b } of Object.values(t.refs)) {
        for (const x of [a, ...readers[a]]) if (readers[b] && x !== b && !readers[b].has(x)) { readers[b].add(x); grew = true; }
      }
    }
  }
  const visible = (t, row, me) => {
    if (t.access !== "private") return true;
    const mine = me ? String(me[users.key]) : null;
    return !!mine && (row.owner === undefined || String(row.owner) === mine || (t.isAuth && String(row[t.key]) === mine));
  };
  const sameValue = (a, b) => a === b || (a !== null && b !== null && a !== undefined && String(a) === String(b));
  // Does a change concern one live read? `sp`: { a, i } (a get), { a, w } (a list or a count with
  // that where), { fn: apis } (a server fn that read those apis), { any: true } (anything).
  const concerns = (sp, ev, me) => {
    if (sp.any) return true;
    if (sp.fn) return sp.fn.some((n) => n === ev.a || readers[ev.a]?.has(n));
    if (sp.a !== ev.a) return readers[ev.a]?.has(sp.a) ?? false;
    const t = tables[ev.a];
    if (!t || !Array.isArray(ev.r)) return true; // which rows isn't known: every read of the api
    if (sp.i !== undefined) return ev.i === null || ev.i === undefined || sameValue(ev.i, sp.i);
    return ev.r.some((row) => row && visible(t, row, me) && Object.entries(sp.w ?? {}).every(([f, v]) =>
      v === null ? row[f] === null || row[f] === undefined || !(f in row) : typeof v === "object" || !(f in row) || sameValue(row[f], v)));
  };
  const deliver = (ev) => {
    if (!ev || typeof ev.a !== "string") return;
    const names = [ev.a, ...(readers[ev.a] ?? [])];
    for (const res of streams) for (const n of names) res.write(`data: ${n}\n\n`);
    for (const c of sockets) {
      const keys = [];
      for (const [k, specs] of c.subs) if (specs.some((sp) => concerns(sp, ev, c.me))) keys.push(k);
      if (keys.length) c.conn.send(JSON.stringify({ t: "ch", k: keys }));
    }
  };
  // A NOTIFY from another instance: an event, or (an instance of an older version) an api's name.
  const hear = (payload) => {
    let ev = null;
    try { ev = JSON.parse(payload); } catch { /* a name */ }
    deliver(ev && typeof ev === "object" && typeof ev.a === "string" ? ev : { a: String(payload), i: null, r: null });
  };
  const channel = `art_${options.pgSchema ?? process.env.ART_PG_SCHEMA ?? "public"}`;
  const shared = s.kind === "postgres" && !!schema.live;
  let listening = null; // resolves to the function that stops listening
  const startListening = () => {
    if (shared && !listening) listening = s.listen(channel, hear).catch((e) => { console.error(`live: ${e.message}`); listening = null; return null; });
  };
  const stopListening = () => {
    if (!streams.size && !sockets.size && listening) { const l = listening; listening = null; l.then((stop) => stop?.()); }
  };
  const changed = async (name, id = null, rows = null) => {
    const ev = { a: name, i: id ?? null, r: rows };
    if (!shared) return deliver(ev);
    let payload = JSON.stringify(ev);
    // A NOTIFY carries at most 8000 bytes: without the values, every read of the api reloads.
    if (Buffer.byteLength(payload) > 7900) payload = JSON.stringify({ a: name, i: id ?? null, r: null });
    try {
      await s.notify(channel, payload);
    } catch (e) {
      console.error(`live: ${e.message}`);
      return deliver(ev);
    }
    if (!listening) deliver(ev); // this instance's own clients hear it through LISTEN otherwise
  };
  for (const t of Object.values(tables)) t.link(tables, changed);
  const users = schema.auth ? tables[schema.auth] : null;
  const hasRoles = !!users && "role" in (schema.models[users.model] ?? {});
  const isAdmin = (me) => hasRoles && me?.role === "admin";
  const SESSIONS = s.table("_sessions"), TOKENS = s.table("_tokens"), JOBS = s.table("_jobs"), PROVEN = s.table("_proven");
  const prove = (id) => s.run(`INSERT INTO ${PROVEN} ("user") VALUES (?) ON CONFLICT DO NOTHING`, [String(id)]);

  // Sessions expire after SESSION_DAYS on the server too (not only the cookie).
  const currentUser = async (req) => {
    const token = cookieOf(req);
    const row = token && (await s.get(`SELECT "user", expires FROM ${SESSIONS} WHERE token = ?`, [token]));
    if (!row || !users) return null;
    if (row.expires !== null && row.expires < Date.now()) {
      await s.run(`DELETE FROM ${SESSIONS} WHERE token = ?`, [token]);
      return null;
    }
    try { return await users.find(row.user, ALL); } catch { return null; }
  };
  // Over HTTPS (the proxy says so) the cookie is marked Secure: browsers never send it in clear.
  const secure = (req) => (req.headers["x-forwarded-proto"] === "https" || req.socket?.encrypted ? "; Secure" : "");
  const startSession = async (req, user) => {
    const token = randomBytes(24).toString("hex");
    await s.run(`INSERT INTO ${SESSIONS} (token, "user", expires) VALUES (?, ?, ?)`, [token, String(user[users.key]), Date.now() + SESSION_DAYS * 86_400_000]);
    return { "set-cookie": `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86_400}${secure(req)}` };
  };
  // Server fns get unscoped tables; `me` is the logged-in user without password. Their calls
  // return promises: the compiler awaits each `db.<api>.<method>(...)` of a server fn.
  const email = (to, subject, text) => sendEmail(dataDir, { to, subject, text });
  const store = fileStore(dataDir, s);
  const db = Object.fromEntries(Object.entries(tables).map(([n, t]) => [n, {
    list: (q) => t.list(ALL, q),
    count: (q) => t.count(ALL, q),
    get: async (id) => {
      try { return await t.get(id, ALL); } catch (e) { if (e instanceof HttpError && e.status === 404) return null; throw e; }
    },
    create: (obj) => t.create(obj, ALL),
    update: (id, changes) => t.update(id, changes, ALL),
    remove: (id) => t.remove(id, ALL),
  }]));
  const fail = (message, status = 400) => { throw new HttpError(status, "FAILED", String(message)); };
  const failedLogins = new Map(); // "email|address" → times of failed attempts (also reset requests)
  // Email verification is on when the accounts model has `verified: Bool`.
  const verifies = !!users && schema.models[users.model]?.verified === "Bool";
  let warnedOrigin = false;
  const linkOrigin = (req) => {
    if (ORIGIN) return ORIGIN;
    const host = req.headers.host ?? "";
    if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return `http://${host}`;
    if (!warnedOrigin) { warnedOrigin = true; console.error("set ART_ORIGIN (e.g. https://app.example.com) to send verification and password reset emails"); }
    return null;
  };
  // Emails a one-time link (`<origin><path>?token=...`, valid 1 hour) to the user.
  const mailToken = async (req, user, kind, subject, path, action) => {
    const origin = linkOrigin(req);
    if (!origin) return;
    const token = randomBytes(32).toString("hex");
    await s.run(`INSERT INTO ${TOKENS} (hash, kind, "user", expires) VALUES (?, ?, ?, ?)`, [sha256(token), kind, String(user[users.key]), Date.now() + 3_600_000]);
    await sendEmail(dataDir, { to: user.email, subject, text: `${action}: ${origin}${path}?token=${token}\n\nThe link works for one hour. If you didn't ask for it, ignore this email.` });
  };

  // A job never overlaps itself; a failure is logged and the next run happens as scheduled. When
  // each one last ran is stored, so a server that restarts or sleeps (a host that stops idle apps)
  // still runs an `every "1d"` job once a day: it's due as soon as its interval has passed. A run
  // is claimed by moving that time, so of several servers sharing the database only one runs it.
  // Serverless hosts have no timers: there a scheduler calls /api/_jobs (`art build --vercel`
  // sets up Vercel Cron), which runs the jobs that are due.
  const running = new Set();
  const runJob = async (name, job) => {
    const now = Date.now();
    if (running.has(name) || !(await s.run(`UPDATE ${JOBS} SET last = ? WHERE name = ? AND last <= ?`, [now, name, now - job.every]))) return false;
    running.add(name);
    try { await job.run({ db, fail, email }); } catch (e) { console.error(`server job ${name}:`, e?.message ?? e); } finally { running.delete(name); }
    return true;
  };
  const timers = process.env.VERCEL ? [] : Object.entries(jobs).flatMap(([name, job]) => {
    const tick = () => runJob(name, job).catch((e) => console.error(`server job ${name}:`, e?.message ?? e));
    const timer = setInterval(tick, Math.min(job.every, 60_000));
    const first = setTimeout(tick, 1000); // overdue from before a restart
    timer.unref?.();
    first.unref?.();
    return [timer, first];
  });

  // Api requests allowed per address per minute (ART_RATE_LIMIT, 0 = no limit); the counts of the
  // current minute, and counters for /api/_metrics.
  const RATE_LIMIT = Number(process.env.ART_RATE_LIMIT ?? 600);
  let window = { start: Date.now(), hits: new Map() };
  const metrics = { requests: new Map(), seconds: 0, count: 0 };
  const handler = async (req, res) => {
    const url = URL.parse(req.url ?? "/", "http://localhost");
    if (!url) { res.writeHead(400).end(); return true; } // e.g. `GET http://[x`: not a URL
    if (!url.pathname.startsWith("/api/")) return false;
    const t0 = performance.now();
    res.on?.("finish", () => {
      const key = `${req.method}|${res.statusCode}`;
      metrics.requests.set(key, (metrics.requests.get(key) ?? 0) + 1);
      metrics.seconds += (performance.now() - t0) / 1000;
      metrics.count++;
    });
    try {
      if (url.pathname === "/api/_metrics") {
        const lines = ["# TYPE art_requests_total counter", ...[...metrics.requests].map(([k, n]) => { const [m, st] = k.split("|"); return `art_requests_total{method="${m}",status="${st}"} ${n}`; }),
          "# TYPE art_request_seconds_sum counter", `art_request_seconds_sum ${metrics.seconds.toFixed(3)}`, "# TYPE art_request_seconds_count counter", `art_request_seconds_count ${metrics.count}`,
          "# TYPE art_live_streams gauge", `art_live_streams ${streams.size}`, "# TYPE art_live_sockets gauge", `art_live_sockets ${sockets.size}`];
        res.writeHead(200, { "content-type": "text/plain; version=0.0.4" }).end(lines.join("\n") + "\n");
        return true;
      }
      if (RATE_LIMIT && url.pathname !== "/api/_events") {
        if (Date.now() - window.start > 60_000) window = { start: Date.now(), hits: new Map() };
        const who = req.headers["x-forwarded-for"]?.split(",")[0].trim() ?? req.socket?.remoteAddress ?? "";
        const n = (window.hits.get(who) ?? 0) + 1;
        window.hits.set(who, n);
        if (n > RATE_LIMIT) throw new HttpError(429, "TOO_MANY_REQUESTS", "too many requests; try again in a minute");
      }
      if (url.pathname === "/api/_events" && req.method === "GET") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
        res.write(": live\n\n");
        streams.add(res);
        startListening();
        const ping = setInterval(() => res.write(": ping\n\n"), 25000);
        ping.unref?.(); // an open stream doesn't keep the process alive
        req.on("close", () => {
          clearInterval(ping);
          streams.delete(res);
          stopListening();
        });
        return true;
      }
      if (url.pathname === "/api/_health") return send(res, 200, { ok: true }), true;
      // The jobs that are due (a scheduler's call; running them early is impossible).
      if (url.pathname === "/api/_jobs") {
        if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) throw new HttpError(401, "UNAUTHORIZED", "this needs the CRON_SECRET");
        const ran = [];
        for (const [name, job] of Object.entries(jobs)) if (await runJob(name, job)) ran.push(name);
        return send(res, 200, { ran }), true;
      }
      // A `server hook`: another service's call, with no session and in its own format.
      const h = /^\/api\/_hook\/([\w$]+)\/?$/.exec(url.pathname);
      if (h) {
        if (!Object.hasOwn(hooks, h[1])) throw new HttpError(404, "NOT_FOUND", `no server hook named '${h[1]}'`);
        const answer = await hooks[h[1]].run({ db, fail, email }, await hookRequest(req, url));
        // A text is answered as it is (a service that checks the address wants its own word back).
        if (typeof answer === "string") return res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(answer), true;
        return send(res, 200, answer ?? { ok: true }), true;
      }
      // CSRF: a cross-site page can't send these without a CORS preflight (which this server never
      // answers): writes must be JSON, uploads must carry x-file-name.
      const fm = /^\/api\/_files(?:\/([\w-]+))?$/.exec(url.pathname);
      const writes = req.method === "POST" || req.method === "PUT" || req.method === "PATCH"; // a cross-site DELETE needs a preflight anyway
      if (writes && (fm ? req.headers["x-file-name"] === undefined : !String(req.headers["content-type"] ?? "").startsWith("application/json"))) {
        throw new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", fm ? "uploads need an x-file-name header" : "send JSON (content-type: application/json)");
      }
      if (fm) return await files(req, res, fm[1], s, store), true;
      const me = await currentUser(req);
      const publicMe = me && (await users.out(me));
      const body = req.method === "POST" || req.method === "PATCH" || req.method === "PUT" ? await readJson(req) : undefined;

      // ---------- auth ----------
      // ---------- OAuth: /api/_auth/oauth/<provider>?to=<path> → the provider → .../callback → the path, signed in ----------
      const o = /^\/api\/_auth\/oauth\/(\w+)(\/callback)?$/.exec(url.pathname);
      if (o && req.method === "GET") {
        if (!users || !(schema.oauth ?? []).includes(o[1])) throw new HttpError(404, "NOT_FOUND", `sign-in with ${o[1]} is not enabled`);
        const p = providerConf(o[1]);
        if (!p.id || !p.secret) throw new HttpError(500, "OAUTH_CONFIG", `set ART_${o[1].toUpperCase()}_ID and ART_${o[1].toUpperCase()}_SECRET`);
        const origin = ORIGIN || `${req.headers["x-forwarded-proto"] ?? "http"}://${req.headers.host}`;
        const redirect = `${origin}/api/_auth/oauth/${o[1]}/callback`;
        const stateCookie = "art_oauth";
        if (!o[2]) {
          const state = randomBytes(16).toString("hex");
          const back = encodeURIComponent(localPath(url.searchParams.get("to") ?? "/"));
          const to = new URL(p.authorize);
          for (const [k, v] of Object.entries({ client_id: p.id, redirect_uri: redirect, response_type: "code", scope: p.scope, state })) to.searchParams.set(k, v);
          res.writeHead(302, { location: to.href, "set-cookie": `${stateCookie}=${state}.${back}; HttpOnly; SameSite=Lax; Path=/api/_auth/oauth; Max-Age=600` }).end();
          return true;
        }
        // The state must match the cookie set when the flow started (CSRF). It also says where the
        // person goes back to. This is a page they see: what goes wrong is told there (`?auth=`).
        const cookie = Object.fromEntries((req.headers.cookie ?? "").split(";").map((c) => c.trim().split("=")))[stateCookie] ?? "";
        const [sent, path = ""] = cookie.split(".");
        let back = "/";
        try { back = localPath(decodeURIComponent(path)); } catch { /* not one of ours */ }
        const clear = `${stateCookie}=; Path=/api/_auth/oauth; Max-Age=0`;
        const goBack = (what) => res.writeHead(302, { location: withAuth(back, what), "set-cookie": clear }).end();
        if (!sent || sent !== url.searchParams.get("state")) return res.writeHead(302, { location: withAuth(back, "expired") }).end(), true;
        const refused = url.searchParams.get("error");
        if (refused) return goBack(refused === "access_denied" ? "cancelled" : "failed"), true;
        let prof = null;
        try {
          const tok = await (await fetch(p.token, {
            method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
            body: new URLSearchParams({ client_id: p.id, client_secret: p.secret, code: url.searchParams.get("code") ?? "", redirect_uri: redirect, grant_type: "authorization_code" }),
          })).json();
          if (!tok.access_token) throw new Error(`it gave no token (${tok.error ?? "no error given"})`);
          const auth = { authorization: `Bearer ${tok.access_token}`, accept: "application/json", "user-agent": "artscript" };
          const info = await (await fetch(p.user, { headers: auth })).json();
          // GitHub may hide the email in the profile: ask for the primary, verified one.
          if (o[1] === "github" && !info.email) {
            const emails = await (await fetch(new URL("/user/emails", p.user).href, { headers: auth })).json();
            info.email = Array.isArray(emails) ? emails.find((e) => e.primary && e.verified)?.email : undefined;
          }
          prof = p.profile(info);
          if (!prof) throw new Error("it shared no verified email");
        } catch (e) {
          console.error(`sign-in with ${o[1]}: ${e?.message ?? e}`);
          return goBack("failed"), true;
        }
        let replaced = false;
        let user = await users.byEmail(prof.email);
        if (!user) {
          const m = schema.models[users.model];
          // The password is made up (nobody types it): the rules of `password` don't apply to it.
          user = await users.create({
            email: prof.email, password: randomBytes(24).toString("hex"),
            ...("name" in m && /^String/.test(m.name) ? { name: prof.name || prof.email.split("@")[0] } : {}),
            ...(hasRoles ? { role: (await users.hasAdmin()) ? "user" : "admin" } : {}),
            ...(verifies ? { verified: true } : {}),
          }, ALL, false);
        } else if (!(verifies && user.verified) && !(await s.get(`SELECT 1 FROM ${PROVEN} WHERE "user" = ?`, [String(user[users.key])]))) {
          // Someone signed up with this email and a password, and nobody proved it was theirs: it may
          // have been another person, waiting for the owner. From here on the account is the owner's:
          // that password and its sessions stop working (a reset link gives them a new one).
          await users.update(user[users.key], { password: randomBytes(24).toString("hex"), ...(verifies ? { verified: true } : {}) }, ALL, false, false);
          await s.run(`DELETE FROM ${SESSIONS} WHERE "user" = ?`, [String(user[users.key])]);
          replaced = true;
        }
        await prove(user[users.key]);
        const session = await startSession(req, user);
        res.writeHead(302, { location: replaced ? withAuth(back, "linked") : back, "set-cookie": [session["set-cookie"], clear] }).end();
        return true;
      }

      const a = /^\/api\/_auth\/(signup|login|logout|logout-all|me|reset-request|reset|verify)$/.exec(url.pathname);
      if (a) {
        if (!users) throw new HttpError(404, "NOT_FOUND", "auth is not enabled");
        if (a[1] === "me") return send(res, 200, publicMe), true;
        // Every session of this user, on every device.
        if (a[1] === "logout-all") {
          if (me) await s.run(`DELETE FROM ${SESSIONS} WHERE "user" = ?`, [String(me[users.key])]);
          return send(res, 204, undefined, { "set-cookie": `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0` }), true;
        }
        if (a[1] === "logout") {
          await s.run(`DELETE FROM ${SESSIONS} WHERE token = ?`, [cookieOf(req) ?? ""]);
          return send(res, 204, undefined, { "set-cookie": `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0` }), true;
        }
        if (a[1] === "signup") {
          // Nobody picks their own role (the first account is the admin, the rest are users),
          // nobody marks their own email as verified, and in a private accounts api the new
          // account is its own owner.
          const fields = { ...body, ...(hasRoles ? { role: (await users.hasAdmin()) ? "user" : "admin" } : {}), ...(verifies ? { verified: false } : {}) };
          if (users.access === "private") delete fields.owner;
          const user = await users.create(fields, ALL);
          if (verifies) await mailToken(req, user, "verify", "Confirm your email", "/verify-email", "Confirm your email address");
          return send(res, 201, user, await startSession(req, user)), true;
        }
        // Password reset: the same answer whether the account exists or not (no enumeration).
        if (a[1] === "reset-request") {
          const user = await users.byEmail(String(body.email));
          const key = `reset|${String(body.email).toLowerCase()}`;
          const recent = (failedLogins.get(key) ?? []).filter((t) => Date.now() - t < 3_600_000);
          if (user && recent.length < 5) {
            failedLogins.set(key, [...recent, Date.now()]);
            await mailToken(req, user, "reset", "Reset your password", "/reset-password", "Set a new password");
          }
          return send(res, 204), true;
        }
        if (a[1] === "reset" || a[1] === "verify") {
          const kind = a[1] === "reset" ? "reset" : "verify";
          const row = await s.get(`SELECT "user", expires FROM ${TOKENS} WHERE hash = ? AND kind = ?`, [sha256(String(body.token ?? "")), kind]);
          if (!row || row.expires < Date.now()) throw new HttpError(400, "BAD_TOKEN", "this link is invalid or has expired");
          await s.run(`DELETE FROM ${TOKENS} WHERE hash = ?`, [sha256(String(body.token))]);
          if (kind === "reset") {
            await users.update(row.user, { password: String(body.password ?? "") }, ALL);
            await s.run(`DELETE FROM ${SESSIONS} WHERE "user" = ?`, [row.user]); // every device signs in again
          } else await users.update(row.user, { verified: true }, ALL);
          await prove(row.user); // the link was in their inbox
          return send(res, 204), true;
        }
        const key = `${String(body.email).toLowerCase()}|${addressOf(req)}`;
        const now = Date.now();
        const tries = (failedLogins.get(key) ?? []).filter((t) => now - t < LOGIN_WINDOW);
        if (tries.length >= LOGIN_TRIES) throw new HttpError(429, "TOO_MANY_ATTEMPTS", "too many failed logins; try again in a few minutes");
        const user = await users.byEmail(body.email);
        if (!user || !checkPassword(body.password, user.password)) {
          failedLogins.set(key, [...tries, now]);
          throw new HttpError(401, "LOGIN_FAILED", "wrong email or password");
        }
        failedLogins.delete(key);
        return send(res, 200, await users.out(user), await startSession(req, user)), true;
      }

      // ---------- live: a one-time pass for the WebSocket ----------
      // The page asks for it with its cookie (a JSON POST, which a cross-site page can't send) and
      // opens /api/_live?t=<pass> with it: the socket is the signed-in user's without relying on
      // the browser sending cookies with a WebSocket.
      if (url.pathname === "/api/_live" && req.method === "POST") {
        // Without sockets (ART_WEBSOCKET=off, or on Vercel unless it is on) the page uses the event stream at once.
        const socketsOn = process.env.ART_WEBSOCKET === "on" || (process.env.ART_WEBSOCKET !== "off" && !process.env.VERCEL);
        if (!socketsOn) return send(res, 200, { pass: null }), true; // no WebSocket here: the page uses /api/_events
        const pass = randomBytes(24).toString("hex");
        const now = Date.now();
        if (Math.random() < 0.05) await s.run(`DELETE FROM ${TOKENS} WHERE kind = 'live' AND expires < ?`, [now]);
        await s.run(`INSERT INTO ${TOKENS} (hash, kind, "user", expires) VALUES (?, 'live', ?, ?)`, [sha256(pass), me && users ? String(me[users.key]) : "", now + 60_000]);
        return send(res, 200, { pass }), true;
      }

      // ---------- server functions ----------
      const f = /^\/api\/_fn\/([\w$]+)$/.exec(url.pathname);
      if (f) {
        if (!Object.hasOwn(fns, f[1]) || req.method !== "POST") throw new HttpError(404, "NOT_FOUND", `no server fn named '${f[1]}'`);
        // The apis it read (x-art-reads): a live `data` that calls it reloads when they change.
        const reads = new Set();
        const watched = Object.fromEntries(Object.entries(db).map(([n, t]) => [n, { ...t, list: (q) => (reads.add(n), t.list(q)), count: (q) => (reads.add(n), t.count(q)), get: (id) => (reads.add(n), t.get(id)) }]));
        const result = await fns[f[1]]({ db: watched, me: publicMe, fail, email }, ...(Array.isArray(body.args) ? body.args : []));
        return send(res, 200, result ?? null, { "x-art-reads": [...reads].join(",") }), true;
      }

      // ---------- REST ----------
      const m = /^\/api\/([\w-]+)(?:\/([^/]+))?\/?$/.exec(url.pathname);
      const t = m && tables[m[1]];
      if (!t) throw new HttpError(404, "NOT_FOUND", `no api named '${m?.[1] ?? url.pathname}'`);
      const write = req.method !== "GET";
      // `login`/`private` apis and the accounts api need a session; `admin` apis need one to write.
      if ((t.access === "login" || t.access === "private" || t.isAuth || (t.access === "admin" && write)) && !me) {
        throw new HttpError(401, "LOGIN_REQUIRED", `log in to use /api/${t.name}`);
      }
      if (t.access === "admin" && write && !isAdmin(me)) throw new HttpError(403, "FORBIDDEN", `only admins can change /api/${t.name}`);
      // `readonly`: clients only read; rows are written by server fns (`db.<api>`).
      if (t.readonly && write) throw new HttpError(403, "FORBIDDEN", `/api/${t.name} is read-only`);
      const id = m[2] === undefined ? null : decodeURIComponent(m[2]);
      // Accounts: create them with auth.signup; each user changes only themselves (admins: anyone),
      // and only admins change roles.
      if (t.isAuth && write) {
        if (id === null) throw new HttpError(403, "FORBIDDEN", "create accounts with auth.signup");
        if (String(me[t.key]) !== id && !isAdmin(me)) throw new HttpError(403, "FORBIDDEN", "you can only change your own account");
        if (hasRoles && body && "role" in body && !isAdmin(me)) throw new HttpError(403, "FORBIDDEN", "only admins can change roles");
        // Only the link in an email verifies it, and a new email starts unverified.
        if (verifies && body && !isAdmin(me)) {
          if (body.verified && !me.verified) throw new HttpError(403, "FORBIDDEN", "the email is verified with the link sent to it");
          body.verified = me.verified === true && (body.email === undefined || body.email === me.email);
        }
      }
      const isObj = body === undefined || (typeof body === "object" && body !== null && !Array.isArray(body));
      if (!isObj) throw new HttpError(400, "VALIDATION", `invalid body: expected ${t.model}`, { field: "(body)", expected: t.model, actual: typeof body });
      if (req.method === "GET") {
        let q;
        try { q = url.searchParams.has("q") ? JSON.parse(url.searchParams.get("q")) : {}; } catch { throw new HttpError(400, "BAD_QUERY", "q must be JSON"); }
        if (id === "_count") return send(res, 200, await t.count(me, q)), true;
        return send(res, 200, id === null ? await t.list(me, q) : await t.get(id, me)), true;
      }
      if (req.method === "POST" && id === null) return send(res, 201, await t.create(body, me)), true;
      if ((req.method === "PATCH" || req.method === "PUT") && id !== null) {
        const before = verifies && t.isAuth && "email" in (body ?? {}) ? (await t.find(id, me)).email : null;
        const row = await t.update(id, body, me, req.method === "PUT");
        // A new email is verified like the first one.
        if (before !== null && row.email !== before) await mailToken(req, row, "verify", "Confirm your email", "/verify-email", "Confirm your email address");
        // A new password signs out that user's other sessions.
        if (t.isAuth && body.password !== undefined) await s.run(`DELETE FROM ${SESSIONS} WHERE "user" = ? AND token != ?`, [String(row[t.key]), cookieOf(req) ?? ""]);
        return send(res, 200, row), true;
      }
      if (req.method === "DELETE" && id !== null) return send(res, 204, (await t.remove(id, me)) ?? undefined), true;
      throw new HttpError(405, "METHOD_NOT_ALLOWED", `${req.method} not allowed here`);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, e.body), true;
      console.error(e);
      return send(res, 500, { error: "SERVER_ERROR", message: String(e?.message ?? e) }), true;
    }
  };
  // A WebSocket for live data: /api/_live?t=<pass>. Without a pass it is anonymous (public apis
  // only). Each message from the page: { t: "sub", k, s } (what one live data read), { t: "unsub", k }.
  // To the page: { t: "ch", k: [keys] } (those data changed). False when the upgrade isn't this.
  const MAX_SUBS = 500;
  let beat = null;
  handler.upgrade = (req, socket, head) => {
    const url = URL.parse(req.url ?? "/", "http://localhost");
    if (url?.pathname !== "/api/_live") return false;
    (async () => {
      const pass = url.searchParams.get("t") ?? "";
      let me = null;
      if (pass) {
        const row = await s.get(`SELECT "user", expires FROM ${TOKENS} WHERE hash = ? AND kind = 'live'`, [sha256(pass)]);
        if (!row || row.expires < Date.now()) return rejectUpgrade(socket, 401, "Unauthorized");
        await s.run(`DELETE FROM ${TOKENS} WHERE hash = ?`, [sha256(pass)]);
        if (row.user && users) { try { me = await users.find(row.user, ALL); } catch { me = null; } }
      }
      const conn = acceptWebSocket(req, socket, head);
      if (!conn) return;
      const c = { conn, me, subs: new Map() };
      sockets.add(c);
      startListening();
      // A ping every 25 s keeps proxies from closing a quiet connection; one silent for 70 s is gone.
      beat ??= setInterval(() => {
        for (const x of sockets) { if (Date.now() - x.conn.lastSeen > 70_000) x.conn.close(1001, "gone"); else x.conn.ping(); }
      }, 25_000);
      beat.unref?.();
      conn.on("message", (text) => {
        let m = null;
        try { m = JSON.parse(text); } catch { return conn.close(1003, "send JSON"); }
        if (m?.t === "sub" && typeof m.k === "string" && m.k.length <= 64) {
          if (c.subs.size < MAX_SUBS || c.subs.has(m.k)) c.subs.set(m.k, liveSpecs(m.s, c.me));
        } else if (m?.t === "unsub" && typeof m.k === "string") c.subs.delete(m.k);
      });
      conn.on("close", () => {
        sockets.delete(c);
        if (!sockets.size && beat) { clearInterval(beat); beat = null; }
        stopListening();
      });
      conn.send('{"t":"hi"}');
    })().catch((e) => {
      console.error(`live: ${e?.message ?? e}`);
      rejectUpgrade(socket, 500, "Internal Server Error");
    });
    return true;
  };
  // What a page says one live data read, kept only for apis it may read.
  const readable = (n, me) => { const t = tables[n]; return !!t && (!!me || (t.access !== "login" && t.access !== "private" && !t.isAuth)); };
  const liveSpecs = (raw, me) => (Array.isArray(raw) ? raw.slice(0, 20) : []).flatMap((sp) => {
    if (!sp || typeof sp !== "object") return [];
    if (sp.any === true) return [{ any: true }];
    if (Array.isArray(sp.fn)) return [{ fn: sp.fn.map(String).filter((n) => readable(n, me)).slice(0, 50) }];
    if (typeof sp.a !== "string" || !readable(sp.a, me)) return [];
    if (sp.i !== undefined && sp.i !== null) return [{ a: sp.a, i: String(sp.i) }];
    return [{ a: sp.a, w: sp.w && typeof sp.w === "object" && !Array.isArray(sp.w) ? sp.w : null }];
  });
  handler.stop = () => {
    timers.forEach(clearInterval);
    // Open sockets reconnect (to the new build in `art dev`) and reload their live data.
    for (const c of sockets) c.conn.close(1012, "restarting");
    listening?.then((stop) => stop?.());
  };
  // Closes the database (tests; a server that shuts down).
  handler.close = async () => { handler.stop(); await s.close(); };
  return handler;
}

// A request to the app's own api without going through the network (server rendering), answered
// as fetch would.
async function localFetch(api, url, init = {}, extra = {}) {
  const u = new URL(url, "http://localhost");
  const headers = {};
  for (const [k, v] of new Headers(init.headers ?? {})) headers[k] = v;
  for (const [k, v] of Object.entries(extra)) headers[k.toLowerCase()] = v;
  const body = init.body === undefined || init.body === null ? [] : [Buffer.from(typeof init.body === "string" ? init.body : new Uint8Array(await new Response(init.body).arrayBuffer()))];
  const req = Object.assign(Readable.from(body), { method: String(init.method ?? "GET").toUpperCase(), url: u.pathname + u.search, headers, socket: { remoteAddress: headers["x-forwarded-for"] ?? "" } });
  return new Promise((done, failed) => {
    const chunks = [];
    const out = new Headers();
    const res = {
      statusCode: 200,
      headersSent: false,
      writeHead(status, h = {}) {
        this.statusCode = status;
        this.headersSent = true;
        for (const [k, v] of Object.entries(h)) for (const x of [].concat(v)) out.append(k, String(x));
        return this;
      },
      setHeader(k, v) { out.set(k, String(v)); },
      write(c) { chunks.push(Buffer.from(c)); return true; },
      end(c) {
        if (c !== undefined) this.write(c);
        const empty = this.statusCode === 204 || this.statusCode === 304 || !chunks.length;
        done(new Response(empty ? null : Buffer.concat(chunks), { status: this.statusCode, headers: out }));
        return this;
      },
      on() { return this; },
      destroy() {},
    };
    api(req, res).then((handled) => { if (!handled) done(new Response(null, { status: 404 })); }, failed);
  });
}

const PRIVATE = new Set(["server.js", "server-runtime.js", "index.mjs", ".vc-config.json", "package.json"]);

// Which file a path opens, whatever name it was asked by.
const fileId = (file) => {
  try { const s = statSync(file, { bigint: true, throwIfNoEntry: false }); return s?.ino ? `${s.dev}:${s.ino}` : null; } catch { return null; }
};
// The files of the app's folder that are never served: the server's own and its data. The name isn't
// enough: Windows and macOS open server.js as SERVER.JS too, and Windows as `server.js::$DATA`.
function isPrivate(file, root, dataDir) {
  if (PRIVATE.has(basename(file)) || file.startsWith(dataDir + sep)) return true;
  if (process.platform === "win32" && relative(root, file).includes(":")) return true;
  const id = fileId(file);
  if (!id) return false;
  for (const name of PRIVATE) if (id === fileId(join(root, name))) return true;
  const data = fileId(dataDir);
  for (let f = file; data && f.length > root.length; f = dirname(f)) if (fileId(f) === data) return true;
  return false;
}

// Headers for pages and assets. ART_CSP=off disables the CSP, or replaces it with its value.
// The page's one inline script (the saved theme, before the first paint) is allowed by its hash.
// 'wasm-unsafe-eval' lets the page compile WebAssembly (a barcode or PDF library, say), still no eval.
const THEME_HASH = `'sha256-${createHash("sha256").update(THEME_JS).digest("base64")}'`;
const CSP = `default-src 'self'; script-src 'self' ${THEME_HASH} 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; font-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`;
export function securityHeaders(req) {
  const csp = process.env.ART_CSP === "off" ? null : process.env.ART_CSP ?? CSP;
  return {
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-frame-options": "DENY",
    ...(csp ? { "content-security-policy": csp } : {}),
    // Behind an HTTPS proxy, browsers keep using HTTPS.
    ...(req.headers["x-forwarded-proto"] === "https" ? { "strict-transport-security": "max-age=31536000; includeSubDomains" } : {}),
  };
}

// The whole app as one (req, res) handler: the apis, server-rendered pages and the built files in
// the folder of `rootUrl`. `serve` puts it behind a Node server; on Vercel it is the function.
// Data lives in ART_DATA_DIR (default ./data), or in Postgres with DATABASE_URL.
export function createHandler(schema, fns, rootUrl, jobs = {}) {
  const root = resolve(fileURLToPath(rootUrl));
  // A serverless function only writes to /tmp (the email outbox of development, nothing else).
  const dataDir = resolve(process.env.ART_DATA_DIR ?? (process.env.VERCEL ? "/tmp/art-data" : join(root, "data")));
  const ready = process.env.VERCEL && !process.env.DATABASE_URL
    ? Promise.reject(new Error("On Vercel the data goes to Postgres: set DATABASE_URL (a Neon database from the Vercel Marketplace sets it for you)"))
    : createApi(schema, dataDir, fns, jobs);
  ready.catch(() => {}); // reported by `serve`, or answered as 500 by each request
  // ART_LOG=json: one JSON line per request (time, method, path, status, ms) for log collectors.
  const log = process.env.ART_LOG === "json";
  // Server rendering: the built app (app.js) and the HTML shell it goes into.
  const shellFile = existsSync(join(root, "_app.html")) ? join(root, "_app.html") : join(root, "index.html");
  const ssr = process.env.ART_SSR !== "off" && existsSync(join(root, "app.js")) && existsSync(shellFile);
  const shell = ssr ? readFileSync(shellFile, "utf8") : "";
  const base = /src="([^"]*)app\.js"/.exec(shell)?.[1] ?? "/";
  let warned = false;
  const renderPage = async (req, api) => {
    // The page's api calls go to this same app, as the visitor (cookies, address).
    const headers = { cookie: req.headers.cookie ?? "", "x-forwarded-for": (req.headers["x-forwarded-for"]?.split(",")[0].trim() ?? req.socket?.remoteAddress ?? ""), ...(req.headers["x-forwarded-proto"] ? { "x-forwarded-proto": req.headers["x-forwarded-proto"] } : {}), ...(req.headers.host ? { host: req.headers.host } : {}) };
    const apiFetch = (url, init = {}) => localFetch(api, url, init, headers);
    try {
      const out = await renderRequest(pathToFileURL(join(root, "app.js")).href, req.url ?? "/", base, apiFetch);
      if (out.redirect) return { redirect: out.redirect };
      const seed = JSON.stringify(out.seed).replace(/</g, "\\u003c");
      const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      const html = shell
        .replace(/<html lang="([^"]*)"[^>]*>/, (_m, l) => `<html lang="${esc(out.lang || l).replace(/"/g, "")}"${out.theme ? ` data-theme="${esc(out.theme).replace(/"/g, "")}"` : ""}>`)
        .replace(/<title>[^<]*<\/title>/, out.title ? `<title>${esc(out.title)}</title>` : "$&")
        .replace("</head>", `${out.head}</head>`)
        .replace('<div id="app"></div>', `<div id="app">${out.html}</div><script type="application/json" id="art-data">${seed}</script>`);
      return { html };
    } catch (e) {
      if (!warned) { warned = true; console.error(`server rendering failed, serving the app shell instead: ${e.message}`); }
      return null;
    }
  };
  const respond = async (req, res) => {
    if (log) {
      const t0 = performance.now();
      res.on("finish", () => process.stdout.write(JSON.stringify({ t: new Date().toISOString(), method: req.method, path: req.url, status: res.statusCode, ms: Math.round(performance.now() - t0) }) + "\n"));
    }
    let api;
    try {
      api = await ready;
    } catch (e) {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" }).end(`the app couldn't start: ${e.message}`);
      return;
    }
    if (await api(req, res)) return;
    let path;
    try {
      path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
    } catch {
      res.writeHead(400, securityHeaders(req)).end(); // a malformed escape like /%E0%A4%A
      return;
    }
    let file = resolve(root, "." + path);
    const blocked = (!file.startsWith(root + sep) && file !== root) || isPrivate(file, root, dataDir);
    // Pages are rendered here with their data (ART_SSR=off: the browser does it).
    const isFile = !blocked && existsSync(file) && !statSync(file).isDirectory();
    if (ssr && !isFile && !extname(path) && (req.method === "GET" || req.method === "HEAD")) {
      const page = await renderPage(req, api);
      if (page) {
        if (page.redirect) res.writeHead(302, { location: page.redirect, ...securityHeaders(req) }).end();
        else res.writeHead(200, { "content-type": TYPES[".html"], "cache-control": "private, no-store", ...securityHeaders(req) }).end(page.html);
        return;
      }
    }
    // A prerendered route (`art build --prerender`) has its own index.html; other unknown paths
    // fall back to the app's index.html (client-side routing).
    if (!blocked && existsSync(file) && statSync(file).isDirectory() && existsSync(join(file, "index.html"))) file = join(file, "index.html");
    if (blocked || !existsSync(file) || statSync(file).isDirectory()) file = existsSync(join(root, "_app.html")) ? join(root, "_app.html") : join(root, "index.html");
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", ...securityHeaders(req) }).end(readFileSync(file));
  };
  // An error in one request answers 500 instead of ending the process for everyone.
  const handler = (req, res) => respond(req, res).catch((e) => {
    console.error(e);
    if (res.headersSent) res.destroy();
    else res.writeHead(500).end();
  });
  handler.ready = ready;
  // A WebSocket (live data): the http.Server's "upgrade" event goes here.
  handler.upgrade = (req, socket, head) => {
    ready.then((api) => { if (!api.upgrade(req, socket, head)) rejectUpgrade(socket, 404, "Not Found"); }, () => rejectUpgrade(socket, 500, "Internal Server Error"));
  };
  return handler;
}

// Production server: the app's handler behind Node's http server.
export function serve(schema, fns, rootUrl, port = Number(process.env.PORT ?? 3000), jobs = {}) {
  const handler = createHandler(schema, fns, rootUrl, jobs);
  const server = createServer(handler);
  server.on("upgrade", handler.upgrade);
  // Models the stored rows can't follow (see `migrate`), or a database that can't be reached:
  // said once, and the server stops.
  handler.ready.catch((e) => {
    console.error(e?.message ?? e);
    process.exitCode = 1;
    server.close();
  });
  server.listen(port, () => console.log(`ArtScript server → http://localhost:${port}`));
  return server;
}
