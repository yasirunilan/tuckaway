import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, inject } from "vitest";

import alone from "./db/stack-alone.json";
import { startAlone, takeStackLock, type StackLock } from "./db/stack-lock";

// Every database and built-app test file holds the lock on the local stack
// while it runs (tests/db/stack-lock.ts, USE-44): shared, or alone for the
// files listed in tests/db/stack-alone.json. These are the file's first
// beforeAll and its last afterAll (vitest's default `sequence.hooks`,
// "stack"), so a file makes its accounts after it has the lock and deletes
// them before it lets go. tests/db/stack-lock.test.ts checks that order.

const ROOT = realpathSync(fileURLToPath(new URL("..", import.meta.url)));

// Up to 20 minutes for other runs' files, and one more for other accounts'
// work: the lock's own messages come before vitest's timeout.
const TIMEOUT = 22 * 60_000;

let lock: StackLock | undefined;

// The first argument is the fixtures, which vitest reads only from a
// destructuring pattern; this file uses none. The second is the file.
beforeAll(async ({}, suite) => {
  const file = path.relative(ROOT, realpathSync(suite.file.filepath)).split(path.sep).join("/");
  const mode = file in alone ? "exclusive" : "shared";
  lock = await takeStackLock({ dbUrl: inject("supabase").dbUrl, mode, file });
  if (mode === "exclusive") await startAlone(lock.sql);
}, TIMEOUT);

afterAll(async () => {
  await lock?.release();
});
