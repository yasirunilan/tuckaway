import { appendFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

import type { Reporter, TestModule } from "vitest/node";

// What the reporters were told of each file and test, one line per run, in
// the check's folder, with the marks that the run's hooks left there. A test
// that the reporters never heard end stays "pending" here.

export type ReportedTest = { name: string; state: string; note?: string };
export type ReportedFile = { file: string; state: string; errors: string[]; tests: ReportedTest[] };
export type ReportedRun = { files: ReportedFile[]; marks: string[] };

export const RUNS = "runs.jsonl";

/** What every mark that a hook leaves is named after. */
export const MARK = /-ran /;

export default class RunsReporter implements Reporter {
  onTestRunEnd(modules: ReadonlyArray<TestModule>) {
    const folder = process.env.STACK_RUNNER_CHECK!;
    // Taken away, so that the next run starts without them.
    const marks = readdirSync(folder).filter((name) => MARK.test(name)).sort();
    for (const mark of marks) rmSync(path.join(folder, mark));
    const files: ReportedFile[] = modules.map((module) => ({
      file: path.basename(module.moduleId),
      state: module.state(),
      errors: module.errors().map((error) => error.message),
      tests: [...module.children.allTests()].map((test) => {
        const result = test.result();
        return { name: test.fullName, state: result.state, ...(result.state === "skipped" ? { note: result.note } : {}) };
      }),
    }));
    files.sort((a, b) => a.file.localeCompare(b.file));
    const run: ReportedRun = { files, marks };
    appendFileSync(path.join(folder, RUNS), `${JSON.stringify(run)}\n`);
  }
}
