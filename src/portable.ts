// What Windows does differently, in one place. On Linux and macOS each of these leaves its input as
// it is. No Node imports: the compiler also runs in the browser (the playground).
const env = (globalThis as any).process;
export const WINDOWS: boolean = env?.platform === "win32";

// A path with `/`, as messages, generated code and names of built files write it. Windows opens it
// just the same. (Elsewhere `\` is a character a file's name may have, so nothing changes.)
export const toSlashes = (path: string): string => (WINDOWS ? path.replaceAll("\\", "/") : path);

// Paths in the same order on every system (`\` and `/` sort differently against the other
// characters of a name): the order of the .css files decides which rule wins.
export function sortPaths(paths: string[]): string[] {
  if (!WINDOWS) return paths.sort();
  const key = new Map(paths.map((p) => [p, toSlashes(p)]));
  return paths.sort((a, b) => (key.get(a)! < key.get(b)! ? -1 : key.get(a)! > key.get(b)! ? 1 : 0));
}

// Git for Windows writes files with CRLF line endings unless told otherwise. What ArtScript
// generates has LF: `lf` compares it with a file, `eolOf` writes it back with the file's own.
export const lf = (text: string): string => text.replaceAll("\r\n", "\n");
export const eolOf = (text: string, like: string): string => (like.includes("\r\n") ? lf(text).replaceAll("\n", "\r\n") : text);

// The shells of Git Bash and MSYS2 turn an argument that starts with `/` into a Windows path before
// the program sees it: `--base /shop` arrives as `C:/Program Files/Git/shop`. This undoes it for
// the arguments that are paths of a site, not of the disk. null: it was changed, and by a shell
// installed we don't know where.
export function sitePath(arg: string, windows = WINDOWS, vars: Record<string, string | undefined> = env?.env ?? {}): string | null {
  if (!windows || !/^[A-Za-z]:[\\/]/.test(arg)) return arg;
  const path = arg.replaceAll("\\", "/");
  const roots = [vars.SHELL, vars.MSYSTEM_PREFIX && `${vars.MSYSTEM_PREFIX}/bin/x`, vars.EXEPATH && `${vars.EXEPATH}/x`]
    .flatMap((p) => { const m = /^([A-Za-z]:(?:\/[^/]+)*?)(?:\/usr|\/(?:ucrt|mingw|clang|clangarm)(?:32|64))?(?:\/bin)?\/[^/]+$/.exec((p ?? "").replaceAll("\\", "/")); return m ? [m[1]] : []; });
  const root = roots.find((r) => (path + "/").toLowerCase().startsWith(r.toLowerCase() + "/"));
  return root === undefined ? null : path.slice(root.length) || "/";
}
