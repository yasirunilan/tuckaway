import { inject, TestRunner, type RunnerTaskResultPack, type RunnerTestSuite, type VitestTestRunner } from "vitest";

import { lockModeOf, skipNote, stopOf, testFileOf } from "./db/stack-lock";

// When a file that runs alone stops because accounts that are not test
// accounts have work on the stack (tests/stack-setup.ts), every later file of
// the same run that runs alone is skipped here, before any of its hooks runs
// (USE-68). The tests never touch that work, so those files could only wait a
// minute for it each and fail too. Files that share the lock run as before.
//
// Vitest's own runner does everything else. Each test file runs in a process
// of its own, so the stop is read from the run's folder (tests/db/stack-lock.ts).

/**
 * Mark a whole file skipped, as `describe.skip` would have: vitest then runs
 * none of its hooks and none of its tests. Returns each test's result,
 * skipped with the note.
 */
export function skipFile(file: RunnerTestSuite, note: string): RunnerTaskResultPack[] {
  const results: RunnerTaskResultPack[] = [];
  const visit = (suite: RunnerTestSuite) => {
    suite.mode = "skip";
    for (const task of suite.tasks) {
      if (task.type === "suite") {
        visit(task);
        continue;
      }
      task.mode = "skip";
      // Reporters print the note beside a skipped test, as they do for
      // ctx.skip(note); vitest's TaskResult type does not name it.
      const result = { state: "skip" as const, note };
      task.result = result;
      results.push([task.id, result, task.meta]);
    }
  };
  visit(file);
  return results;
}

export default class StackRunner extends TestRunner {
  // Every runner gets this from vitest: it sends results to the reporters.
  declare onTaskUpdate?: VitestTestRunner["onTaskUpdate"];

  override async onBeforeRunSuite(suite: RunnerTestSuite): Promise<void> {
    // Called for the file itself, then for each block in it.
    if (suite.file === suite) {
      const file = testFileOf(suite.file.filepath);
      // In CI's built-app jobs, which name their part in BUILT_PART, the log
      // shows when each file starts, beside the order the sequencer printed
      // (vitest.config.mts, USE-345). GitHub stamps every line of a job's
      // log with the time it came.
      if (process.env.BUILT_PART) process.stdout.write(`${file} starts, in part ${process.env.BUILT_PART}\n`);
      const stop = lockModeOf(file) === "exclusive" ? stopOf(inject("stackRun")) : undefined;
      if (stop) {
        const note = skipNote(stop);
        // The reporters were told of the tests when the file was collected;
        // without their results they would count them neither run nor skipped.
        await this.onTaskUpdate?.(skipFile(suite, note), []);
        // Straight to stdout, as the lock's own lines are, so every reporter shows it.
        process.stdout.write(`${file} ${note}\n`);
      }
    }
    await super.onBeforeRunSuite(suite);
  }
}
