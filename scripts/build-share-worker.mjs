// Builds the share worker, src/lib/share/worker/, into public/sw.js
// (USE-388, decision 201): one classic script, not minified, with no source
// map, that loads nothing at run time. `pnpm dev` and `pnpm build` run this
// first, each for its own mode. `pnpm check` only makes the file where there
// is none yet, so it never replaces the one a running `pnpm dev` serves.
//
//   node scripts/build-share-worker.mjs production
//   node scripts/build-share-worker.mjs development
//   node scripts/build-share-worker.mjs production --if-missing
//
// The mode is set here, not inherited: this runs before Next.js. Left
// unreplaced, `process.env.NODE_ENV` in a module of the app would throw in
// the worker, which has no `process`, and it would never install.
// src/lib/share/sw.test.ts builds the bundle with the same function and
// checks both modes.

import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build } from "rolldown";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WORKER_ENTRY = path.join(ROOT, "src/lib/share/worker/entry.ts");
const WORKER_FILE = path.join(ROOT, "public/sw.js");

const BANNER = "// Tuckaway's share worker, built from src/lib/share/worker/ by scripts/build-share-worker.mjs. Not in the repository; do not edit.";

/**
 * The worker's code for a mode, and the modules it was built from, relative
 * to the repository. Writes nothing.
 * @param {string | undefined} mode "production" or "development"
 * @returns {Promise<{ code: string; modules: string[] }>}
 */
export async function bundleShareWorker(mode) {
  if (mode !== "production" && mode !== "development") throw new Error(`Name the mode, production or development, not ${mode}`);
  const output = await build({
    input: WORKER_ENTRY,
    cwd: ROOT,
    platform: "browser",
    tsconfig: path.join(ROOT, "tsconfig.json"),
    transform: { define: { "process.env.NODE_ENV": JSON.stringify(mode) } },
    logLevel: "warn",
    write: false,
    output: { format: "iife", strict: true, minify: false, sourcemap: false, codeSplitting: false, banner: BANNER },
  });
  const chunks = output.output.filter((file) => file.type === "chunk");
  if (chunks.length !== 1) throw new Error(`Expected one script, got ${chunks.length}`);
  const [chunk] = chunks;
  return { code: chunk.code, modules: chunk.moduleIds.map((id) => path.relative(ROOT, id)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, option] = process.argv.slice(2);
  if (option !== undefined && option !== "--if-missing") throw new Error(`Unknown option: ${option}`);
  if (option === undefined || !existsSync(WORKER_FILE)) await writeFile(WORKER_FILE, (await bundleShareWorker(mode)).code);
}
