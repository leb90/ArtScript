import type { Loc } from "./ast.ts";
import { CompileError, diag } from "./errors.ts";
import { lf } from "./portable.ts";

export type TplPart = { src: string; line: number; col: number };

export type Token = {
  t: "id" | "num" | "str" | "tpl" | "op" | "nl" | "eof" | "css" | "regex";
  v: string;
  loc: Loc;
  quasis?: string[]; // only for `tpl`
  parts?: TplPart[]; // expressions inside ${ } (unparsed source)
  // A string's text as written between its quotes (a '...' one as it reads between double quotes),
  // or a template's parts as written: `art fmt` prints them as they are.
  raw?: string;
  raws?: string[];
};

// Sorted longest first so matching is greedy.
const OPS = [
  ">>>=", "...", "===", "!==", "**=", "??=", ">>>", "<<=", ">>=",
  "=>", "->", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "**", "<<", ">>", "&=", "|=", "^=",
  "+", "-", "*", "/", "%", "<", ">", "=", "!", "?", ":", ".", ",", ";", "(", ")", "[", "]", "{", "}", "&", "|", "^", "~",
];

// A line starting with one of these continues the previous expression (multi-line ternaries,
// method chains, long conditions), as LLMs often write it that way.
const CONTINUATION = /^[ \t\r]*(\?(?!\?)|:|\.(?!\.\.)|&&|\|\||\?\?)/;

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0" };

