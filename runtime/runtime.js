// ArtScript runtime: signal-based reactivity + minimal DOM helpers. No dependencies.

let listener = null; // computation currently tracking dependencies
let owner = null; // disposers of the current scope
let depth = 0;
let flushing = false;
const queue = new Set();
// Bumps on every flush pass. A signal notified again in the same pass, with no new subscriber
// since, has nothing left to mark (`rows.forEach(r => r.done = true)` notifies once per row).
let epoch = 1;

// `deps` is the one source a computation read, or an array of them (most read one or two; a Set
// per effect costs ~10x the memory over thousands of rows). `subs` is a Set: one signal can have
// thousands of subscribers to drop from.
function track(src) {
  if (!listener || src.subs.has(listener)) return;
  src.subs.add(listener);
  src.hot = 0;
  const d = listener.deps;
  if (d === null) listener.deps = src;
  else if (Array.isArray(d)) d.push(src);
  else listener.deps = [d, src];
}
function unsub(c) {
  const d = c.deps;
  if (d === null) return;
  if (Array.isArray(d)) { for (const s of d) s.subs.delete(c); }
  else d.subs.delete(c);
  c.deps = null;
}
function run(c, fn) {
  unsub(c);
  const prev = listener;
  listener = c;
  try { return fn(); } finally { listener = prev; }
}

class Signal {
  constructor(v) { this._v = v; this.subs = new Set(); this.hot = 0; }
  dispose() { states.delete(this); }
  get v() { track(this); return this._v; }
  set v(n) { if (!Object.is(n, this._v)) { this._v = n; this.notify(); } }
  notify() {
    if (this.hot === epoch) return;
    this.hot = epoch;
    batch(() => { for (const s of [...this.subs]) s.mark(); });
  }
}

// Lazy: marked dirty when a dependency changes, recomputed on read. Assigning it overrides the
// value until a dependency changes (like Svelte 5's writable $derived).
class Computed {
  constructor(fn) { this.fn = fn; this.subs = new Set(); this.deps = null; this.dirty = true; }
  dispose() { unsub(this); }
  get v() {
    if (this.dirty) { this._v = run(this, this.fn); this.dirty = false; }
    track(this);
    return this._v;
  }
  set v(n) {
    if (this.dirty) { this._v = run(this, this.fn); this.dirty = false; } // track its dependencies first
    if (!Object.is(n, this._v)) { this._v = n; this.notify(); }
  }
  notify() { batch(() => { for (const s of [...this.subs]) s.mark(); }); }
  mark() {
    if (this.dirty) return;
    this.dirty = true;
    for (const s of [...this.subs]) s.mark();
  }
}

// Effects are numbered as they're created. An effect inside a branch (an `if`, a `for` row) is
// created while the effect that renders the branch runs, so it always has the higher number.
let effects = 0;
// The effect whose function is running: an effect made meanwhile (a binding in an `if` branch, a
// `for` row, an `effect` block of a component inside them) is its child, and waits for it (flush).
let running = null;
class Effect {
  constructor(fn) { this.fn = fn; this.deps = null; this.alive = true; this.id = ++effects; this.parent = running; }
  mark() { queue.add(this); }
  run() {
    if (!this.alive) return;
    const p = running;
    running = this;
    try { run(this, this.fn); } finally { running = p; }
  }
  dispose() { this.alive = false; unsub(this); }
}
// Whether an effect around this one (its `if`, its `for`) is due again in this flush.
function waiting(e) {
  for (let p = e.parent; p; p = p.parent) if (queue.has(p)) return true;
  return false;
}
// A text binding is an effect with its last value as a field: no closure around the expression.
class TextEffect extends Effect {
  constructor(n, fn) { super(fn); this.n = n; this.last = undefined; }
  run() {
    if (!this.alive) return;
    const v = str(run(this, this.fn));
    if (v !== this.last) this.n.textContent = this.last = v;
  }
}

const byCreation = (a, b) => a.id - b.id;

export function batch(fn) {
  depth++;
  try { return fn(); } finally { if (--depth === 0) { if (touchPending) flushTouched(); flush(); } }
}
function flush() {
  if (flushing) return;
  flushing = true;
  try {
    for (let guard = 0; queue.size; guard++) {
      if (guard > 1000) throw new Error("ArtScript: infinite reactive loop: an effect changes a state it reads (move the change to a fn, mount or a handler)");
      const list = [...queue];
      queue.clear();
      epoch++;
      // Outer effects first. The queue is in the order the effects were notified, which follows
      // when each last subscribed (and a computed between them, its subscribers first): an `if`
      // turning false could come after the bindings in its branch, and they would run again with
      // the value the `if` kept from them (`if p { text p.name }` with p now null). In creation
      // order, the `if` removes its branch first, and what was inside it doesn't run.
      if (list.length > 1) list.sort(byCreation);
      // An effect that ran earlier in this pass can change what an `if` reads after the `if` ran
      // (an `effect` block made before a branch that opened again later). The branch's effects
      // then wait for the next pass, where the `if` runs first and may remove them.
      for (const e of list) {
        if (e.parent !== null && e.alive && waiting(e)) queue.add(e);
        else e.run();
      }
    }
  } finally { flushing = false; }
}

// An owner is what a scope disposes: a holder whose entries (functions, or objects with
// `dispose()`) are linked through `$next`, so a scope costs one small object, not an array.
// Disposal runs last-registered first.
function link(o, f) {
  if (f.$next !== undefined) { const g = f; f = () => (typeof g === "function" ? g() : g.dispose()); } // already in a list
  f.$next = o.head;
  o.head = f;
}
export function onDispose(f) { if (owner) link(owner, f); }
function disposeAll(o) {
  let f = o.head;
  o.head = null;
  while (f) { const n = f.$next; f.$next = undefined; typeof f === "function" ? f() : f.dispose(); f = n; }
}
// Every live `state` and `data`, so a mutation through an untracked alias (a fn or arrow parameter:
// `fn add(p) { p.stock-- }`) can still update the screen: `$all` notifies them all.
const states = new Set();
export function signal(v) {
  const s = new Signal(v);
  states.add(s);
  onDispose(s);
  return s;
}
export const $all = { notify() { if (!listener) batch(() => { for (const s of [...states]) s.notify(); }); } };
// A mutation through an untracked alias (a fn parameter, a computed's item): the states whose
// value holds that object are notified, once per flush. An object no state holds (a local of a
// physics loop) notifies nothing, however many times it changes.
const touched = new Set();
let touchQueued = false, touchPending = false;
export function $mut(obj, value) {
  if (obj !== null && typeof obj === "object" && !(listener instanceof Computed)) {
    touched.add(obj);
    if (depth > 0) touchPending = true;
    else if (!touchQueued) { touchQueued = true; queueMicrotask(flushTouched); }
  }
  return value;
}
function flushTouched() {
  touchQueued = touchPending = false;
  if (!touched.size) return;
  const objs = new Set(touched);
  touched.clear();
  batch(() => { for (const s of [...states]) if (holds(s._v, objs)) s.notify(); });
}
// Whether `v` is or contains one of `objs` (three levels deep; past 20,000 values it assumes so).
function holds(v, objs) {
  let budget = 20000;
  const walk = (x, d) => {
    if (x === null || typeof x !== "object") return false;
    if (objs.has(x)) return true;
    if (d === 0) return false;
    if (--budget < 0) return true;
    if (Array.isArray(x)) { for (const y of x) if (walk(y, d - 1)) return true; }
    else if (x instanceof Map || x instanceof Set) { for (const y of x.values()) if (walk(y, d - 1)) return true; }
    else for (const k in x) if (walk(x[k], d - 1)) return true;
    return false;
  };
  return walk(v, 3);
}
export function computed(fn) {
  const c = new Computed(fn);
  onDispose(c);
  return c;
}
export function effect(fn) {
  const e = new Effect(fn);
  e.run();
  onDispose(e);
}
// Creates an isolated scope; returns the function that disposes it.
export function root(fn) {
  const o = { head: null }, po = owner, pl = listener;
  owner = o;
  listener = null;
  try { fn(); } finally { owner = po; listener = pl; }
  return () => disposeAll(o);
}
// Notifies an in-place mutation (e.g. `todos.push(x)`) and returns its result.
// Not while a computed is being calculated (`filtered.sort()` inside another computed).
export function $m(sig, value) { if (sig && !(listener instanceof Computed)) sig.notify(); return value; }
// Prop that references a parent state: mutating its fields notifies the owner.
// `set`: the prop is bound two-way (`items = ...` in the child assigns the parent's state).
export function $ref(get, sig, set) { get.sig = sig; get.set = set; return get; }

