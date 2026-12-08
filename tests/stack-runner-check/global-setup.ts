import type { TestProject } from "vitest/node";

import { DB_URL, startRun } from "./stack-lock";

// The run's folder, as tests/db/global-setup.ts makes it, and a stack whose
// only part the setup reads is the database address it hands to the lock.
export default function setup(project: TestProject) {
  project.provide("supabase", { url: "http://stack-runner-check.invalid", anonKey: "", serviceRoleKey: "", dbUrl: DB_URL, mailUrl: "" });
  return startRun(project);
}
