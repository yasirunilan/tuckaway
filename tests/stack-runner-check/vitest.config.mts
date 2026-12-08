import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

// A small test run with the database projects' own runner, setup and stop
// record, and no database: tests/stack-runner.test.ts runs it in a process of
// its own (USE-71). Only two things differ from the db project. The files
// that run alone are this folder's, named in alone.json in place of
// tests/db/stack-alone.json. And the real tests/stack-setup.ts gets this
// folder's stack-lock.ts, where taking the lock and finding other accounts'
// work need no database. The rest is the real code, the setup's own stop
// decision and its record of the stop included (USE-78).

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
    alias: [
      { find: /^\.\/stack-alone\.json$/, replacement: here("alone.json") },
      // How tests/stack-setup.ts and tests/stack-runner.ts name the lock. If
      // they name it another way, the real lock refuses the global setup's
      // address, and every file fails.
      { find: /^\.\/db\/stack-lock$/, replacement: here("stack-lock.ts") },
    ],
  },
  test: {
    include: ["tests/stack-runner-check/*.test.ts"],
    environment: "node",
    globalSetup: ["tests/stack-runner-check/global-setup.ts"],
    setupFiles: ["tests/stack-setup.ts"],
    runner: "tests/stack-runner.ts",
    fileParallelism: false,
    sequence: { sequencer: ByName },
    reporters: [here("reporter.ts")],
  },
});