// ---------- DOM ----------
const str = (v) => (v == null ? "" : String(v));
const remove = (n) => n.parentNode && n.parentNode.removeChild(n);

// A row's static structure, built once from the compiler's description (`[tag, attrs, ...children]`,
// a string is a text node) and cloned per row: clones share their attributes in the browser and
// cost one call instead of one per node.
export function $tpl(desc) {
  const build = (d) => {
    if (typeof d === "string") return document.createTextNode(d);
    const n = document.createElement(d[0]);
    if (d[1]) for (const k in d[1]) n.setAttribute(k, d[1][k]);
    for (let i = 2; i < d.length; i++) n.appendChild(build(d[i]));
    return n;
  };
  if (desc.length === 1) return build(desc[0]);
  const f = document.createDocumentFragment();
  for (const d of desc) f.appendChild(build(d));
  return f;
}
export const $clone = (t) => t.cloneNode(true);

// `reveal`: the element gets `a-in` when it scrolls into view, once; siblings revealing together
// come in one after another (`--a-i`). Without an IntersectionObserver (a test, the server) it's in.
let revealer = null;
export function $reveal(n) {
  if (typeof IntersectionObserver === "undefined" || globalThis.__artSSR || globalThis.__artStatic) { n.classList.add("a-in"); return; }
  revealer ??= new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const el = e.target;
      const waiting = [...(el.parentElement?.children ?? [])].filter((c) => c.classList.contains("a-reveal") && !c.classList.contains("a-in"));
      el.style.setProperty("--a-i", String(Math.max(0, waiting.indexOf(el))));
      el.classList.add("a-in");
      revealer.unobserve(el);
    }
  }, { rootMargin: "0px 0px -8% 0px" });
  revealer.observe(n);
}

