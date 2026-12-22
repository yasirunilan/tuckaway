import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { madeUpContentKey } from "../../scripts/content-key.mjs";

// Starts the built app (`pnpm build` first) on a free port. global-setup.ts
// starts the one every file in this folder shares; a file that needs the
// server started with other settings starts its own here and stops it.
//
// What the server writes to stderr is shown as before and also kept in a
// file, so a test can find an error that Next.js only logs while the page
// still renders. A file that asks for it also gets the server's stdout in the
// same file, unshown: the app's console.log lines go there. The file is
// removed when the server is stopped.

const ROOT = process.cwd();

export type BuiltApp = { base: string; log: string; stop: () => void };

const NO_SECURITY_CHECK = { TURNSTILE_SITE_KEY: "", TURNSTILE_SECRET_KEY: "", BOT_CHECK: "" };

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

/**
 * `next start` for the build in .next/, with this process's environment and
 * `env` on top. The server gets a made-up content main key of its own
 * (USE-134), which wins over any in .env.local; `env` can set another.
 *
 * The security check's settings (USE-103) start blank, so Cloudflare's test
 * keys in a developer's .env.local, which `pnpm dev` uses, never reach a
 * built test: Next reads .env.local only for a setting the process lacks.
 * A test that wants the check sets them in `env`.
 *
 * `stdout: true` also keeps the server's stdout in the log file.
 */
export async function startBuiltApp(env: Record<string, string> = {}, options: { stdout?: boolean } = {}): Promise<BuiltApp> {
  const port = await freePort();
  const logDir = mkdtempSync(path.join(tmpdir(), "tuckaway-built-"));
  const log = path.join(logDir, "server.log");
  appendFileSync(log, "");
  const made = madeUpContentKey();
  const child = spawn(process.execPath, [path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: ROOT,
    // No next main key (USE-142) unless `env` sets one, whatever .env.local holds.
    env: { ...process.env, CONTENT_KEY: made.key, CONTENT_KEY_CHECK: made.check, CONTENT_KEY_NEXT: "", CONTENT_KEY_NEXT_CHECK: "", ...NO_SECURITY_CHECK, ...env, NODE_ENV: "production" },
    stdio: ["ignore", options.stdout ? "pipe" : "ignore", "pipe"],
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    process.stderr.write(chunk);
    appendFileSync(log, chunk);
  });
  child.stdout?.on("data", (chunk: Buffer) => appendFileSync(log, chunk));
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
  return { base, log, stop };
}
