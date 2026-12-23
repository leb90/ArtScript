// Server fns and the local modules they `use` run in Node itself in `art dev` and `art test`;
// the build bundles them with esbuild. Node wants the extension in a relative import
// (`./rules.ts`) and esbuild doesn't (`./rules`), so a project that built fine stopped `art dev`
// with ERR_MODULE_NOT_FOUND. This resolves a local module's import the way esbuild does: without
// an extension it tries .ts, .mts, .js, .mjs and then the folder's index; `./x.js` finds x.ts, as
// in TypeScript. Packages (node_modules) and imports that resolve already are left to Node.
// On Windows Node reads `C:/app/rules.ts`, the absolute path of a `use` module, as a URL whose scheme
// is `c:`: it's given to Node as a file: URL.
import type { ResolveFnOutput, ResolveHookContext } from "node:module";
import { pathToFileURL } from "node:url";
import { WINDOWS } from "./portable.ts";

type Next = (specifier: string, context?: Partial<ResolveHookContext>) => ResolveFnOutput;

// An import that already names one of these is left as it is (a dot in a name, `./app.config`, isn't one)
const KNOWN = /\.(c?ts|mts|tsx|jsx|cjs|json|node|wasm)$/;
const WITHOUT_EXTENSION = [".ts", ".mts", ".js", ".mjs", "/index.ts", "/index.mts", "/index.js", "/index.mjs"];

const fromLocalFile = (parentURL: string | undefined) => !!parentURL && parentURL.startsWith("file:") && !/\/node_modules\//.test(parentURL);
const isRelative = (spec: string) => /^(\.{1,2}\/|\/|file:)/.test(spec);

export function resolveLikeBundler(spec: string, context: ResolveHookContext, next: Next): ResolveFnOutput {
  if (WINDOWS && /^[A-Za-z]:[\\/]/.test(spec)) spec = pathToFileURL(spec).href;
  try {
    return next(spec, context);
  } catch (error) {
    // a folder (`./lib`) is ERR_UNSUPPORTED_DIR_IMPORT; a file without its extension, ERR_MODULE_NOT_FOUND
    const code = (error as { code?: string })?.code;
    if ((code !== "ERR_MODULE_NOT_FOUND" && code !== "ERR_UNSUPPORTED_DIR_IMPORT") || !fromLocalFile(context.parentURL) || !isRelative(spec)) throw error;
    const [, path, rest] = /^([^?#]*)(.*)$/.exec(spec)!;
    const candidates = /\.m?js$/.test(path) ? [path.replace(/\.(m?)js$/, ".$1ts")] : KNOWN.test(path) ? [] : WITHOUT_EXTENSION.map((ext) => path.replace(/\/$/, "") + ext);
    for (const candidate of candidates) {
      try {
        return next(candidate + rest, context);
      } catch {
        // the next one
      }
    }
    throw error;
  }
}

// Once per process: `art test` loads the server fns once; `art dev` adds its own hook (see cli.ts).
let registered = false;
export async function registerServerResolve(): Promise<void> {
  if (registered) return;
  registered = true;
  (await import("node:module")).registerHooks({ resolve: resolveLikeBundler });
}
