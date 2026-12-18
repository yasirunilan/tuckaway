import { afterEach, describe, expect, it, vi } from "vitest";

const runWorker = vi.hoisted(() => vi.fn());
vi.mock("./run", async (original) => ({ ...(await original<typeof import("./run")>()), runWorker }));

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

  describe("the sweep of unconfirmed uploads (USE-28)", () => {
    const start = async (options?: Parameters<typeof startWorkerRun>[0]) => {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:1");
      vi.stubEnv("SUPABASE_SECRET_KEY", "not-a-real-key");
      runWorker.mockReset().mockResolvedValue({ status: "ok" });
      await startWorkerRun(options);
      expect(runWorker).toHaveBeenCalledTimes(1);
      return runWorker.mock.calls[0][0] as Record<string, unknown>;
    };

    it("is given to the run only when asked for", async () => {
      const deps = await start({ sweepOrphans: true });
      expect(deps.orphans).toBeDefined();
      expect(deps.orphans).toBe(deps.queue);
      // USE-106: unclaimed sign-ups are removed on the same scheduled runs only.
      expect(deps.signUps).toBe(deps.queue);
      // USE-108: the capacity check too, with the deployment's settings.
      const capacity = deps.capacity as { queue: unknown; settings: unknown; ping: unknown };
      expect(capacity.queue).toBe(deps.queue);
      expect(capacity.settings).toEqual({ share: 80, ping: "unset" });
      expect(typeof capacity.ping).toBe("function");
      // USE-142: account keys move to the next main key on the same scheduled runs only.
      expect(deps.rewrap).toBe(deps.queue);
    });

    it("reads the capacity settings without failing the run when they are wrong (USE-108)", async () => {
      vi.stubEnv("CAPACITY_SHARE", "eighty");
      vi.stubEnv("CAPACITY_PING_URL", "http://hc-ping.example.com/abc");
      const deps = await start({ sweepOrphans: true });
      expect((deps.capacity as { settings: unknown }).settings).toEqual({ share: "wrong", ping: "wrong" });
    });

    it.each([
      ["no options", undefined],
      ["empty options", {}],
      ["sweepOrphans false", { sweepOrphans: false }],
    ])("is left out with %s, while the clean-up and embed-only lanes stay on", async (_name, options) => {
      const deps = await start(options);
      expect(deps.orphans).toBeUndefined();
      expect(deps.signUps).toBeUndefined();
      expect(deps.capacity).toBeUndefined();
      expect(deps.rewrap).toBeUndefined();
      expect(deps.cleanups).toBe(deps.queue);
      expect(deps.embedOnly).toBe(deps.queue);
    });
  });
});
