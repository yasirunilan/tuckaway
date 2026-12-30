import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { serverReaperCommand } from "./built/start-app";

// What the built-app tests' reaper may stop and remove (USE-196). Its shell
// script is run for real, on processes and folders made here.
// ./built/start-app.test.ts runs it on the built app.

const RUN_MS = 15_000;
// No process has this number, so the reaper goes straight on.
const GONE = 2_147_483_647;

function run(folder: string, watched: number, server: number | string, temp: string) {
  const { file, args, env } = serverReaperCommand(folder, watched, 0, temp);
  return spawnSync(file, [...args.slice(0, -1), String(server)], { env, timeout: RUN_MS }).status;
}

describe("the reaper of a built app's server", { timeout: 2 * RUN_MS }, () => {
  let temp = "";
  let folder = "";
  let server: ChildProcess;
  let ended: Promise<unknown>;

  /** A process that says it is ready, and then does nothing. */
  async function startProcess(script: string): Promise<number> {
    server = spawn(process.execPath, ["-e", `${script}; process.stdout.write("ready"); setInterval(() => {}, 1000)`], { stdio: ["ignore", "pipe", "ignore"] });
    ended = new Promise((resolve) => server.once("exit", resolve));
    await new Promise((resolve) => server.stdout!.once("data", resolve));
    return server.pid!;
  }

  /**
   * What ended the process, given one more signal now: SIGTERM if it was still
   * running. Node learns of a child's end only after `run` returns, so until
   * then a killed one still looks alive.
   */
  async function endedBy(): Promise<NodeJS.Signals | null> {
    server.kill("SIGTERM");
    await ended;
    return server.signalCode;
  }

  beforeEach(() => {
    temp = mkdtempSync(path.join(path.resolve(tmpdir()), "tuckaway-reaper-test-"));
    folder = mkdtempSync(path.join(temp, "tuckaway-built-"));
    writeFileSync(path.join(folder, "server.log"), "a line\n");
  });
  afterEach(async () => {
    server?.kill("SIGKILL");
    await ended;
    rmSync(temp, { recursive: true, force: true });
  });

  it("kills the server and removes its folder, and no other, once the test process has gone", async () => {
    const other = mkdtempSync(path.join(temp, "tuckaway-built-"));
    const pid = await startProcess(`process.title = "next-server (v0.0.0)"`);
    expect(run(folder, GONE, pid, temp)).toBe(0);
    await ended;
    expect(server.signalCode).toBe("SIGKILL");
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(other)).toBe(true);
  });

  it("leaves a process that isn't Next.js alone, should it have the server's number by then", async () => {
    const pid = await startProcess("0");
    expect(run(folder, GONE, pid, temp)).toBe(0);
    expect(existsSync(folder)).toBe(false);
    expect(await endedBy()).toBe("SIGTERM");
  });

  it("ends by itself, and kills nothing, once the folder is gone, as after `stop`", async () => {
    const pid = await startProcess(`process.title = "next-server (v0.0.0)"`);
    rmSync(folder, { recursive: true });
    expect(run(folder, process.pid, pid, temp)).toBe(0);
    expect(await endedBy()).toBe("SIGTERM");
  });

  // Watched below is the test process, which is running, and no such folder
  // exists: should the check ever let one of these through, the reaper ends
  // with status 0, and still acts on none.
  const TEMP = "/nowhere/temp";
  it.each([
    ["an empty folder", ""],
    ["the root", "/"],
    ["the temporary folder itself", TEMP],
    ["the prefix without mkdtemp's six characters", `${TEMP}/tuckaway-built-`],
    ["five characters", `${TEMP}/tuckaway-built-abc12`],
    ["seven characters", `${TEMP}/tuckaway-built-abc1234`],
    ["six characters that climb out of the folder", `${TEMP}/tuckaway-built-a/../x`],
    ["a pattern", `${TEMP}/tuckaway-built-abc12*`],
    ["another name", `${TEMP}/tuckaway-cache-abc123`],
    ["a folder further down", `${TEMP}/x/tuckaway-built-abc123`],
    ["a folder beside the temporary one", `${TEMP}x/tuckaway-built-abc123`],
    ["a folder elsewhere", "/elsewhere/tuckaway-built-abc123"],
  ])("refuses %s, with status 2", (_, refused) => {
    expect(run(refused, process.pid, GONE, TEMP)).toBe(2);
  });

  it.each([
    ["empty", ""],
    ["relative", "temp"],
  ])("refuses a temporary folder that is %s", (_, refused) => {
    expect(run(`${refused}/tuckaway-built-abc123`, process.pid, GONE, refused)).toBe(2);
  });

  // To `kill`, 0 and a number below it are whole groups of processes, and 1 is the computer's first.
  it.each(["", "0", "1", "-1", "-20", "007", "12x", "12 13", "NaN"])("refuses the process number '%s', with status 2", (number) => {
    expect(run(`${TEMP}/tuckaway-built-abc123`, process.pid, number, TEMP)).toBe(2);
  });

  it("takes a folder and a process number of the right form", () => {
    expect(run(`${TEMP}/tuckaway-built-Ab3dE9`, process.pid, GONE, TEMP)).toBe(0);
  });

  it("is given none of the run's settings", () => {
    const { env } = serverReaperCommand(folder, 1, 2, temp, { NODE_ENV: "test", PATH: "/bin", CONTENT_KEY: "made-up" });
    expect(env).toEqual({ NODE_ENV: "test", PATH: "/bin", LOG_FOLDER: folder, TEMP_FOLDER: temp });
  });
});