export function $el(parent, tag, cls) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  parent.appendChild(n);
  return n;
}
// A drawing's element (`svg`, `rect`, `text` inside an svg...): in the SVG namespace.
const SVG_NS = "http://www.w3.org/2000/svg";
export function $svg(parent, tag) {
  const n = document.createElementNS(SVG_NS, tag);
  parent.appendChild(n);
  return n;
}
// An SVG attribute kept up to date: always an attribute (SVG's DOM properties are read-only
// objects), removed when null or false. A link can't run code, as in `$attr`.
export function $sattr(n, name, fn) {
  let last = {};
  effect(() => {
    let v = fn();
    // `use href="#id"`, `image href="/logo.png"`: a root-relative URL gets the app's base path.
    if (name === "href") v = unsafeUrl(v) ? "#" : withBase(v);
    if (v === last) return;
    last = v;
    // ARIA states are written out ("true"/"false"), as on HTML elements.
    if (name.startsWith("aria-")) v == null ? n.removeAttribute(name) : n.setAttribute(name, String(v));
    else if (v == null || v === false) n.removeAttribute(name);
    else n.setAttribute(name, v === true ? "" : String(v));
  });
}
// A part of a drawing with a `->` action: reachable with Tab, a button for screen readers, and
// Enter or Space click it (what a <button> does by itself).
export function $press(n) {
  if (n.getAttribute("tabindex") == null) n.setAttribute("tabindex", "0");
  if (n.getAttribute("role") == null) n.setAttribute("role", "button");
  n.addEventListener("keydown", (e) => {
    if (e.target !== n || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    n.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}
// Each binding writes the DOM only when its value changed (re-running is cheap; writing isn't).
export function $text(n, fn) {
  const e = new TextEffect(n, fn);
  e.run();
  onDispose(e);
}
// URLs from data can't run code: `javascript:` (and `vbscript:`, `data:text/html`) become "#".
const URL_ATTRS = new Set(["href", "src", "action", "formAction", "poster"]);
const unsafeUrl = (v) => typeof v === "string" && /^\s*(javascript|vbscript|data:text\/html)/i.test(v.replace(/[\u0000-\u001f]/g, ""));
export function $attr(n, name, fn) {
  let last = {}, base;
  effect(() => {
    let v = fn();
    if (URL_ATTRS.has(name)) v = unsafeUrl(v) ? "#" : withBase(v);
    if (v === last) return;
    last = v;
    // `style=` adds to the element's own styles (gap, pad...) instead of replacing them; ARIA states
    // are written out ("true"/"false").
    if (name === "style") n.style.cssText = (base ??= n.style.cssText) + ";" + (v ?? "");
    // `class=(expr)` replaces what it set before, not the classes other props added.
    else if (name === "className") {
      if (base === undefined && !n.className) base = null; // nothing else sets classes: assign
      if (base === null) { if (n.className !== str(v)) n.className = str(v); }
      else {
        if (base) n.classList.remove(...base);
        base = str(v).split(/\s+/).filter(Boolean);
        n.classList.add(...base);
      }
    }
    else if (name.startsWith("aria-")) v == null ? n.removeAttribute(name) : n.setAttribute(name, String(v));
    else if (name in n && name !== "role" && name !== "translate") n[name] = v ?? "";
    else if (v == null || v === false) n.removeAttribute(name);
    else n.setAttribute(name, v === true ? "" : v);
  });
}
// The path of the page shown, set by the router as it shows one.
const here = new Signal("");
const bare = (p) => p.replace(/(.)\/+$/, "$1"); // static hosts add a trailing slash
function isHere(href) {
  const at = here.v || globalThis.location?.pathname;
  if (!at || href == null || href === "") return false;
  let to;
  try { to = new URL(href, location.href); } catch { return false; }
  // (a link to a section, `/#plans`, isn't the page; another site's page isn't either)
  return !to.hash && to.origin === location.origin && bare(to.pathname) === bare(at);
}
// `link to=`: the href, and `aria-current="page"` while the page it goes to is the one shown: from
// when it's created (a sub-menu that appears with its section), and as the page or `to` changes.
export function $link(n, to) {
  let href = {}, cur = false;
  effect(() => {
    let v = typeof to === "function" ? to() : to;
    v = unsafeUrl(v) ? "#" : withBase(v);
    if (v !== href) n.href = (href = v) ?? "";
    const c = isHere(v);
    if (c !== cur) (cur = c) ? n.setAttribute("aria-current", "page") : n.removeAttribute("aria-current");
  });
}
// A component's `style { }` (already scoped by the compiler), added once per page.
const scoped = new Set();
// Server rendering reuses this module for many documents: the CSS bookkeeping is per document.
let cssDoc = null;
const sameDoc = () => {
  if (cssDoc === document) return;
  cssDoc = document;
  scoped.clear();
  rules.clear();
  sheet = null;
};
export function $scopedCss(name, css) {
  sameDoc();
  if (scoped.has(name)) return;
  scoped.add(name);
  const s = document.createElement("style");
  s.textContent = css;
  document.head.appendChild(s);
}

// Adds a class whose rule is generated on demand (responsive props), once per page.
let sheet = null;
const rules = new Set();
export function $css(n, cls, rule) {
  n.classList.add(cls);
  sameDoc();
  if (rules.has(cls)) return;
  rules.add(cls);
  sheet ??= document.head.appendChild(document.createElement("style"));
  sheet.textContent += `@layer art{${rule}}`;
}
export function $class(n, cls, fn) {
  let last;
  effect(() => { const v = !!fn(); if (v !== last) n.classList.toggle(cls, last = v); });
}
export function $style(n, prop, fn) {
  let last;
  effect(() => { const v = str(fn()); if (v !== last) n.style[prop] = last = v; });
}
// Click handlers are delegated: one listener on the document, the handler on its element (a list
// of thousands of rows registers no listeners). Installed by `start`; without it (tests on a bare
// element) handlers are listeners of their own.
let delegated = false;
function delegate() {
  if (delegated) return;
  delegated = true;
  document.addEventListener("click", (e) => {
    for (let t = e.target; t && t !== document; t = t.parentNode) {
      const h = t.$click;
      if (!h) continue;
      Object.defineProperty(e, "currentTarget", { value: t, configurable: true });
      batch(() => h(e))?.catch?.(failed);
      if (e.cancelBubble) return;
    }
  });
}
// An action that fails without a `try` (a rejected write) tells the user instead of failing silently.
const failed = (err) => { notify(err?.message ?? String(err), "danger"); console.error(err); };
export function $on(n, kind, fn) {
  const type = kind === "enter" ? "keydown" : kind;
  // A button with its own `->` inside a form only runs that action; one without it submits.
  if (kind === "click" && n.tagName === "BUTTON" && n.type !== "button") n.type = "button";
  if (kind === "click" && delegated) { n.$click = fn; return; }
  n.addEventListener(type, (e) => {
    if (kind === "enter" && e.key !== "Enter") return;
    if (kind === "submit") e.preventDefault();
    batch(() => fn(e))?.catch?.(failed);
  });
}
function untrack(fn) {
  const prev = listener;
  listener = null;
  try { return fn(); } finally { listener = prev; }
}

// Two-way binding. `mode`: "value" | "number" | "checked" | "file" | "open" (modal).
export function $bind(n, get, set, mode) {
  if (mode === "file") {
    effect(() => { const v = get(); if (v == null || v.length === 0) n.value = ""; });
    n.addEventListener("change", () => batch(() => set(n.multiple ? [...n.files] : n.files[0] ?? null)));
    return;
  }
  if (mode === "open") {
    effect(() => {
      const open = !!get();
      const apply = () => {
        if (open === n.open) return;
        if (open && n.showModal) {
          n.showModal();
          modals.push(n);
          liftToasts();
        } else if (open) n.setAttribute("open", "");
        else n.close ? n.close() : n.removeAttribute("open");
      };
      n.isConnected ? apply() : queueMicrotask(apply); // showModal needs the dialog in the page
    });
    const gone = () => {
      const i = modals.indexOf(n);
      if (i < 0) return;
      modals.splice(i, 1);
      liftToasts();
    };
    n.addEventListener("close", () => { gone(); batch(() => set(false)); });
    // A window taken out of the page while open (its `if` turned false) isn't told to close: its toasts stay.
    onDispose(gone);
    n.addEventListener("click", (e) => { // click on the backdrop closes
      const r = n.getBoundingClientRect();
      if (e.target === n && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) n.close?.();
    });
    return;
  }
  const prop = mode === "checked" ? "checked" : "value";
  effect(() => {
    const v = get();
    const next = mode === "checked" ? !!v : str(v);
    if (n[prop] !== next) n[prop] = next;
  });
  n.addEventListener(mode === "checked" ? "change" : "input", () => {
    batch(() => set(mode === "checked" ? n.checked : mode === "number" ? Number(n.value) : n.value));
  });
}

// One value out of `options` (strings, or objects with value/id and label/name): select, radio, tabs.
// The state keeps the option's original value (a Number stays a Number).
const optionOf = (it) => it !== null && typeof it === "object"
  ? { value: it.value ?? it.id, label: str(it.label ?? it.name ?? it.value ?? it.id) }
  : { value: it, label: str(it) };
let groups = 0;
export function $choice(n, kind, options, get, set) {
  let items = [];
  const name = `a-choice-${++groups}`;
  const pick = (it) => batch(() => set(it ? it.value : null));
  const sync = (v) => {
    const i = items.findIndex((it) => it.value === v || (v != null && str(it.value) === str(v)));
    if (kind === "select") n.selectedIndex = i < 0 ? (n.$placeholder != null ? 0 : -1) : i + (n.$placeholder != null ? 1 : 0);
    else [...n.children].forEach((c, j) => {
      if (kind === "tabs") { c.setAttribute("aria-selected", String(i === j)); c.classList.toggle("a-active", i === j); }
      else c.firstChild.checked = i === j;
    });
  };
  if (kind === "select") n.addEventListener("change", () => pick(items[n.selectedIndex - (n.$placeholder != null ? 1 : 0)]));
  else n.setAttribute("role", kind === "tabs" ? "tablist" : "radiogroup");
  effect(() => {
    items = (options() ?? []).map(optionOf);
    n.textContent = "";
    if (kind === "select" && n.$placeholder != null) {
      const o = $el(n, "option");
      o.value = "";
      o.disabled = true;
      o.textContent = n.$placeholder;
    }
    for (const it of items) {
      if (kind === "select") $el(n, "option").textContent = it.label;
      else if (kind === "tabs") {
        const b = $el(n, "button");
        b.type = "button";
        b.setAttribute("role", "tab");
        b.textContent = it.label;
        b.addEventListener("click", () => { pick(it); n.dispatchEvent(new Event("change")); });
      } else {
        const l = $el(n, "label", "a-check");
        const i = $el(l, "input");
        i.type = "radio";
        i.name = name;
        i.addEventListener("change", () => pick(it));
        $el(l, "span").textContent = it.label;
      }
    }
    sync(untrack(get));
  });
  effect(() => sync(get()));
}

// Renders fragments before an anchor; disposes them on change.
function region(parent) {
  const anchor = document.createComment("");
  parent.appendChild(anchor);
  const r = {
    nodes: [], disposers: { head: null },
    clear() {
      disposeAll(r.disposers);
      for (const n of r.nodes.splice(0)) remove(n);
    },
    mount(fill) {
      const frag = document.createDocumentFragment();
      fill(frag);
      r.nodes = [...frag.childNodes];
      anchor.parentNode.insertBefore(frag, anchor);
    },
  };
  onDispose(r.clear);
  return r;
}

export function $if(parent, cond, a, b) {
  const r = region(parent);
  let last;
  effect(() => {
    const c = !!cond();
    if (c === last) return;
    last = c;
    r.clear();
    const f = c ? a : b;
    if (f) r.mount((frag) => link(r.disposers, root(() => f(frag))));
  });
}

// A plain object's fields as [key, value, ...] when they're all primitives; otherwise null.
function flat(it) {
  if (it === null || typeof it !== "object") return [it];
  const proto = Object.getPrototypeOf(it);
  if (proto !== Object.prototype && proto !== null) return null;
  const keys = Object.keys(it);
  const out = new Array(keys.length * 2);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i], v = it[k];
    if ((typeof v === "object" && v !== null) || typeof v === "function") return null;
    out[i * 2] = k;
    out[i * 2 + 1] = v;
  }
  return out;
}
// Whether `it` still matches the snapshot `flat` took of it (without building a new one).
function fresh(it, snap) {
  if (!snap) return false;
  if (it === null || typeof it !== "object") return true;
  let n = 0;
  for (const k in it) {
    if (snap[n] !== k || !Object.is(snap[n + 1], it[k])) return false;
    n += 2;
  }
  return n === snap.length;
}

// Indexes of a longest increasing subsequence of `a` (entries < 0 are skipped). O(n log n).
function lis(a) {
  const prev = new Array(a.length), tails = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] < 0) continue;
    let lo = 0, hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (a[tails[mid]] < a[i]) lo = mid + 1; else hi = mid; }
    prev[i] = lo ? tails[lo - 1] : -1;
    tails[lo] = i;
  }
  const out = new Set();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) out.add(i);
  return out;
}

