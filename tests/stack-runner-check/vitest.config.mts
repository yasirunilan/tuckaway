import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

// A small test run with the database projects' own runner, global setup and
// stop record, and no database: tests/stack-runner.test.ts runs it in a
// process of its own (USE-71). Only two things differ from the db project.
// The files that run alone are this folder's, named in alone.json in place of
// tests/db/stack-alone.json. And setup.ts stands in for tests/stack-setup.ts:
// it stops a file that runs alone the way that file does, without a lock.

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));

/** The files in name order, so the file that stops runs first. */
class ByName extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return [...files].sort((a, b) => a.moduleId.localeCompare(b.moduleId));
  }
}

export default defineConfig({
  root: here("../.."),
  resolve: {
    // How tests/db/stack-lock.ts names the list. If it names it another way,
    // these files share the lock, nothing is skipped, and the check fails.
    alias: [{ find: /^\.\/stack-alone\.json$/, replacement: here("alone.json") }],
  },
  test: {
    include: ["tests/stack-runner-check/*.test.ts"],
    environment: "node",
    globalSetup: ["tests/stack-runner-check/global-setup.ts"],
    setupFiles: ["tests/stack-runner-check/setup.ts"],
    runner: "tests/stack-runner.ts",
    fileParallelism: false,
    sequence: { sequencer: ByName },
    reporters: [here("reporter.ts")],
  },
});
