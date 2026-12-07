import { afterAll, beforeAll, inject } from "vitest";

import { lockModeOf, OtherWorkError, recordStop, startAlone, takeStackLock, testFileOf, type StackLock } from "./db/stack-lock";

// Every database and built-app test file holds the lock on the local stack
// while it runs (tests/db/stack-lock.ts, USE-44): shared, or alone for the
// files listed in tests/db/stack-alone.json. These are the file's first
// beforeAll and its last afterAll (vitest's default `sequence.hooks`,
// "stack"), so a file makes its accounts after it has the lock and deletes
// them before it lets go. tests/db/stack-lock.test.ts checks that order.

// Up to 20 minutes for other runs' files, and one more for other accounts'
// work: the lock's own messages come before vitest's timeout.
const TIMEOUT = 22 * 60_000;

let lock: StackLock | undefined;

// The first argument is the fixtures, which vitest reads only from a
// destructuring pattern; this file uses none. The second is the file.
beforeAll(async ({}, suite) => {
  const file = testFileOf(suite.file.filepath);
  const mode = lockModeOf(file);
  lock = await takeStackLock({ dbUrl: inject("supabase").dbUrl, mode, file });
  if (mode === "exclusive") {
    try {
      await startAlone(lock.sql);
    } catch (error) {
      // The run's later files that run alone are skipped, without waiting
      // for that work again (tests/stack-runner.ts, USE-68).
      if (error instanceof OtherWorkError) {
        try {
          recordStop(inject("stackRun"), { file, ...error.counts });
        } catch {
          // Unrecorded, they wait for it each, as before. This file's own
          // message is what matters, so nothing here may replace it.
        }
      }
      throw error;
    }
  }
}, TIMEOUT);

afterAll(async () => {
  await lock?.release();
});