// Keyed list: rows whose key (default: the item itself) survives an update keep their DOM and
// get the new item through their signal; only new rows render and only moved rows move.
export function $for(parent, list, render, key = (it) => it) {
  const anchor = document.createComment("");
  parent.appendChild(anchor);
  let rows = [];
  const withIndex = render.length > 2; // the body reads the index: it gets a signal
  const scratch = document.createDocumentFragment(); // rows render here, then take their nodes
  const range = (r) => {
    const out = [];
    for (let n = r.start; ; n = n.nextSibling) { out.push(n); if (n === r.end) return out; }
  };
  const drop = (r) => { r.dispose(); for (const n of range(r)) remove(n); };
  onDispose(() => { rows.forEach(drop); rows = []; });
  effect(() => {
    const items = list() ?? [];
    const kept = [];
    // A row that stays gets its new item and index. The item may have been changed in place: a
    // plain object of primitives is compared field by field with its last snapshot; anything
    // else is always re-rendered.
    const keep = (r, it, i) => {
      if (it !== r.item._v || !fresh(it, r.snap)) { kept.push(r.item); r.snap = flat(it); }
      r.item._v = it;
      if (withIndex && r.index._v !== i) { r.index._v = i; kept.push(r.index); }
      return r;
    };
    // Rows at the start that are where they were need no reconciling: all of them when the list
    // only changed in place, most of them on an append or a removal.
    let p = 0;
    while (p < rows.length && p < items.length && key(items[p], p) === rows[p].key) keep(rows[p], items[p], p++);
    const tail = rows.slice(p);
    const old = new Map();
    for (const r of tail) old.has(r.key) ? old.get(r.key).push(r) : old.set(r.key, [r]);
    const next = items.slice(p).map((it, j) => {
      const k = key(it, p + j);
      const r = old.get(k)?.shift();
      if (r) return keep(r, it, p + j);
      const n = { key: k, item: new Signal(it), index: withIndex ? new Signal(p + j) : null, snap: flat(it), start: null, end: null, frag: null, fresh: true, dispose: null };
      n.dispose = root(() => render(scratch, n.item, n.index));
      const first = scratch.firstChild;
      // A row that is a single element (`tr`, `card`...) is its own marker: no comments around it.
      if (first && first.nodeType === 1 && first === scratch.lastChild) { n.start = n.end = scratch.removeChild(first); }
      else {
        n.frag = document.createDocumentFragment();
        n.frag.appendChild(n.start = document.createComment(""));
        while (scratch.firstChild) n.frag.appendChild(scratch.firstChild);
        n.frag.appendChild(n.end = document.createComment(""));
      }
      return n;
    });
    const parent = anchor.parentNode;
    // Emptied, and the list is all its container holds: clear it in one go.
    if (!items.length && rows.length && parent.firstChild === rows[0].start && parent.lastChild === anchor) {
      for (const r of rows) r.dispose();
      parent.textContent = "";
      parent.appendChild(anchor);
      rows = [];
      return;
    }
    for (const rs of old.values()) rs.forEach(drop);
    // Rows in the longest run that kept its relative order stay; only the others move.
    const before = new Map(tail.map((r, i) => [r, i]));
    const stay = lis(next.map((r) => before.get(r) ?? -1));
    rows = rows.slice(0, p).concat(next);
    // New rows that are next to each other go into the page in one insertion.
    let ref = anchor, batchFirst = null;
    const place = () => { if (batchFirst) { parent.insertBefore(scratch, ref); ref = batchFirst; batchFirst = null; } };
    for (let j = next.length - 1; j >= 0; j--) {
      const r = next[j];
      if (r.fresh) {
        scratch.insertBefore(r.frag ?? r.start, scratch.firstChild);
        r.frag = null; r.fresh = false; batchFirst = r.start;
      } else {
        place();
        if (!stay.has(j)) for (const n of range(r)) parent.insertBefore(n, ref);
        ref = r.start;
      }
    }
    place();
    untrack(() => batch(() => kept.forEach((s) => s.notify())));
  });
}

// `mount { ... }`: runs once the view is in the page; `cleanup { }` inside runs on unmount.
export function $mount(fn) {
  const o = owner, around = running;
  let alive = true;
  onDispose(() => { alive = false; });
  queueMicrotask(() => {
    if (!alive) return;
    const prev = owner, prevRunning = running;
    owner = o;
    running = around; // an `effect` block in a branch waits for its `if`, like the branch's bindings
    // On the server, code meant for a real browser (a chart library...) just doesn't render.
    const server = () => globalThis.__artSSR || globalThis.__artStatic;
    try {
      const r = fn();
      if (server() && r && typeof r.catch === "function") r.catch(() => {});
    } catch (e) { if (!server()) throw e; } finally { owner = prev; running = prevRunning; }
  });
}

// `effect { ... }`: re-runs when what it reads changes; its `cleanup { }` runs before each re-run.
export function $effect(fn) {
  const cleanups = { head: null };
  const clean = () => disposeAll(cleanups);
  $mount(() => {
    effect(() => {
      untrack(clean); // what a cleanup reads isn't a dependency of the effect
      const prev = owner;
      owner = cleanups;
      try { fn(); } finally { owner = prev; }
    });
    onDispose(clean);
  });
}

// ---------- API client ----------
let apiBase = "";
// Another server: a live connection to the previous one closes (the next live data opens one).
export function setApiBase(url) { if (url !== apiBase) liveStop?.(); apiBase = url; }

// Every read (api list/get, auth.me, server fns inside `data`) tracks this version; every write
// (create/update/remove, signup/login/logout, server fns called from actions) bumps it, so all
// `data` re-fetch. Simple and always correct, also when login changes what each user can see.
const dataVersion = new Signal(0);
const bump = (v) => { dataVersion.v = dataVersion._v + 1; return v; };

// A browser File (from `file x`) anywhere in a create/update is uploaded first and replaced by its
// { url, name, type, size }.
async function uploads(v) {
  if (typeof Blob !== "undefined" && v instanceof Blob) {
    const res = await fetch(`${apiBase}/api/_files`, {
      method: "POST", credentials: "same-origin", body: v,
      headers: { "content-type": v.type || "application/octet-stream", "x-file-name": encodeURIComponent(v.name ?? "file") },
    });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data?.message ?? res.statusText), { status: res.status, details: data });
    return data;
  }
  if (Array.isArray(v)) return Promise.all(v.map(uploads));
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = await uploads(x);
    return out;
  }
  return v;
}

