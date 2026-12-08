// Runs the check's test files through vitest's own Node API, in a process of
// its own, as `vitest run` or `vitest --watch` would (tests/stack-runner.test.ts).
//
//   node tests/stack-runner-check/run.mjs run|watch
//
// In "watch", the first run starts while other accounts have work. That work
// is then gone, and the files run again in the same vitest, as when a file
// changes: the global setup does not run again, and vitest calls its
// `onTestsRerun` handlers first.

import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createVitest } from "vitest/node";

const mode = process.argv[2];
if (mode !== "run" && mode !== "watch") throw new Error("Say run or watch.");
const folder = process.env.STACK_RUNNER_CHECK;
if (!folder) throw new Error("STACK_RUNNER_CHECK names no folder.");

const vitest = await createVitest({
  config: fileURLToPath(new URL("vitest.config.mts", import.meta.url)),
  watch: mode === "watch",
});
try {
  await vitest.start();
  if (mode === "watch") {
    rmSync(path.join(folder, "other-work"));
    await vitest.rerunTestSpecifications(await vitest.globTestSpecifications());
  }
} finally {
  await vitest.close();
}
// Failed test files are what the check expects: the exit code says only that this script ran.
process.exit(0);
