import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

// The content main key a production build read from the env files (USE-134),
// for the built app's leak test (./content-key.test.ts). That test searches
// the build for the key's value, so it runs only on a build made with a
// made-up key, and never shows a key it finds (USE-153): an env file in a
// checkout could hold the owner's real one, and a failed assertion prints
// what it compared. Every env file is read (USE-160): one that sets anything
// but a made-up key stops the test, even after the file the build took its
// key from.

/** A key one of the env files sets: which file, and the value as written there. */
export type FoundKey = { file: string; value: string };

/** The key to search the build for, or why the test cannot run. The message holds no part of the value. */
export type BuildKey = { ok: true; key: string } | { ok: false; message: string };

// The order Next.js looks the files up in for a production build
// (node_modules/next/dist/docs/app/guides/environment-variables.md). A key
// exported in the build's shell comes first and is not seen here; the test's
// search still finds it by its shape.
const ENV_FILES = [".env.production.local", ".env.local", ".env.production", ".env"];
const MADE_UP = /^k0\.[A-Za-z0-9_-]{43}$/;
// A key's id, `k` and one to three digits, then the dot: the only part of a
// value that is ever named.
const ID = /^(k[0-9]{1,3})\./;

export const NO_KEY = "Build with a made-up content key: `pnpm content-key:new --made-up --out .env.local`, then `pnpm build`";

/** Every env file under `cwd` that sets CONTENT_KEY, with its value, in the order Next.js reads them. */
export function findBuildKeys(cwd: string = process.cwd()): FoundKey[] {
  return ENV_FILES.flatMap((file) => {
    const at = path.join(cwd, file);
    const value = existsSync(at) ? parseEnv(readFileSync(at, "utf8")).CONTENT_KEY : undefined;
    return value === undefined ? [] : [{ file, value }];
  });
}

/**
 * The made-up key to search for, the first file's, which the build read. Any
 * file that sets anything else gives a message instead, naming the file and,
 * at most, the key's id.
 */
export function describeBuildKey(found: FoundKey[]): BuildKey {
  if (found.length === 0) return { ok: false, message: NO_KEY };
  for (const { file, value } of found) {
    const text = value.trim();
    if (MADE_UP.test(text)) continue;
    const id = ID.exec(text)?.[1];
    return {
      ok: false,
      message:
        `${file} sets CONTENT_KEY, and it is not a made-up key (${id ? `id ${id}` : "not in the key's form"}). ` +
        "This test runs only on a build made with a made-up key, and never shows the key. " +
        "Move that key out of the repository's env files, then run pnpm content-key:new --made-up --out .env.local and pnpm build.",
    };
  }
  return { ok: true, key: found[0].value.trim() };
}
