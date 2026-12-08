import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { beforeAll, inject } from "vitest";

import { lockModeOf, OtherWorkError, recordStop, testFileOf } from "../db/stack-lock";

// In place of tests/stack-setup.ts. A file that runs alone stops, and records
// the stop as that file does, while the file OTHER_WORK exists in the check's
// folder. Every file whose hooks run leaves a mark there, so the check can
// tell that a skipped file's hooks never ran.

export const OTHER_WORK = "other-work";

/** The name of the mark a file's hooks leave in the check's folder. */
export const hooksRan = (file: string) => `hooks-ran ${path.basename(file)}`;

const folder = process.env.STACK_RUNNER_CHECK;

beforeAll(({}, suite) => {
  if (!folder) throw new Error("STACK_RUNNER_CHECK names no folder.");
  const file = testFileOf(suite.file.filepath);
  writeFileSync(path.join(folder, hooksRan(file)), "");
  if (lockModeOf(file) === "exclusive" && existsSync(path.join(folder, OTHER_WORK))) {
    const error = new OtherWorkError({ jobs: 2, cleanups: 1 });
    recordStop(inject("stackRun"), { file, ...error.counts });
    throw error;
  }
});
