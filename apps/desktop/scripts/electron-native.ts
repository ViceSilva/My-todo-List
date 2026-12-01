// Fetches the Electron build of better-sqlite3 into native/electron/better_sqlite3.node.
//
// `pnpm install` leaves node_modules/better-sqlite3 built for Node (vitest uses it). Electron
// has a different ABI, so the app loads its own copy through better-sqlite3's `nativeBinding`
// option instead of rebuilding the shared one. Runs before `dev` and `build`; skips when the
// file for the installed Electron version is already there.
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const electronVersion: string = require("electron/package.json").version;
const sqliteDir = dirname(require.resolve("better-sqlite3/package.json"));
const sqliteVersion: string = require("better-sqlite3/package.json").version;

const outDir = join(root, "native", "electron");
const stamp = join(outDir, "version.txt");
const wanted = `better-sqlite3 ${sqliteVersion} electron ${electronVersion} ${process.arch}`;
if (existsSync(stamp) && readFileSync(stamp, "utf8") === wanted) process.exit(0);

// prebuild-install writes into ./build/Release of its cwd, so work on a scratch copy.
const work = mkdtempSync(join(tmpdir(), "bsqlite-electron-"));
try {
  cpSync(join(sqliteDir, "package.json"), join(work, "package.json"));
  const bin = require.resolve("prebuild-install/bin.js");
  execFileSync(process.execPath, [bin, "--runtime", "electron", "--target", electronVersion, "--arch", process.arch], {
    cwd: work,
    stdio: "inherit",
  });
  mkdirSync(outDir, { recursive: true });
  copyFileSync(join(work, "build", "Release", "better_sqlite3.node"), join(outDir, "better_sqlite3.node"));
  writeFileSync(stamp, wanted);
  console.log(`electron-native: ${wanted}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
