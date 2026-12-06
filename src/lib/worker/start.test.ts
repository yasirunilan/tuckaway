import { afterEach, describe, expect, it, vi } from "vitest";

import { startWorkerRun } from "./start";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("startWorkerRun", () => {
  it("answers config_error without throwing when the database settings are missing, and logs a fixed line", async () => {
    vi.stubEnv("SUPABASE_SECRET_KEY", "");
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    await expect(startWorkerRun()).resolves.toEqual({ status: "config_error" });
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ source: "worker", event: "run_finished", outcome: "config_error" }]);
  });

  it("answers config_error for a worker setting it cannot read", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("SUPABASE_SECRET_KEY", "not-a-real-key");
    vi.stubEnv("WORKER_RUN_CONCURRENCY", "lots");
    vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(startWorkerRun()).resolves.toEqual({ status: "config_error" });
  });
});