// `quiet` reads resolve to null instead of failing when the resource is missing or needs a login.
let seeded = null;
const readSeed = () => {
  try { return JSON.parse(document.getElementById("art-data")?.textContent || "{}"); } catch { return {}; }
};
async function request(method, path, body, quiet = method === "GET", meta = null) {
  if (body !== undefined && method !== "GET") body = await uploads(body);
  // Writes are always JSON (the server requires it, as CSRF protection), even without a body.
  const init = method === "GET" ? { method } : { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
  const url = `${apiBase}/api/${path}`;
  // A server-rendered page carries the GET responses it was rendered with: used once, no refetch.
  if (method === "GET") {
    seeded ??= readSeed();
    if (url in seeded) {
      const [status, data] = seeded[url];
      delete seeded[url];
      if (status < 300) return data;
      if (quiet && (status === 404 || status === 401)) return null;
    }
  }
  const res = await fetch(url, { credentials: "same-origin", ...init });
  if (meta) meta.reads = res.headers?.get?.("x-art-reads") ?? null;
  const data = res.status === 204 ? null : await res.json();
  if (res.ok) return data;
  if (quiet && (res.status === 404 || res.status === 401)) return null;
  throw Object.assign(new Error(data?.message ?? res.statusText), { status: res.status, details: data });
}

// Typed REST client for `api <name>: <Model>`.
export function $api(name) {
  const read = (path) => { dataVersion.v; return request("GET", path); };
  const at = (id) => `${name}/${encodeURIComponent(id)}`;
  const qs = (q) => (q && Object.keys(q).length ? `?q=${encodeURIComponent(JSON.stringify(q))}` : "");
  return {
    list: (q) => { liveRead({ a: name, w: q?.where ?? null }); return read(name + qs(q)); },
    count: (q) => { liveRead({ a: name, w: q?.where ?? null }); return read(`${name}/_count${qs(q)}`); },
    get: (id) => { liveRead({ a: name, i: id }); return read(at(id)); },
    create: (obj) => request("POST", name, obj).then(bump),
    update: (id, changes) => request("PATCH", at(id), changes).then(bump),
    remove: (id) => request("DELETE", at(id)).then(bump),
  };
}

// `auth`: email + password accounts with a cookie session. A new session also reopens the live
// stream, so a server that scopes events to the signed-in user sends the right ones.
const session = (v) => { liveRestart?.(); return bump(v); };
export function $auth() {
  return {
    signup: (obj) => request("POST", "_auth/signup", obj).then(session),
    login: (email, password) => request("POST", "_auth/login", { email, password }).then(session),
    logout: () => request("POST", "_auth/logout").then(session),
    logoutAll: () => request("POST", "_auth/logout-all").then(session),
    requestReset: (email) => request("POST", "_auth/reset-request", { email }),
    resetPassword: (token, password) => request("POST", "_auth/reset", { token, password }).then(bump),
    verifyEmail: (token) => request("POST", "_auth/verify", { token }).then(bump),
    // Leaves the page for the provider, which sends the user back signed in: to `to` (a path of
    // the app), or to the home page. If it doesn't sign them in, the path gets `?auth=cancelled`
    // (they said no), `?auth=expired` or `?auth=failed`.
    loginWith: (provider, to = "/") => { location.href = `${apiBase}/api/_auth/oauth/${provider}?to=${encodeURIComponent(base + to)}`; },
    me: () => { dataVersion.v; liveRead(null); return request("GET", "_auth/me"); },
  };
}

// `server.<fn>(...args)`: calls a `server fn`. Inside `data` it's a tracked read; from an action
// it may write, so it bumps the data version when it resolves (`quiet`: the names of the server fns
// that don't).
export function $server(quiet = []) {
  return new Proxy({}, {
    get: (_, fn) => (...args) => {
      const reading = listener !== null;
      if (reading) dataVersion.v;
      // In a live `data`, the apis it read (the server says them) are what it follows.
      const sink = reading ? collecting : null;
      const spec = sink ? { fn: null } : null;
      const meta = spec ? {} : null;
      if (spec) sink.push(spec);
      const p = request("POST", `_fn/${String(fn)}`, { args }, reading, meta);
      if (spec) p.then(() => { spec.fn = typeof meta.reads === "string" ? meta.reads.split(",").filter(Boolean) : undefined; liveSend(sink.key, sink); }, () => {});
      return reading || quiet.includes(fn) ? p : p.then(bump);
    },
  });
}

// ---------- live data ----------
// `data x = ... live` also reloads when someone else changes what it read. While its expression
// runs, its reads are collected: api list/count (with their `where`), get (the id) and server fns
// (the server answers with the apis the fn read). The page opens one WebSocket (/api/_live, with a
// one-time pass asked for with its cookie), tells the server what each live data read, and the
// server says which data a change concerns: only those reload. Where a WebSocket can't connect, the
// event stream (/api/_events) names the apis that changed instead. Both reconnect, and on each
// connection every live data reloads once (it may have missed changes while disconnected).
let collecting = null; // the reads of the live data whose expression is running
const liveData = new Map(); // key → { reads, reload }
let liveSeq = 0;
let liveConn = null; // the open WebSocket's send, or null
let liveMode = null; // "ws" | "sse" | null (not started)
let liveRestart = null; // reconnects now (the session changed)

function liveRead(spec) {
  if (!collecting) return;
  collecting.saw = true;
  if (spec) collecting.push(spec);
}

// What one live data read, as the server takes it. Nothing it could follow: anything at all.
function liveSpecs(reads) {
  const out = [];
  for (const r of reads) {
    if (r.fn === null || r.fn === undefined) { if ("fn" in r) out.push({ any: true }); else out.push(r); }
    else out.push({ fn: r.fn });
  }
  return out.length || reads.saw ? out : [{ any: true }];
}

function liveSend(key, reads) {
  const d = liveData.get(key);
  if (!d || (reads && d.reads !== reads) || !liveConn) return;
  liveConn(JSON.stringify({ t: "sub", k: key, s: liveSpecs(d.reads) }));
}

function liveReloadAll() {
  batch(() => { for (const d of liveData.values()) d.reload(); });
}

// The event stream's way: an api changed; the data that read it (or can't tell) reload.
function liveApiChanged(names) {
  batch(() => {
    for (const d of liveData.values()) {
      if (liveSpecs(d.reads).some((sp) => sp.any || names.includes(sp.a) || sp.fn?.some((n) => names.includes(n)))) d.reload();
    }
  });
}

const liveUrl = (path) => {
  const base = /^https?:/.test(apiBase) ? apiBase : `${typeof location !== "undefined" ? location.origin : ""}${apiBase}`;
  return base.replace(/^http/, "ws") + path;
};

let liveStop = null; // closes the connection when no live data is left (see $data)

function liveStart() {
  if (liveMode || typeof fetch === "undefined" || globalThis.__artSSR) return;
  liveMode = typeof WebSocket === "function" ? "ws" : "sse";
  let wait = 500, failures = 0, stopped = false;
  // `unref`: in Node (tests, server rendering) a retry doesn't keep the process alive.
  const later = (fn) => { setTimeout(() => { if (!stopped) fn(); }, wait)?.unref?.(); wait = Math.min(wait * 2, 10000); };
  const toStream = () => { liveMode = "sse"; viaStream(); };
  let close = () => {};
  liveStop = () => { stopped = true; liveMode = null; liveConn = null; liveRestart = null; liveStop = null; close(); };
  const viaSocket = async () => {
    let pass;
    try { pass = await request("POST", "_live", {}, true); } catch { return ++failures >= 3 ? toStream() : later(viaSocket); }
    if (stopped) return;
    if (pass === null || pass?.pass === null) return toStream(); // a server without WebSockets (404: before 0.3.6)
    let ws = null, opened = false, again = false;
    try { ws = new WebSocket(liveUrl(`/api/_live${pass?.pass ? `?t=${pass.pass}` : ""}`)); } catch { /* below */ }
    if (!ws) return toStream();
    close = () => { try { ws.close(); } catch { /* closed */ } };
    liveRestart = () => { again = true; close(); };
    ws.onopen = () => {
      opened = true;
      failures = 0;
      wait = 500;
      liveConn = (m) => { if (ws.readyState === 1) ws.send(m); };
      for (const k of liveData.keys()) liveSend(k);
      liveReloadAll();
    };
    ws.onmessage = (e) => {
      let m = null;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m?.t === "ch" && Array.isArray(m.k)) batch(() => { for (const k of m.k) liveData.get(k)?.reload(); });
    };
    ws.onclose = () => {
      liveConn = null;
      if (stopped) return;
      if (again) return viaSocket(); // the session changed: reconnect now, with the new one
      if (!opened && ++failures >= 2) return toStream(); // WebSockets don't get through here
      later(viaSocket);
    };
  };
  const viaStream = async () => {
    const ctl = new AbortController();
    let again = false;
    close = () => ctl.abort();
    liveRestart = () => { again = true; ctl.abort(); };
    try {
      const res = await fetch(`${apiBase}/api/_events`, { credentials: "same-origin", signal: ctl.signal });
      const reader = res.body.getReader();
      const text = new TextDecoder();
      let buf = "";
      wait = 500;
      liveReloadAll();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += text.decode(value, { stream: true });
        const events = buf.split("\n\n");
        buf = events.pop();
        const names = events.filter((e) => e.startsWith("data:")).map((e) => e.slice(5).trim());
        if (names.length) liveApiChanged(names);
      }
    } catch { /* retried below */ }
    if (stopped) return;
    if (again) return viaStream(); // the session changed: reconnect now
    later(viaStream);
  };
  if (liveMode === "ws") viaSocket();
  else viaStream();
}

// Starts the live connection (compiled code starts it through `$data(..., true)`).
export function $live() { liveStart(); }