// What the escape after a backslash at src[i] stands for, as in JavaScript: `\n`, `\u00a0`,
// `\u{1F600}`, `\x41`; a backslash before a line break continues the line (nothing); any other
// character stands for itself (`\"`, `\$`, and, leniently, a malformed `\u`). `n`: its length.
function escapeAt(src: string, i: number): { s: string; n: number } {
  const c = src[i];
  const u = c === "u" && /^u(?:([0-9a-fA-F]{4})|\{([0-9a-fA-F]+)\})/.exec(src.slice(i, i + 12));
  if (u && parseInt(u[1] ?? u[2], 16) <= 0x10ffff) return { s: String.fromCodePoint(parseInt(u[1] ?? u[2], 16)), n: u[0].length };
  const x = c === "x" && /^x[0-9a-fA-F]{2}/.exec(src.slice(i, i + 3));
  if (x) return { s: String.fromCharCode(parseInt(x[0].slice(1), 16)), n: 3 };
  if (c === "\r" && src[i + 1] === "\n") return { s: "", n: 2 };
  if (c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029") return { s: "", n: 1 };
  return { s: ESCAPES[c] ?? c, n: 1 };
}

// The text a string's body (between double quotes) or a template's part stands for, or null when
// JavaScript wouldn't read it as written (a malformed or octal escape, an unescaped quote, `${`).
// `art fmt` prints a literal as written only when it still says this.
export function cook(raw: string, quote: '"' | "`"): string | null {
  let s = "";
  for (let i = 0; i < raw.length;) {
    const c = raw[i];
    if (c === quote || (quote === '"' && (c === "\n" || c === "\r")) || (quote === "`" && c === "$" && raw[i + 1] === "{")) return null;
    if (c !== "\\") { s += c; i++; continue; }
    const next = raw[i + 1];
    if (next === undefined || /[1-9]/.test(next) || (next === "0" && /[0-9]/.test(raw[i + 2] ?? ""))) return null;
    const e = escapeAt(raw, i + 1);
    if ((next === "u" || next === "x") && e.n === 1) return null;
    s += e.s;
    i += 1 + e.n;
  }
  return s;
}

// A single-quoted string's body as it reads between double quotes: `\'` loses its backslash, `"`
// gets one; the rest stays as written.
const doubleQuoted = (raw: string) => raw.replace(/\\[\s\S]|"/g, (m) => (m === '"' ? '\\"' : m === "\\'" ? "'" : m));

// Comments are not tokens; when `comments` is given they're collected there (for fmt and patch).
export type Comment = { line: number; text: string };

export function lex(src: string, file: string, startLine = 1, startCol = 1, comments?: Comment[]): Token[] {
  // A file saved with Windows line endings is the same program: a text of several lines, a `style`
  // block or a comment has `\n`, as JavaScript reads a template. No line or column changes.
  src = lf(src);
  const out: Token[] = [];
  let i = 0;
  let line = startLine;
  let col = startCol;
  // Inside ( ) and [ ] newlines don't end statements.
  const depth: string[] = [];

  const loc = (): Loc => ({ file, line, col });
  const adv = (n = 1) => {
    for (let k = 0; k < n; k++) {
      if (src[i] === "\n") { line++; col = 1; } else col++;
      i++;
    }
  };

  while (i < src.length) {
    const c = src[i];

    if (c === "\n") {
      const l = loc();
      adv();
      const continues = CONTINUATION.test(src.slice(i));
      if (!continues && (depth.length === 0 || depth[depth.length - 1] === "{")) {
        if (out.length && out[out.length - 1].t !== "nl") out.push({ t: "nl", v: "\n", loc: l });
      }
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") { adv(); continue; }
    if (c === "/" && src[i + 1] === "/") {
      const from = i, at = line;
      while (i < src.length && src[i] !== "\n") adv();
      comments?.push({ line: at, text: src.slice(from, i).trimEnd() });
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const from = i, at = line;
      adv(2);
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) adv();
      adv(2);
      comments?.push({ line: at, text: src.slice(from, i) });
      continue;
    }

    const start = loc();

    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
      // `style {` at the start of a line: a CSS block, taken as raw text (a `css` token).
      const prev = out[out.length - 1];
      const brace = /^[ \t]*\{/.exec(src.slice(j));
      if (src.slice(i, j) === "style" && (!prev || prev.t === "nl" || prev.v === "{") && brace) {
        let k = j + brace[0].length, depth = 1;
        for (; k < src.length && depth; k++) depth += src[k] === "{" ? 1 : src[k] === "}" ? -1 : 0;
        out.push({ t: "id", v: "style", loc: start });
        out.push({ t: "css", v: src.slice(j + brace[0].length, k - 1), loc: start });
        adv(k - i);
        continue;
      }
      out.push({ t: "id", v: src.slice(i, j), loc: start });
      adv(j - i);
      continue;
    }

    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(0x[0-9a-fA-F_]+|[0-9_]*\.?[0-9_]+(e[+-]?[0-9]+)?)/.exec(src.slice(i))!;
      out.push({ t: "num", v: m[0].replace(/_/g, ""), loc: start });
      adv(m[0].length);
      continue;
    }

    // A plain string with `${...}` is meant as a template (fmt writes the backticks).
    if ((c === '"' || c === "'") && new RegExp(`^${c}(?:[^${c}\\\\\\n\`]|\\\\.)*\\$\\{[^}\\n]+\\}(?:[^${c}\\\\\\n\`]|\\\\.)*${c}`).test(src.slice(i))) {
      const end = src.indexOf(c, i + 1);
      src = src.slice(0, i) + "`" + src.slice(i + 1, end) + "`" + src.slice(end + 1);
      continue;
    }
    if (c === '"' || c === "'") {
      adv();
      const from = i;
      let s = "";
      while (i < src.length && src[i] !== c) {
        if (src[i] === "\n") break;
        if (src[i] === "\\") { adv(); const e = escapeAt(src, i); s += e.s; adv(e.n); continue; }
        s += src[i];
        adv();
      }
      if (src[i] !== c) throw new CompileError(diag("UNTERMINATED_STRING", "unterminated string", start, { fixes: [`add ${c} at the end`] }));
      const raw = src.slice(from, i);
      adv();
      out.push({ t: "str", v: s, raw: c === "'" ? doubleQuoted(raw) : raw, loc: start });
      continue;
    }

    if (c === "`") {
      adv();
      const quasis: string[] = [];
      const raws: string[] = [];
      const parts: TplPart[] = [];
      let s = "";
      let from = i;
      while (i < src.length && src[i] !== "`") {
        if (src[i] === "\\") { adv(); const e = escapeAt(src, i); s += e.s; adv(e.n); continue; }
        if (src[i] === "$" && src[i + 1] === "{") {
          raws.push(src.slice(from, i));
          adv(2);
          quasis.push(s);
          s = "";
          const pl = line, pc = col;
          let braces = 1;
          let j = i;
          while (j < src.length && braces > 0) {
            if (src[j] === "{") braces++;
            else if (src[j] === "}") braces--;
            if (braces > 0) j++;
          }
          parts.push({ src: src.slice(i, j), line: pl, col: pc });
          adv(j - i + 1);
          from = i;
          continue;
        }
        s += src[i];
        adv();
      }
      if (src[i] !== "`") throw new CompileError(diag("UNTERMINATED_STRING", "unterminated template", start, { fixes: ["add ` at the end"] }));
      raws.push(src.slice(from, i));
      adv();
      quasis.push(s);
      out.push({ t: "tpl", v: "`", loc: start, quasis, raws, parts });
      continue;
    }

    // A regular expression: a `/` where a value goes (after an operator, `(`, `,` or at the start).
    const before = out[out.length - 1];
    if (c === "/" && (!before || before.t === "nl" || (before.t === "op" && ![")", "]", "}", "++", "--"].includes(before.v)) || (before.t === "id" && ["return", "typeof"].includes(before.v)))) {
      const m = /^\/(?![*\/\s])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^\/\\\n\[])+\/[a-z]*/.exec(src.slice(i));
      if (m) {
        out.push({ t: "regex", v: m[0], loc: start });
        adv(m[0].length);
        continue;
      }
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new CompileError(diag("UNEXPECTED_CHAR", `unexpected character '${c}'`, start));
    if (op === "(" || op === "[" || op === "{") depth.push(op);
    if (op === ")" || op === "]" || op === "}") depth.pop();
    out.push({ t: "op", v: op, loc: start });
    adv(op.length);
  }

  out.push({ t: "eof", v: "", loc: loc() });
  return out;
}
