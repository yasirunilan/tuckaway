import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The secret check itself is covered in `src/lib/worker/auth.test.ts`. These
// tests cover the wiring: the route must run that check before it builds the
// queue or starts a run, for both methods.
const runWorker = vi.hoisted(() => vi.fn());
const createQueue = vi.hoisted(() => vi.fn());

vi.mock("@/lib/worker/run", async (original) => ({
  ...(await original<typeof import("@/lib/worker/run")>()),
  runWorker,
}));
vi.mock("@/lib/worker/queue", () => ({ createQueue }));

import { GET, POST } from "./route";

const SECRET = "s".repeat(40);
const URL = "http://localhost/api/worker/run";
const COUNTS = { status: "ok", claimed: 1, done: 1, retried: 0, failed: 0, stale: 0, released: 0, errors: 0 };

const request = (method: "GET" | "POST", authorization?: string) =>
  new Request(URL, { method, headers: authorization ? { authorization } : {} });

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", SECRET);
  runWorker.mockReset().mockResolvedValue(COUNTS);
  createQueue.mockReset().mockReturnValue({});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each([
  ["GET", GET],
  ["POST", POST],
] as const)("the worker route (%s)", (method, handler) => {
  it.each([
    ["no header", undefined],
    ["a wrong secret", `Bearer ${"x".repeat(40)}`],
    ["a short secret", `Bearer ${SECRET.slice(0, 16)}`],
    ["the secret without the Bearer scheme", SECRET],
    ["the secret with extra characters", `Bearer ${SECRET}x`],
  ])("refuses %s with an empty 401 and starts nothing", async (_name, authorization) => {
    const response = await handler(request(method, authorization));

    expect(response.status).toBe(401);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(createQueue).not.toHaveBeenCalled();
    expect(runWorker).not.toHaveBeenCalled();
  });

  it("refuses the right header when no secret is configured, and starts nothing", async () => {
    vi.stubEnv("CRON_SECRET", "");

    const response = await handler(request(method, "Bearer "));
    const second = await handler(request(method, `Bearer ${SECRET}`));

    expect(response.status).toBe(401);
    expect(second.status).toBe(401);
    expect(runWorker).not.toHaveBeenCalled();
  });

  it("starts one run for the right secret and returns its counts", async () => {
    const response = await handler(request(method, `Bearer ${SECRET}`));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(COUNTS);
    expect(runWorker).toHaveBeenCalledTimes(1);
  });

  it("turns the sweep of unconfirmed uploads on for the right secret, with the same queue (USE-28)", async () => {
    const queue = { name: "the queue" };
    createQueue.mockReturnValue(queue);

    await handler(request(method, `Bearer ${SECRET}`));

    expect(runWorker).toHaveBeenCalledTimes(1);
    expect(runWorker.mock.calls[0][0]).toMatchObject({ queue, cleanups: queue, embedOnly: queue, orphans: queue });
  });

  it("answers 200 with the status in the body when the provider was busy, an expected outcome", async () => {
    const busy = { ...COUNTS, status: "ai_busy", done: 0, retried: 1 };
    runWorker.mockResolvedValue(busy);

    const response = await handler(request(method, `Bearer ${SECRET}`));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(busy);
  });

  it.each(["ai_config", "queue_error"])("answers 500 with the status in the body for %s", async (status) => {
    const failed = { ...COUNTS, status, done: 0 };
    runWorker.mockResolvedValue(failed);

    const response = await handler(request(method, `Bearer ${SECRET}`));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(failed);
  });

  it("answers 500 with a fixed code, and no detail, when the run cannot start", async () => {
    createQueue.mockImplementation(() => {
      throw new Error("SUPABASE_SECRET_KEY must be set: sentinel-detail");
    });

    const response = await handler(request(method, `Bearer ${SECRET}`));
    const body = await response.text();

    expect(response.status).toBe(500);
    expect(JSON.parse(body)).toEqual({ status: "config_error" });
    expect(body).not.toContain("sentinel-detail");
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain("sentinel-detail");
  });
});