// `data x = expr`: runs `expr` tracking its dependencies and stores the result when it resolves.
// Re-runs when a dependency changes; responses that arrive out of order are ignored.
// `x.loading` is true until the first response arrives (reloads keep showing the current data, so
// `if x.loading { spinner }` never flashes); `x.error` holds the last failure's message (null once
// a request succeeds); `x.reload()` requests it again. `live`: see above.
export function $data(fn, initial, live = false) {
  const s = signal(initial);
  s.loading = new Signal(true);
  s.error = new Signal(null);
  const again = new Signal(0);
  s.reload = () => { again.v = again._v + 1; };
  const key = live && !globalThis.__artSSR ? `d${++liveSeq}` : null;
  let seq = 0;
  effect(() => {
    again.v;
    const id = ++seq;
    const reads = key ? Object.assign([], { key, saw: false }) : null;
    const outer = collecting;
    collecting = reads;
    let p; // fn runs inside the effect, so what it reads (states, the data version) is tracked
    try { p = Promise.resolve(fn()); } catch (e) { p = Promise.reject(e); } finally { collecting = outer; }
    if (key) {
      // Told again only when it reads something else (a server fn's answer is sent when it comes).
      const shape = (r) => JSON.stringify([r.saw, ...r.map((x) => ("fn" in x ? "fn" : x))]);
      const known = liveData.get(key);
      if (known && shape(known.reads) === shape(reads)) known.reads = reads;
      else {
        liveData.set(key, { reads, reload: s.reload });
        liveSend(key);
      }
      liveStart();
    }
    p.then(
      (v) => { if (id === seq) batch(() => { s.v = v ?? initial; s.error.v = null; s.loading.v = false; }); },
      (e) => { if (id === seq) batch(() => { s.error.v = e?.message ?? String(e); s.loading.v = false; }); },
    );
  });
  if (key) {
    onDispose(() => {
      liveData.delete(key);
      liveConn?.(JSON.stringify({ t: "unsub", k: key }));
      // No live data left on the page (another page is shown): the connection closes in a while.
      if (!liveData.size) setTimeout(() => { if (!liveData.size) liveStop?.(); }, 15000)?.unref?.();
    });
  }
  return s;
}

// ---------- App ----------
// Theme: override the --a-* variables in your own CSS (`:root { --a-primary: #e11d48 }`).
export const CSS = `:root{--a-primary:#2563eb;--a-danger:#dc2626;--a-success:#15803d;--a-on-success:#fff;--a-bg:#fafafa;--a-fg:#1a1a1a;--a-surface:#fff;--a-border:#e5e5e5;--a-input:#d4d4d4;--a-muted:#737373;--a-radius:8px;--a-font:system-ui,sans-serif}@media(prefers-color-scheme:dark){:root:not([data-theme=light]){--a-bg:#111;--a-fg:#eee;--a-surface:#1a1a1a;--a-border:#333;--a-input:#444;--a-muted:#999;--a-success:#22c55e;--a-on-success:#052e16;color-scheme:dark}}:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{--a-bg:#111;--a-fg:#eee;--a-surface:#1a1a1a;--a-border:#333;--a-input:#444;--a-muted:#999;--a-success:#22c55e;--a-on-success:#052e16;color-scheme:dark}*{box-sizing:border-box}body{margin:0;font:16px/1.5 var(--a-font);color:var(--a-fg);background:var(--a-bg)}#app{padding:24px;max-width:960px;margin:0 auto}.a-row{display:flex;align-items:center}.a-column{display:flex;flex-direction:column}.a-grid{display:grid}.a-wrap{flex-wrap:wrap}.a-card{display:flex;flex-direction:column;padding:16px;border:1px solid var(--a-border);border-radius:calc(var(--a-radius) * 1.5);background:var(--a-surface)}button{font:inherit;padding:6px 14px;border-radius:var(--a-radius);border:1px solid var(--a-input);background:var(--a-surface);color:inherit;cursor:pointer}button.a-primary{background:var(--a-primary);border-color:var(--a-primary);color:#fff}button.a-danger{color:var(--a-danger);border-color:var(--a-danger)}button.a-small{padding:2px 8px;font-size:.875em}span.a-danger,h2.a-danger{color:var(--a-danger)}span.a-primary,h2.a-primary{color:var(--a-primary)}span.a-success,h2.a-success{color:var(--a-success)}input,textarea,select{font:inherit;color:inherit}input:not([type=checkbox]):not([type=radio]):not([type=file]),textarea,select{padding:6px 10px;border:1px solid var(--a-input);border-radius:var(--a-radius);background:inherit}.a-title{font-size:1.5em;font-weight:bold}.a-bold{font-weight:600}.a-muted{color:var(--a-muted)}.a-small{font-size:.875em}.a-large{font-size:1.25em}h1,h2,h3,h4,h5,h6,p{margin:0}a{color:var(--a-primary)}.a-field{display:flex;flex-direction:column;gap:4px}.a-check{display:flex;flex-direction:row;align-items:center;gap:8px}.a-radio{display:flex;flex-direction:column;gap:4px}.a-tabs{display:flex;gap:4px;border-bottom:1px solid var(--a-border)}.a-tabs button{border:0;border-radius:var(--a-radius) var(--a-radius) 0 0;background:none}.a-tabs .a-active{box-shadow:inset 0 -2px var(--a-primary);font-weight:600}.a-modal{border:0;border-radius:calc(var(--a-radius) * 1.5);padding:20px;min-width:min(420px,90vw);background:var(--a-surface);color:inherit}.a-modal::backdrop{background:#0006}.a-modal:not([open]){display:none}.a-badge{display:inline-block;padding:0 8px;border-radius:999px;font-size:.75em;background:var(--a-border)}.a-badge.a-primary{background:color-mix(in srgb,var(--a-primary) 15%,transparent);color:var(--a-primary)}.a-badge.a-success{background:color-mix(in srgb,var(--a-success) 15%,transparent);color:var(--a-success)}.a-badge.a-danger{background:color-mix(in srgb,var(--a-danger) 15%,transparent);color:var(--a-danger)}.a-spinner{display:inline-block;width:1em;height:1em;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:a-spin .7s linear infinite}@keyframes a-spin{to{transform:rotate(360deg)}}hr{border:0;border-top:1px solid var(--a-border);margin:8px 0;width:100%}.a-toasts{position:fixed;inset:auto auto 16px 50%;transform:translateX(-50%);display:flex;flex-direction:column;gap:8px;z-index:100;margin:0;padding:0;border:0;background:none;color:inherit;overflow:visible}.a-toasts[popover]:not(:popover-open){display:none}.a-toast{padding:10px 16px;border-radius:var(--a-radius);background:var(--a-fg);color:var(--a-bg);box-shadow:0 4px 12px #0003}.a-toast.a-success{background:var(--a-success);color:var(--a-on-success)}.a-toast.a-danger{background:var(--a-danger);color:#fff}.a-list{margin:0;padding-left:20px}.a-icon{display:inline-flex;vertical-align:middle;line-height:0}.a-scroll{overflow-x:auto}.a-motion.a-start .a-anim,.a-motion .a-anim.a-anim-done{animation:none}.a-motion.a-start .a-reveal{opacity:1;transform:none;transition:none}.a-motion .a-reveal{opacity:0;transform:translateY(16px);transition:opacity .7s cubic-bezier(.2,.7,.2,1),transform .7s cubic-bezier(.2,.7,.2,1);transition-delay:calc(var(--a-i,0)*80ms)}.a-motion .a-reveal.a-in{opacity:1;transform:none}.a-motion .a-anim{animation:var(--a-kf) var(--a-dur,.6s) cubic-bezier(.2,.7,.2,1) both;animation-delay:calc(var(--a-delay,0ms) + var(--a-i,0)*80ms)}.a-anim-fade{--a-kf:a-fade}.a-anim-rise{--a-kf:a-rise}.a-anim-zoom{--a-kf:a-zoom}.a-anim-slide-left{--a-kf:a-slide-l}.a-anim-slide-right{--a-kf:a-slide-r}.a-anim-pop{--a-kf:a-pop}.a-stagger>:nth-child(2){--a-i:1}.a-stagger>:nth-child(3){--a-i:2}.a-stagger>:nth-child(4){--a-i:3}.a-stagger>:nth-child(5){--a-i:4}.a-stagger>:nth-child(6){--a-i:5}.a-stagger>:nth-child(7){--a-i:6}.a-stagger>:nth-child(8){--a-i:7}.a-stagger>:nth-child(9){--a-i:8}.a-stagger>:nth-child(10){--a-i:9}.a-stagger>:nth-child(11){--a-i:10}.a-stagger>:nth-child(12){--a-i:11}.a-hover-lift,.a-hover-grow,.a-hover-glow{transition:transform .2s,box-shadow .2s}.a-hover-lift:hover{transform:translateY(-3px);box-shadow:0 10px 24px #0002}.a-hover-grow:hover{transform:scale(1.03)}.a-hover-glow:hover{box-shadow:0 0 0 4px color-mix(in srgb,var(--a-primary) 25%,transparent)}@keyframes a-fade{from{opacity:0}}@keyframes a-rise{from{opacity:0;transform:translateY(16px)}}@keyframes a-zoom{from{opacity:0;transform:scale(.92)}}@keyframes a-slide-l{from{opacity:0;transform:translateX(-24px)}}@keyframes a-slide-r{from{opacity:0;transform:translateX(24px)}}@keyframes a-pop{from{opacity:0;transform:scale(.6)}60%{transform:scale(1.05)}}@media(prefers-reduced-motion:reduce){.a-motion .a-reveal,.a-motion .a-anim{animation:none;transition:none;opacity:1;transform:none}}.a-table{border-collapse:collapse;width:100%}.a-table th,.a-table td{text-align:left;padding:8px;border-bottom:1px solid var(--a-border)}video,img{max-width:100%}img[width],video[width]{height:auto}`;

