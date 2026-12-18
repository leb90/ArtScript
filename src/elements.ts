// Single table of UI primitives. Used by the checker, codegen and docs.

export type ElementSpec = {
  html: string;
  cls?: string;
  wrap?: string; // class of a <div> rendered around it
  type?: string; // fixed `type` attribute (checkbox, file)
  content: "text" | "bind" | "src" | null; // what the positional expression means
  // How a bound element reads/writes its state (default: `value`, or by `type=`).
  bind?: "checked" | "file" | "open" | "choice";
  action: "click" | "submit" | "enter" | "change" | null; // event that fires `->`
  children: boolean;
  props: string[];
  flags: string[];
  attrs?: string[]; // flags that set a boolean DOM attribute instead of a style class
};

const LAYOUT = ["gap", "pad", "align", "justify"];
// `title` is HTML's global attribute (a tooltip), not the `title` element.
const COMMON = ["class", "style", "id", "title", "ref", "role", "lang", "dir", "translate", "animate", "delay", "duration", "hover"];
// Motion without code: `reveal` appears on scroll (siblings one after another), `stagger` delays a
// container's children one after another. `animate=` and `hover=` take the values below.
const COMMON_FLAGS = ["reveal", "stagger"];
export const ANIMATIONS = ["fade", "rise", "zoom", "slide-left", "slide-right", "pop"];
export const HOVERS = ["lift", "grow", "glow"];
// `tag=nav`: the HTML element of a text or a container (`title "Plans" tag=h1`, `column tag=main`).
export const TAGS = ["h1", "h2", "h3", "h4", "h5", "h6", "p", "span", "div", "nav", "header", "footer", "main", "section", "article", "aside", "label", "figure", "figcaption", "blockquote", "strong", "em", "small", "pre", "code", "kbd", "samp", "dl", "dt", "dd", "ul", "ol", "li", "abbr", "time", "mark", "sup", "sub", "address", "details", "summary"];
export const TAG_ELEMENTS = ["text", "title", "row", "column", "grid", "card"];
const MEDIA = ["controls", "autoplay", "loop", "muted"];

export const ELEMENTS: Record<string, ElementSpec> = {
  text: { html: "span", content: "text", action: null, children: true, props: [], flags: ["bold", "muted", "small", "large", "danger", "primary", "success"] },
  title: { html: "h2", cls: "a-title", content: "text", action: null, children: true, props: [], flags: ["bold", "muted", "small", "large", "danger", "primary", "success"] },
  button: { html: "button", content: "text", action: "click", children: true, props: ["disabled"], flags: ["primary", "danger", "small"] },
  input: { html: "input", content: "bind", action: "enter", children: false, props: ["placeholder", "type", "disabled", "label", "min", "max", "step", "autocomplete", "inputmode", "name"], flags: ["required"], attrs: ["required"] },
  textarea: { html: "textarea", content: "bind", action: null, children: false, props: ["placeholder", "rows", "disabled", "label", "autocomplete", "inputmode", "name"], flags: ["required"], attrs: ["required"] },
  select: { html: "select", content: "bind", bind: "choice", action: "change", children: false, props: ["options", "placeholder", "disabled", "label", "autocomplete", "name"], flags: [] },
  checkbox: { html: "input", type: "checkbox", content: "bind", bind: "checked", action: "change", children: false, props: ["label", "disabled"], flags: [] },
  radio: { html: "div", cls: "a-radio", content: "bind", bind: "choice", action: "change", children: false, props: ["options", "label"], flags: [] },
  tabs: { html: "div", cls: "a-tabs", content: "bind", bind: "choice", action: "change", children: false, props: ["options", "label"], flags: [] },
  file: { html: "input", type: "file", content: "bind", bind: "file", action: "change", children: false, props: ["accept", "label", "disabled"], flags: ["multiple"], attrs: ["multiple"] },
  modal: { html: "dialog", cls: "a-modal a-column", content: "bind", bind: "open", action: null, children: true, props: LAYOUT, flags: [] },
  image: { html: "img", content: "src", action: null, children: false, props: ["alt", "width", "height", "loading", "decoding", "fetchpriority", "srcset", "sizes"], flags: [] },
  video: { html: "video", content: "src", action: null, children: false, props: ["width", "height", "poster"], flags: MEDIA, attrs: MEDIA },
  audio: { html: "audio", content: "src", action: null, children: false, props: [], flags: MEDIA, attrs: MEDIA },
  // `target="_blank"` opens a new tab (and the router leaves the link to the browser).
  link: { html: "a", content: "text", action: null, children: true, props: ["to", "href", "target"], flags: ["muted", "bold"] },
  badge: { html: "span", cls: "a-badge", content: "text", action: null, children: false, props: [], flags: ["primary", "success", "danger"] },
  icon: { html: "span", cls: "a-icon", content: "text", action: null, children: false, props: ["size", "label"], flags: ["muted", "primary", "success", "danger"] },
  spinner: { html: "span", cls: "a-spinner", content: null, action: null, children: false, props: [], flags: [] },
  divider: { html: "hr", content: null, action: null, children: false, props: [], flags: [] },
  row: { html: "div", cls: "a-row", content: null, action: null, children: true, props: LAYOUT, flags: ["wrap"] },
  column: { html: "div", cls: "a-column", content: null, action: null, children: true, props: LAYOUT, flags: [] },
  grid: { html: "div", cls: "a-grid", content: null, action: null, children: true, props: [...LAYOUT, "cols"], flags: [] },
  card: { html: "div", cls: "a-card", content: null, action: null, children: true, props: LAYOUT, flags: [] },
  form: { html: "form", cls: "a-column", content: null, action: "submit", children: true, props: LAYOUT, flags: ["novalidate"], attrs: ["novalidate"] },
  list: { html: "ul", cls: "a-list", content: null, action: null, children: true, props: [], flags: [] },
  item: { html: "li", content: "text", action: "click", children: true, props: [], flags: ["muted"] },
  table: { html: "table", cls: "a-table", wrap: "a-scroll", content: null, action: null, children: true, props: [], flags: [] },
  tr: { html: "tr", content: null, action: "click", children: true, props: [], flags: [] },
  th: { html: "th", content: "text", action: null, children: true, props: [], flags: [] },
  td: { html: "td", content: "text", action: null, children: true, props: [], flags: ["muted", "bold"] },
  // For drawing libraries (`canvas ref=chart`, then `new Chart(chart, ...)` in `mount`).
  canvas: { html: "canvas", content: null, action: null, children: false, props: ["width", "height"], flags: [] },
};

