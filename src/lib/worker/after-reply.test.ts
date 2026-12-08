import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { startRunAfterReply } from "./after-reply";
import type { LogFields } from "./log";

function setup() {
  const tasks: (() => Promise<void>)[] = [];
  const lines: LogFields[] = [];
  const startWorkerRun = vi.fn(async () => ({ status: "config_error" as const }));
  return {
    tasks,
    lines,
    startWorkerRun,
    options: {
      schedule: (task: () => Promise<void>) => void tasks.push(task),
      load: vi.fn(async () => ({ startWorkerRun })),
      log: (fields: LogFields) => void lines.push(fields),
    },
  };
}

describe("startRunAfterReply", () => {
  it("schedules exactly one task and starts nothing until it runs", () => {
    const { tasks, startWorkerRun, options } = setup();
    startRunAfterReply(options);
    expect(tasks).toHaveLength(1);
    expect(options.load).not.toHaveBeenCalled();
    expect(startWorkerRun).not.toHaveBeenCalled();
  });

  it("loads the worker and starts one run when the task runs", async () => {
    const { tasks, startWorkerRun, options, lines } = setup();
    startRunAfterReply(options);
    await tasks[0]();
    expect(startWorkerRun).toHaveBeenCalledTimes(1);
    expect(lines).toEqual([]);
  });

  it("starts a run that does not sweep unconfirmed uploads: only the worker route does (USE-28)", async () => {
    const { tasks, startWorkerRun, options } = setup();
    startRunAfterReply(options);
    await tasks[0]();
    // No options at all, so `sweepOrphans` is never set.
    expect(startWorkerRun.mock.calls[0]).toEqual([]);
  });

  it("swallows a worker that cannot be loaded and logs only a fixed code", async () => {
    const { tasks, lines, options } = setup();
    options.load.mockRejectedValueOnce(new Error("secret https://example.com/private"));
    startRunAfterReply(options);
    await expect(tasks[0]()).resolves.toBeUndefined();
    expect(lines).toEqual([{ event: "run_finished", outcome: "config_error" }]);
  });

  it("does not throw, and logs nothing, when it is called outside a request", () => {
    const { lines, options } = setup();
    const schedule = () => {
      throw new Error("`after` was called outside a request scope.");
    };
    expect(() => startRunAfterReply({ ...options, schedule })).not.toThrow();
    expect(lines).toEqual([]);
  });

  it("does not throw with Next.js's own after outside a request", () => {
    const lines: LogFields[] = [];
    expect(() => startRunAfterReply({ log: (fields) => void lines.push(fields) })).not.toThrow();
    expect(lines).toEqual([]);
  });
});

type ModuleLinks = { value: string[]; typeOnly: string[]; sideEffect: string[]; reExport: string[]; dynamic: string[]; require: number };

/** Every way a source file can load another module, after its comments are removed. */
function linksOf(source: string): ModuleLinks {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const all = (pattern: RegExp, group = 1) => [...code.matchAll(pattern)].map((match) => match[group]);
  return {
    value: all(/\bimport\s+(?!type\s)[^"'();]*?\bfrom\s*["']([^"']+)["']/g),
    typeOnly: all(/\bimport\s+type\s[^"'();]*?\bfrom\s*["']([^"']+)["']/g),
    sideEffect: all(/\bimport\s*["']([^"']+)["']/g),
    reExport: all(/\bexport\s[^"'();]*?\bfrom\s*["']([^"']+)["']/g),
    dynamic: all(/\bimport\s*\(\s*([^)]*?)\s*\)/g),
    require: (code.match(/\brequire\s*[(.]/g) ?? []).length,
  };
}

describe("the after-reply module", () => {
  it("loads no worker code before the reply: the logger and next/server up front, and the worker only on demand", () => {
    const links = linksOf(readFileSync(fileURLToPath(new URL("./after-reply.ts", import.meta.url)), "utf8"));
    expect(links).toEqual({
      value: ["next/server", "./log"],
      typeOnly: ["./start"],
      sideEffect: [],
      reExport: [],
      dynamic: ['"./start"'],
      require: 0,
    });
  });

  it.each([
    ["a side-effect import", 'import "./start";', "sideEffect"],
    ["a side-effect import in single quotes", "import './queue';", "sideEffect"],
    ["a re-export", 'export { startWorkerRun } from "./start";', "reExport"],
    ["a re-export of everything", 'export * from "./run";', "reExport"],
    ["a value import over several lines", 'import {\n  startWorkerRun,\n} from "./start";', "value"],
    ["a dynamic import of another module", 'const x = () => import("@/lib/ai/adapter");', "dynamic"],
    ["a require", 'const x = require("./start");', "require"],
  ] as const)("would notice %s", (_what, line, kind) => {
    const links = linksOf(line);
    const found = links[kind];
    expect(typeof found === "number" ? found : found.length).toBe(1);
  });
});
