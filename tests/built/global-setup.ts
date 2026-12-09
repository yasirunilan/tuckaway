import { existsSync } from "node:fs";
import path from "node:path";

import type { TestProject } from "vitest/node";

import { startBuiltApp } from "./start-app";

// Starts the built app (`pnpm build` first) on a free port for the tests in
// this folder, and stops it afterwards. These tests read the replies of the
// real server: headers set by next.config.ts and by the proxy are only
// combined there. See start-app.ts for the server's log.

declare module "vitest" {
  export interface ProvidedContext {
    builtApp: string;
    builtAppLog: string;
  }
}

export default async function setup(project: TestProject) {
  if (!existsSync(path.join(process.cwd(), ".next", "BUILD_ID"))) {
    throw new Error("There is no build to test. Run `pnpm build` first.");
  }
  const app = await startBuiltApp();
  project.provide("builtApp", app.base);
  project.provide("builtAppLog", app.log);
  return app.stop;
}