// `meta title=... description=... image=...`: the page's title, description and Open Graph tags.
function metaTag(attr, key) {
  let m = document.querySelector(`meta[${attr}="${key}"]`);
  if (!m) {
    m = document.createElement("meta");
    m.setAttribute(attr, key);
    document.head.appendChild(m);
  }
  return m;
}
export function $meta(props) {
  if (props.title) effect(() => { const t = str(props.title()); document.title = t; metaTag("property", "og:title").setAttribute("content", t); });
  if (props.description) effect(() => { const d = str(props.description()); metaTag("name", "description").setAttribute("content", d); metaTag("property", "og:description").setAttribute("content", d); });
  if (props.image) effect(() => metaTag("property", "og:image").setAttribute("content", withBase(str(props.image()))));
  const og = (key, fn) => fn && effect(() => metaTag("property", key).setAttribute("content", str(fn())));
  og("og:image:alt", props.imageAlt);
  og("og:site_name", props.siteName);
  og("og:locale", props.locale);
  if (props.themeColor) effect(() => metaTag("name", "theme-color").setAttribute("content", str(props.themeColor())));
  // `theme="light"` (or "dark"): this page's colors whatever the system's, until it's left.
  if (props.theme) {
    const html = document.documentElement, was = html.getAttribute("data-theme");
    effect(() => { const t = str(props.theme()); t === "auto" ? html.removeAttribute("data-theme") : html.setAttribute("data-theme", t); });
    onDispose(() => (was == null ? html.removeAttribute("data-theme") : html.setAttribute("data-theme", was)));
  }
  // `lang="es"`: the page's language; leaving the page gives back the one it had.
  if (props.lang) {
    const html = document.documentElement, was = html.getAttribute("lang");
    effect(() => html.setAttribute("lang", str(props.lang())));
    onDispose(() => (was == null ? html.removeAttribute("lang") : html.setAttribute("lang", was)));
  }
  // `jsonld=(obj)`: structured data, as a script the page owns. The prerendered one is taken over.
  if (props.jsonld) {
    let s = null;
    effect(() => {
      const json = JSON.stringify(props.jsonld()).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
      if (!s) {
        s = [...(document.head.querySelectorAll?.("script[data-art-jsonld]") ?? [])].find((x) => !x.$owned && x.textContent === json) ?? null;
        if (!s) {
          s = document.createElement("script");
          s.setAttribute("type", "application/ld+json");
          s.setAttribute("data-art-jsonld", "");
          document.head.appendChild(s);
        }
        s.$owned = true;
      }
      if (s.textContent !== json) s.textContent = json;
    });
    onDispose(() => s?.parentNode?.removeChild(s));
  }
}

// `setTheme("dark" | "light" | "auto")`: remembered in this browser; "auto" follows the system.
// `theme()` reads it (reactive).
const themeSig = new Signal("auto");
const applyTheme = (mode) => {
  if (mode === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = mode;
};
export function setTheme(mode) {
  themeSig.v = mode;
  applyTheme(mode);
  try { localStorage.setItem("art-theme", mode); } catch { /* private mode */ }
}
export const theme = () => themeSig.v;

// `notify("Saved")` / `notify("Couldn't save", "danger")`: a message at the bottom of the screen
// for 4 seconds, or until the user types or clicks again (kinds: info, success, danger). Announced
// to screen readers.
let toasts = null;
// The open windows (`modal`), the newest last. A modal dialog is in the browser's top layer, over everything else in
// the page, a toast too, and what is outside it is inert: hidden from screen readers.
const modals = [];
export function notify(text, kind = "info") {
  if (!toasts) {
    toasts = document.createElement("div");
    toasts.className = "a-toasts";
    toasts.setAttribute("role", "status");
    toasts.setAttribute("aria-live", "polite");
    if (typeof toasts.showPopover === "function") toasts.setAttribute("popover", "manual");
  }
  const t = $el(toasts, "div", `a-toast a-${kind}`);
  t.textContent = str(text);
  liftToasts();
  // Gone when the user acts again: by then the message (an error they are fixing) is stale.
  const gone = () => {
    remove(t);
    for (const k of ["input", "click"]) document.removeEventListener(k, gone, true);
    if (!toasts.firstChild && toasts.hidePopover && toasts.matches(":popover-open")) toasts.hidePopover();
  };
  setTimeout(() => { for (const k of ["input", "click"]) document.addEventListener(k, gone, true); });
  setTimeout(gone, 4000)?.unref?.();
}
// The toasts go inside the newest open window, so they are read, and are shown again as a popover, so they are
// seen above it (a later entry of the top layer). Without popovers they are at least inside it. With no window
// open, they are in the page.
function liftToasts() {
  if (!toasts) return;
  // a window taken out of the page without closing it is no longer one
  for (let i = modals.length - 1; i >= 0; i--) if (!modals[i].isConnected || !modals[i].open) modals.splice(i, 1);
  const top = modals[modals.length - 1] ?? document.body;
  if (toasts.parentNode !== top) top.appendChild(toasts);
  if (!toasts.showPopover) return;
  if (toasts.matches(":popover-open")) toasts.hidePopover();
  if (toasts.firstChild) toasts.showPopover();
}

// `icon "check"`: inline SVG (24x24, stroked with currentColor). `markup` is the compiler's constant.
export function $icon(parent, markup, size, label, cls) {
  const n = $el(parent, "span", cls);
  n.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${markup}</svg>`;
  if (label) { n.setAttribute("role", "img"); n.setAttribute("aria-label", label); }
  return n;
}

// ---------- Router (History API) ----------
// Routes: { path: "/products/:id" | "*", comp, layout? }. Internal <a href="/..."> clicks and
// navigate() change the URL without reloading; a layout stays mounted while its pages change.
let render = () => {};
// An app served under a subpath (`art build --base /docs`): its own absolute URLs get the prefix.
let base = "";
// A prerendered build writes each page as <path>/index.html, which static hosts serve at <path>/
// and redirect <path> to: links and navigate() use that form for the app's pages, so no visitor
// or crawler goes through a redirect. Files, api paths and pages with params stay as written.
let pages = null;
const pageForm = (u) => {
  const m = pages && /^([^?#]*[^/?#])([?#].*)?$/.exec(u);
  if (!m) return u;
  const path = base && m[1].startsWith(base + "/") ? m[1].slice(base.length) : m[1];
  return pages.some((re) => re.test(path)) ? `${m[1]}/${m[2] ?? ""}` : u;
};
export const withBase = (u) => {
  if (typeof u !== "string" || u[0] !== "/" || u[1] === "/") return u;
  u = pageForm(u);
  return base && u !== base && !u.startsWith(base + "/") ? base + u : u;
};
export function navigate(to) {
  const url = new URL(withBase(to), location.href);
  // Another section of this same page (`/#plans`): as a browser does, it scrolls there; the page
  // isn't built again, so what it holds (a half-filled form) stays.
  if (url.hash && url.pathname === location.pathname && url.search === location.search) {
    history.pushState(null, "", url.hash);
    toSection(url.hash);
    return;
  }
  history.pushState(null, "", withBase(to));
  render();
}
// Scrolls to the element a `#hash` names and moves the focus there (for keyboards and screen readers).
function toSection(hash) {
  const el = hash && document.getElementById(decodeURIComponent(hash.slice(1)));
  if (!el) return false;
  el.scrollIntoView?.();
  if (!el.hasAttribute("tabindex") && !/^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) el.setAttribute("tabindex", "-1");
  el.focus?.({ preventScroll: true });
  return true;
}

function compileRoute(path) {
  if (path === "*") return { re: null, keys: [] };
  const keys = [];
  const pattern = path.replace(/\/+$/, "").replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)"));
  return { re: new RegExp(`^${pattern}/?$`), keys };
}

