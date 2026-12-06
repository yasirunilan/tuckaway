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

describe("the after-reply module", () => {
  it("loads no worker code before the reply: its only value imports are next/server and the logger", () => {
    const code = readFileSync(fileURLToPath(new URL("./after-reply.ts", import.meta.url)), "utf8");
    const valueImports = [...code.matchAll(/^import (?!type )[^;]* from "([^"]+)";$/gm)].map((match) => match[1]);
    expect(valueImports).toEqual(["next/server", "./log"]);
  });
});
