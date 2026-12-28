import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { otherWorkMessage, skipNote } from "./db/stack-lock";
import type { ReportedRun } from "./stack-runner-check/reporter";
import { COUNTS, OTHER_WORK } from "./stack-runner-check/stack-lock";

// tests/stack-runner.ts skips the later files of a run that run alone once
// one of them stopped for other accounts' work (USE-68). It leans on vitest's
// internals: that onBeforeRunSuite comes for the file before any of its
// hooks, that vitest gives every runner an onTaskUpdate that reaches the
// reporters, and that reporters show a skipped test's `note`. These checks
// fail if the database projects stop naming the runner or if a vitest
// update breaks what it leans on (USE-71). The check runs the real
// tests/stack-setup.ts, so they also fail if that file stops recording the
// stop, or stops failing the file that found other accounts' work (USE-78).

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const RUNNER = "tests/stack-runner.ts";
const SETUP = "tests/stack-setup.ts";

type Project = { test: { name: string; runner?: string; globalSetup?: string[]; setupFiles?: string[] } };

async function configOf(file: string) {
  // A path in a variable: the type check would not take a ".mts" import.
  const url = new URL(file, import.meta.url).href;
  return ((await import(url)) as { default: { test: { projects?: Project[]; runner?: string; setupFiles?: string[] } } }).default.test;
}

describe("the projects that run against the stack", () => {
  // `live` (USE-42) seeds the stack like `db` and is run by hand only.
  it.each(["db", "built", "live"])("%s runs its files with the stack runner, the run's folder and the lock", async (name) => {
    const projects = (await configOf("../vitest.config.mts")).projects ?? [];
    const project = projects.find((each) => each.test.name === name);
    expect(project?.test.runner).toBe(RUNNER);
    expect(project?.test.globalSetup).toContain("tests/db/global-setup.ts");
    expect(project?.test.setupFiles).toContain(SETUP);
  });

  it("are the only projects with a runner of their own", async () => {
    const projects = (await configOf("../vitest.config.mts")).projects ?? [];
    expect(projects.filter((each) => each.test.runner).map((each) => each.test.name)).toEqual(["db", "built", "live"]);
  });

  it("use the runner and the setup that the check below runs", async () => {
    const check = await configOf("./stack-runner-check/vitest.config.mts");
    expect(check.runner).toBe(RUNNER);
    // The real setup, not a copy of its stop decision (USE-78).
    expect(check.setupFiles).toEqual([SETUP]);
  });
});

/**
 * Run tests/stack-runner-check/ in a vitest of its own, with other accounts'
 * work on the stack when it starts. Returns what its reporter heard of each
 * run, and what it wrote to stdout.
 */
async function check(mode: "run" | "watch", more: Record<string, string> = {}): Promise<{ runs: ReportedRun[]; stdout: string }> {
  const folder = mkdtempSync(path.join(tmpdir(), "tuckaway-runner-check-"));
  try {
    writeFileSync(path.join(folder, OTHER_WORK), "");
    // This file's own vitest leaves word for its workers in the environment.
    const env: NodeJS.ProcessEnv = { ...process.env, STACK_RUNNER_CHECK: folder };
    for (const key of Object.keys(env)) if (key.startsWith("VITEST")) delete env[key];
    // Only CI's built-app jobs name a part; a run here names one only when asked.
    delete env.BUILT_PART;
    Object.assign(env, more);
    const { stdout } = await promisify(execFile)(process.execPath, ["tests/stack-runner-check/run.mjs", mode], {
      cwd: ROOT,
      env,
      timeout: 90_000,
    });
    const runs = readFileSync(path.join(folder, "runs.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as ReportedRun);
    return { runs, stdout };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const STOPPED = { file: "tests/stack-runner-check/1-stops.test.ts", ...COUNTS };
const NOTE = skipNote(STOPPED);
const LATER = ["a test at the top", "a block > a test in it", "a block > a block in it > a test in that"];

/** The first run: the first file stops, the later file that runs alone is skipped, the shared file runs. */
function expectStopped({ files, marks }: ReportedRun) {
  expect(files.map(({ file, state }) => [file, state])).toEqual([
    ["1-stops.test.ts", "failed"],
    ["2-alone.test.ts", "skipped"],
    ["3-shared.test.ts", "passed"],
  ]);
  expect(files[0].errors).toEqual([otherWorkMessage(STOPPED)]);
  // Every test of the later file, in its blocks too, skipped with the reason.
  expect(files[1].tests).toEqual(LATER.map((name) => ({ name, state: "skipped", note: NOTE })));
  // Neither the setup's hook nor the file's own ran in the skipped file.
  expect(marks).toEqual(["hooks-ran 1-stops.test.ts", "hooks-ran 3-shared.test.ts"]);
}

describe("a run with the stack runner, in a vitest of its own", () => {
  it("skips the later files that run alone, once one stopped for other accounts' work, before any of their hooks", async () => {
    const { runs, stdout } = await check("run");
    expect(runs).toHaveLength(1);
    expectStopped(runs[0]);
    expect(stdout).toContain(`tests/stack-runner-check/2-alone.test.ts ${NOTE}\n`);
    expect(stdout).not.toContain(" starts, in part ");
  }, 120_000);

  // CI's built-app jobs name their part in BUILT_PART, and their logs show
  // when each file starts, beside the order the sequencer printed (USE-345):
  // GitHub stamps each line with its time.
  it("says when each file starts, in a run that names a part in BUILT_PART", async () => {
    const { runs, stdout } = await check("run", { BUILT_PART: "1/1" });
    expectStopped(runs[0]);
    const starts = [...stdout.matchAll(/^(tests\/stack-runner-check\/[\w-]+\.test\.ts) starts, in part 1\/1$/gm)];
    expect(starts.map(([, file]) => file)).toEqual(["1-stops.test.ts", "2-alone.test.ts", "3-shared.test.ts"].map((file) => `tests/stack-runner-check/${file}`));
  }, 120_000);

  it("in watch mode, starts each re-run without the stop an earlier run recorded", async () => {
    const { runs } = await check("watch");
    expect(runs).toHaveLength(2);
    expectStopped(runs[0]);
    // The work is gone: every file and test runs, the hooks too.
    expect(runs[1].files.map(({ file, state }) => [file, state])).toEqual([
      ["1-stops.test.ts", "passed"],
      ["2-alone.test.ts", "passed"],
      ["3-shared.test.ts", "passed"],
    ]);
    expect(runs[1].files.flatMap(({ tests }) => tests.map(({ state }) => state))).toEqual(Array(5).fill("passed"));
    expect(runs[1].marks).toEqual([
      "hooks-ran 1-stops.test.ts",
      "hooks-ran 2-alone.test.ts",
      "hooks-ran 3-shared.test.ts",
      "own-hook-ran 2-alone.test.ts",
    ]);
  }, 120_000);
});
