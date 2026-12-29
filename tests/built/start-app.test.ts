import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, it } from "vitest";

// A run of the built-app tests leaves no app server and no log folder behind,
// however it ends (USE-196). The run here is a process of its own that starts
// the built app as every file in this folder does, with a temporary folder of
// this test's own, so that no other run's folders are in it.

const RUN = `
const { startBuiltApp } = await import(process.env.START_APP);
const app = await startBuiltApp();
process.once("message", () => { app.stop(); process.disconnect(); });
process.send({ base: app.base, folder: app.log.replace(/\\/server\\.log$/, "") });`;

type Run = { child: ChildProcess; pid: number; base: string; folder: string; server: number; ended: Promise<number | null> };

let temp = "";
let runs: Run[] = [];

beforeEach(() => {
  temp = mkdtempSync(path.join(path.resolve(tmpdir()), "tuckaway-start-app-test-"));
  runs = [];
});
afterEach(() => {
  for (const { child, server } of runs) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    if (isApp(server)) process.kill(server, "SIGKILL");
  }
  rmSync(temp, { recursive: true, force: true });
});

const listed = () =>
  spawnSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8", timeout: 5_000 })
    .stdout.split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((found) => found !== null)
    .map(([, pid, parent, command]) => ({ pid: Number(pid), parent: Number(parent), command }));
/** Next.js names its process next-server. */
const isApp = (pid: number) => listed().some((one) => one.pid === pid && one.command.startsWith("next-server"));
/** The shells that watch over `run`'s server. */
const watchers = (run: Run) => listed().filter((one) => one.command.includes(`tuckaway-server-reaper ${run.pid} ${run.server}`)).length;

/** A run with its app started, in a process group of its own, as a terminal gives each command. */
async function start(): Promise<Run> {
  const child = spawn(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--input-type=module", "--eval", RUN], {
    detached: true,
    env: { ...process.env, TMPDIR: temp, START_APP: pathToFileURL(path.join(process.cwd(), "tests", "built", "start-app.ts")).href },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
  const said = await Promise.race([new Promise<{ base: string; folder: string }>((resolve) => child.once("message", (message) => resolve(message as { base: string; folder: string }))), ended]);
  if (said === null || typeof said === "number") throw new Error(`The run ended with ${said} before its app answered.`);
  const pid = child.pid!;
  const server = listed().find((one) => one.parent === pid && one.command.startsWith("next-server"));
  if (!server) throw new Error("The run has no app server.");
  const run = { child, pid, ...said, server: server.pid, ended };
  runs.push(run);
  expect(path.dirname(run.folder)).toBe(temp);
  expect(existsSync(run.folder)).toBe(true);
  expect(watchers(run)).toBe(1);
  return run;
}

/** Within a few seconds of its end, nothing of `run` is left. */
async function expectNothingLeft(run: Run) {
  const left = () => ({ folder: existsSync(run.folder), server: isApp(run.server), watchers: watchers(run) });
  for (const until = Date.now() + 8_000; Date.now() < until && Object.values(left()).some(Boolean); ) await new Promise((resolve) => setTimeout(resolve, 200));
  expect(left()).toEqual({ folder: false, server: false, watchers: 0 });
}

it("leaves nothing after a run that ends normally", async () => {
  const run = await start();
  run.child.send("stop");
  expect(await run.ended).toBe(0);
  await expectNothingLeft(run);
  expect(readdirSync(temp)).toEqual([]);
});

it("leaves nothing after Ctrl-C", async () => {
  const run = await start();
  // To every process of the group, as a terminal sends it.
  process.kill(-run.pid, "SIGINT");
  await run.ended;
  await expectNothingLeft(run);
  expect(readdirSync(temp)).toEqual([]);
});

it("leaves nothing after a SIGKILL of the test process alone, and another run keeps its own", async () => {
  const [run, other] = [await start(), await start()];
  run.child.kill("SIGKILL");
  await run.ended;
  // The server outlives it, until the run's watcher stops it.
  await expectNothingLeft(run);

  expect(existsSync(path.join(other.folder, "server.log"))).toBe(true);
  expect((await fetch(`${other.base}/sign-in`)).status).toBe(200);
  expect(watchers(other)).toBe(1);
  other.child.send("stop");
  expect(await other.ended).toBe(0);
  await expectNothingLeft(other);
  expect(readdirSync(temp)).toEqual([]);
});