for (const [name, spec] of Object.entries(ELEMENTS)) {
  spec.props = [...spec.props, ...COMMON, ...(TAG_ELEMENTS.includes(name) ? ["tag"] : [])];
  spec.flags = [...spec.flags, ...COMMON_FLAGS];
}

// Drawings: `svg viewBox="0 0 100 60" { rect width=100 height=60 fill="green" }`. These names are
// SVG elements anywhere (a component can return a `g`); inside one of them `text` and `title` are
// SVG's own too (a label in the drawing, a tooltip). They take any attribute, dashed ones included
// (`stroke-width=2`), plus `on:` handlers, `ref=` and a `->` click action.
export const SVG_ELEMENTS = new Set([
  "svg", "g", "defs", "symbol", "use", "rect", "circle", "ellipse", "line", "polyline", "polygon", "path",
  "tspan", "textPath", "desc", "linearGradient", "radialGradient", "stop", "pattern", "clipPath", "mask", "marker",
  "filter", "feGaussianBlur", "feOffset", "feBlend", "feColorMatrix", "feDropShadow", "feFlood", "feComposite",
  "feMerge", "feMergeNode", "feMorphology", "feTurbulence", "feDisplacementMap", "animate", "animateTransform", "animateMotion",
]);
// Inside a drawing these are SVG elements; outside, ArtScript's.
export const SVG_IN_DRAWING = new Set(["text", "title", "image"]);
// The SVG elements whose positional value is their text (`text "Platea" x=10 y=20`).
export const SVG_TEXT = new Set(["text", "title", "tspan", "textPath", "desc"]);

// Props whose value is a keyword (written without quotes: `align=center`).
export const ENUM_PROPS: Record<string, string[]> = {
  align: ["start", "center", "end", "stretch"],
  justify: ["start", "center", "end", "between", "around"],
  type: ["text", "number", "email", "password", "checkbox", "date", "search", "tel", "url", "color", "range", "time", "datetime-local", "month", "week"],
  inputmode: ["none", "text", "decimal", "numeric", "tel", "search", "email", "url"],
  loading: ["lazy", "eager"],
  decoding: ["async", "sync", "auto"],
  fetchpriority: ["high", "low", "auto"],
  dir: ["ltr", "rtl", "auto"],
  translate: ["yes", "no"],
};
// HTML attributes with no DOM property of the same name (`tabIndex`, `inputMode`...) or that
// server rendering must see: always written with setAttribute. (`translate`'s property is a boolean.)
export const ATTRIBUTES = new Set(["tabindex", "inputmode", "autocomplete", "fetchpriority", "loading", "decoding", "srcset", "sizes", "lang", "dir", "translate"]);
// `meta` props: the page's title, description, Open Graph tags, language and structured data.
export const META_PROPS = ["title", "description", "image", "imageAlt", "siteName", "locale", "lang", "theme", "themeColor", "jsonld"];

// `md:cols=3`: applies from that screen width up (px). Only for these numeric props.
export const BREAKPOINTS: Record<string, number> = { sm: 640, md: 768, lg: 1024, xl: 1280 };
export const RESPONSIVE_PROPS = ["cols", "gap", "pad"];

// Numeric spacing props: 1 unit = 4px.
export const SPACING_PROPS = new Set(["gap", "pad"]);
