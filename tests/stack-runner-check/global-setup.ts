import type { TestProject } from "vitest/node";

import { startRun } from "../db/stack-lock";

// The run's folder, as tests/db/global-setup.ts makes it.
export default function setup(project: TestProject) {
  return startRun(project);
}
