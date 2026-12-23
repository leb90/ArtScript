#!/usr/bin/env node
// npm create artscript@latest my-app [-- --template todo]: runs `art init` of @artscript/core.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
if (!args.length || args[0].startsWith("-")) {
  console.error("usage: npm create artscript@latest <name> [-- --template todo|blog|users|notes|catalog|crm]");
  process.exit(1);
}
// `npm exec` with an explicit version spec resolves @latest against the registry every time;
// resolving the package from this package's own dependencies would reuse whatever npx cached.
const init = ["exec", "--yes", "--package=@artscript/core@latest", "--", "art", "init", ...args];
// On Windows npm is a .cmd file, which only a shell runs, and a shell splits a name with spaces: the
// npm that is running this (npm create) says where its program is, and Node runs it directly.
const npm = process.env.npm_execpath ?? "";
const r = process.platform !== "win32" ? spawnSync("npm", init, { stdio: "inherit" })
  : /npm-cli\.js$/.test(npm) ? spawnSync(process.execPath, [npm, ...init], { stdio: "inherit" })
  : spawnSync(["npm.cmd", ...init.map((a) => (/^[\w@=./:-]+$/.test(a) ? a : `"${a.replaceAll('"', "")}"`))].join(" "), { stdio: "inherit", shell: true });
if (r.error) {
  // No npm on the PATH (unusual): fall back to the copy this package installed.
  const cli = join(dirname(fileURLToPath(import.meta.resolve("@artscript/core"))), "cli.js");
  process.exit(spawnSync(process.execPath, [cli, "init", ...args], { stdio: "inherit" }).status ?? 1);
}
process.exit(r.status ?? 1);