export function start(routes, mount = document.getElementById("app"), prefix = "", slash = false) {
  base = prefix.replace(/\/+$/, "");
  pages = slash ? routes.filter((r) => r.path !== "*" && !r.path.includes(":")).map((r) => compileRoute(r.path).re) : null;
  // Motion runs only with JavaScript on: a prerendered page shows everything as it is.
  if (!globalThis.__artSSR && !globalThis.__artStatic) document.documentElement.classList?.add("a-motion");
  if (!apiBase) apiBase = base;
  // Built apps link the styles as a file (app.css, id="art-css": no inline styles, for a strict CSP;
  // a prerendered page has them too); without it, in tests, they're added here.
  if (!document.getElementById("art-css")) {
    const style = document.createElement("style");
    style.id = "art-css";
    // In a cascade layer: any rule of the app's own CSS wins, whatever its specificity.
    style.textContent = `@layer art{${CSS}}`;
    document.head.insertBefore(style, document.head.firstChild); // first, so the app's CSS wins
  }
  // A write that fails outside a `try` (`-> api.users.remove(u.id)`) tells the user.
  window.addEventListener?.("unhandledrejection", (e) => notify(e.reason?.message ?? String(e.reason), "danger"));
  let starting = !!mount.firstChild && !globalThis.__artSSR && !globalThis.__artStatic; // over prerendered HTML
  if (starting) document.documentElement.classList?.add("a-start");
  mount.textContent = "";
  // A static host that can only serve one 404 page sends unknown paths here as `?__art_path=`
  // (see `art build`'s 404.html): the app shows that path.
  const back = new URLSearchParams(location.search).get("__art_path");
  if (back && back.startsWith("/")) history.replaceState(null, "", withBase(back));
  try { const saved = localStorage.getItem("art-theme"); if (saved) { themeSig._v = saved; applyTheme(saved); } } catch { /* no storage */ }
  const table = routes.map((r) => ({ ...r, ...compileRoute(r.path) }));
  const local = (at) => (base && (at === base || at.startsWith(base + "/")) ? at.slice(base.length) : at) || "/";
  // The mounted layouts, outermost first: { comp, slot, dispose }. A page's layouts are a chain
  // (`layout Docs layout Site`); the ones it shares with the previous page stay mounted.
  let stack = [], pageDispose = null;

  let rendered = "";
  render = () => {
    const at = location.pathname;
    rendered = at + location.search;
    const path = local(at);
    const query = Object.fromEntries(new URLSearchParams(location.search));
    let route = null, params = {};
    for (const r of table) {
      const m = r.re && r.re.exec(path);
      if (!m) continue;
      route = r;
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      break;
    }
    route ??= table.find((r) => r.path === "*") ?? table[0];
    if (!route) return; // an app without pages
    // `requires login|admin`: ask who's signed in first; without access, go to /login (when the app
    // has it) or home. The api protects the data; this keeps the page from showing.
    if (route.requires) {
      const want = route;
      request("GET", "_auth/me").then((me) => {
        if (location.pathname !== at) return; // navigated away meanwhile
        const ok = me && (want.requires === "login" || me.role === "admin");
        if (ok) show(want, params, query);
        // To /login with where they were going (`query.next`), so the app can send them back.
        else navigate(!me && table.some((r) => r.path === "/login") ? `/login?next=${encodeURIComponent(local(at) + location.search)}` : "/");
      }, () => navigate("/"));
      return;
    }
    show(route, params, query);
  };

  const show = (route, params, query) => {
    const props = { params: () => params, query: () => query };
    pageDispose?.();
    pageDispose = null;
    const chain = route.layouts ?? [];
    let keep = 0;
    while (keep < stack.length && keep < chain.length && stack[keep].comp === chain[keep]) keep++;
    if (keep === 0) {
      stack[0]?.dispose();
      stack = [];
      mount.textContent = "";
    } else {
      stack.length = keep;
      stack[keep - 1].slot?.clear(); // the inner layouts and the page
    }
    // Links to the current page get aria-current="page" (style them with `[aria-current=page]`):
    // the kept layouts' links follow this, and the ones created from here on start with it.
    here.v = location.pathname;
    // Renders into the innermost layout's slot (or the app's root). A slot inside an `if` may
    // appear later, or again: it renders what it holds whenever it's created.
    const fillSlot = (e) => e.slot?.mount((frag) => link(e.slot.disposers, root(() => e.fill(frag))));
    const into = (render) => {
      if (!stack.length) return root(() => render(mount));
      const e = stack[stack.length - 1];
      e.fill = render;
      fillSlot(e);
    };
    for (let i = keep; i < chain.length; i++) {
      const e = { comp: chain[i], slot: null, fill: null, dispose: null };
      e.dispose = into((parent) => chain[i]({ $slot: (p) => { e.slot = region(p); if (e.fill) fillSlot(e); } }, parent));
      stack.push(e);
    }
    pageDispose = into((parent) => route.comp(props, parent)) ?? null;
    if (!toSection(location.hash)) window.scrollTo?.(0, 0);
    // Over a prerendered page, the first screen was already painted: its entrance animations don't
    // play again (they'd hide what's shown and delay the largest paint), and what `reveal` shows in
    // view stays shown. Later pages animate as usual.
    if (starting) {
      starting = false;
      for (const el of mount.querySelectorAll?.(".a-anim") ?? []) el.classList.add("a-anim-done");
      const html = document.documentElement;
      requestAnimationFrame?.(() => requestAnimationFrame(() => html.classList.remove("a-start")));
    }
  };

  // A `#section` link changes only the hash: the browser scrolls, the page stays.
  window.addEventListener("popstate", () => { if (location.pathname + location.search !== rendered) render(); });
  delegate(); // before the router's listener: an element's handler runs first, and may preventDefault
  document.addEventListener("click", (e) => {
    const a = e.target.closest?.("a[href]");
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || a.target || a.hasAttribute("download")) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin) return;
    // `#section` of this same page: the browser scrolls. A file (`/docs/guide.pdf`) that isn't a route: it loads.
    if (url.hash && url.pathname === location.pathname && url.search === location.search) return;
    const path = local(url.pathname);
    if (/\.\w+$/.test(path) && !table.some((r) => r.re && r.re.test(path))) return;
    e.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  });
  render();
  // Unmounts the app (server rendering renders many requests with one module).
  return () => {
    pageDispose?.();
    stack[0]?.dispose();
    render = () => {};
  };
}
