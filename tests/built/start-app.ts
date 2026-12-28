import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { madeUpContentKey } from "../../scripts/content-key.mjs";
import { GATE_SETTING } from "./sign-in-gate.mjs";

// Starts the built app (`pnpm build` first) on a free port. global-setup.ts
// starts the one every file in this folder shares; a file that needs the
// server started with other settings starts its own here and stops it.
//
// What the server writes to stderr is shown as before and also kept in a
// file, so a test can find an error that Next.js only logs while the page
// still renders. A file that asks for it also gets the server's stdout in the
// same file, unshown: the app's console.log lines go there. The file is
// removed when the server is stopped.
//
// A file that asks for it gets a server with the sign-in gate in its own
// process (sign-in-gate.mjs): the server's session refreshes are turned away,
// or fail to connect, while the test says so (USE-162).

const ROOT = process.cwd();

export type BuiltApp = { base: string; log: string; stop: () => void };

/** What a test does with the sign-in gate in its server. */
export type SignInGate = {
  /** Every refresh from here on is answered as the sign-in service turns one away. */
  refuse: () => void;
  /** Every refresh from here on fails as if the service could not be reached. */
  unreachable: () => void;
  /** Refreshes go on to the local service again. */
  open: () => void;
  /** From here on, refreshes go on within the hosted allowance, started full (30 at once, then one every 2 seconds), and are refused past it. */
  bucket: () => void;
  /** One entry per refresh the server has sent so far: "429", "unreachable" or the service's status. */
  calls: () => string[];
  /** One entry per other call the refresh guard must not cause: "user", "logout" or "keys". */
  others: () => string[];
};

const NO_SECURITY_CHECK = { TURNSTILE_SITE_KEY: "", TURNSTILE_SECRET_KEY: "", BOT_CHECK: "" };

const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);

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
 *
 * `signInGate: true` loads the sign-in gate into the server, open at first,
 * and gives the test its controls.
 */
export function startBuiltApp(env: Record<string, string>, options: { stdout?: boolean; signInGate: true }): Promise<BuiltApp & { gate: SignInGate }>;
export function startBuiltApp(env?: Record<string, string>, options?: { stdout?: boolean }): Promise<BuiltApp>;
export async function startBuiltApp(env: Record<string, string> = {}, options: { stdout?: boolean; signInGate?: boolean } = {}): Promise<BuiltApp & { gate?: SignInGate }> {
  const port = await freePort();
  const logDir = mkdtempSync(path.join(tmpdir(), "tuckaway-built-"));
  const log = path.join(logDir, "server.log");
  appendFileSync(log, "");
  const made = madeUpContentKey();
  const gateDir = path.join(logDir, "gate");
  const gated: string[] = [];
  const gateEnv: Record<string, string> = {};
  if (options.signInGate) {
    mkdirSync(gateDir);
    // Before Next.js's own code, so the gate is the fetch Next.js wraps.
    gated.push("--import", pathToFileURL(path.join(ROOT, "tests", "built", "sign-in-gate.mjs")).href);
    gateEnv[GATE_SETTING] = gateDir;
  }
  const child = spawn(process.execPath, [...gated, path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: ROOT,
    // No next main key (USE-142) unless `env` sets one, whatever .env.local holds.
    env: { ...process.env, CONTENT_KEY: made.key, CONTENT_KEY_CHECK: made.check, CONTENT_KEY_NEXT: "", CONTENT_KEY_NEXT_CHECK: "", ...NO_SECURITY_CHECK, ...env, ...gateEnv, NODE_ENV: "production" },
    stdio: ["ignore", options.stdout ? "pipe" : "ignore", "pipe"],
  });
  // Output can still arrive after `stop` has removed the folder: the server
  // is killed, not waited for. Writing it then would throw outside any test.
  let stopped = false;
  const keep = (chunk: Buffer) => {
    if (!stopped) appendFileSync(log, chunk);
  };
  child.stderr?.on("data", (chunk: Buffer) => {
    process.stderr.write(chunk);
    keep(chunk);
  });
  child.stdout?.on("data", keep);
  const stop = () => {
    stopped = true;
    child.kill();
    rmSync(logDir, { recursive: true, force: true });
  };
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitFor(`${base}/sign-in`, child);
    if (options.signInGate && !existsSync(path.join(gateDir, "loaded"))) throw new Error("The sign-in gate did not load in the server");
  } catch (error) {
    stop();
    throw error;
  }
  if (!options.signInGate) return { base, log, stop };
  const mode = path.join(gateDir, "mode");
  const gate: SignInGate = {
    refuse: () => writeFileSync(mode, "refuse"),
    unreachable: () => writeFileSync(mode, "unreachable"),
    open: () => rmSync(mode, { force: true }),
    bucket: () => writeFileSync(mode, `bucket ${randomUUID()}`),
    calls: () => lines(path.join(gateDir, "calls")),
    others: () => lines(path.join(gateDir, "others")),
  };
  return { base, log, stop, gate };
}
