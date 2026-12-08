import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import type postgres from "postgres";

import { OtherWorkError, type StackLock, type StackLockOptions } from "../db/stack-lock";

// What the real tests/stack-setup.ts imports as "./db/stack-lock" in the
// check (vitest.config.mts). Everything is the real module's, so the setup's
// own stop decision and its record of the stop are what the check runs
// (USE-78). Only the two calls that need a database stand in here: taking the
// lock takes nothing, and a file that runs alone finds other accounts' work
// while the file OTHER_WORK is in the check's folder.

export * from "../db/stack-lock";

export const OTHER_WORK = "other-work";

/** What other accounts have on the stack while OTHER_WORK is there. */
export const COUNTS = { jobs: 2, cleanups: 1 };

/** The address the check's global setup gives the files. Not on this machine: the real lock refuses it before it connects. */
export const DB_URL = "postgresql://postgres:postgres@stack-runner-check.invalid:5432/postgres";

const folder = () => {
  const named = process.env.STACK_RUNNER_CHECK;
  if (!named) throw new Error("STACK_RUNNER_CHECK names no folder.");
  return named;
};

/** Leaves a mark in the check's folder, so the check can tell that a skipped file's setup never ran. */
export async function takeStackLock({ dbUrl, file }: StackLockOptions): Promise<StackLock> {
  if (dbUrl !== DB_URL) throw new Error(`The setup asked for a lock on ${dbUrl}, not the stack it was given.`);
  writeFileSync(path.join(folder(), `hooks-ran ${path.basename(file)}`), "");
  return { sql: {} as postgres.Sql, release: async () => {} };
}

export async function startAlone(): Promise<void> {
  if (existsSync(path.join(folder(), OTHER_WORK))) throw new OtherWorkError(COUNTS);
}
