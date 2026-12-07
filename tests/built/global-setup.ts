import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import type { TestProject } from "vitest/node";

// Starts the built app (`pnpm build` first) on a free port for the tests in
// this folder, and stops it afterwards. These tests read the replies of the
// real server: headers set by next.config.ts and by the proxy are only
// combined there.
//
// What the server writes to stderr is shown as before and also kept in a
// file, so a test can find an error that Next.js only logs while the page
// still renders. The file is removed when the run ends.

declare module "vitest" {
  export interface ProvidedContext {
    builtApp: string;
    builtAppLog: string;
  }
}

const ROOT = process.cwd();

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function waitFor(url: string, child: ChildProcess) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`next start exited with code ${child.exitCode}`);
    try {
      await fetch(url, { redirect: "manual" });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error("next start did not answer within 60 seconds");
}

export default async function setup(project: TestProject) {
  if (!existsSync(path.join(ROOT, ".next", "BUILD_ID"))) {
    throw new Error("There is no build to test. Run `pnpm build` first.");
  }
  const port = await freePort();
  const logDir = mkdtempSync(path.join(tmpdir(), "tuckaway-built-"));
  const log = path.join(logDir, "server.log");
  appendFileSync(log, "");
  const child = spawn(process.execPath, [path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: "production" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    process.stderr.write(chunk);
    appendFileSync(log, chunk);
  });
  const stop = () => {
    child.kill();
    rmSync(logDir, { recursive: true, force: true });
  };
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitFor(`${base}/sign-in`, child);
  } catch (error) {
    stop();
    throw error;
  }
  project.provide("builtApp", base);
  project.provide("builtAppLog", log);
  return stop;
}
