import { beforeEach, describe, expect, it, vi } from "vitest";

// The retry core is replaced: these tests are about what the route does with
// its reply. The database side of retry is in tests/db/retry.test.ts.
const handleRetry = vi.fn<(request: Request, id: unknown) => Promise<Response>>();
vi.mock("@/lib/items/deps", () => ({ itemDetailDeps: {} }));
vi.mock("@/lib/items/retry", () => ({ handleRetry: (request: Request, id: unknown) => handleRetry(request, id) }));

const tasks: (() => Promise<void>)[] = [];
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => void tasks.push(task),
}));

const startWorkerRun = vi.fn(async () => ({ status: "config_error" as const }));
vi.mock("@/lib/worker/start", () => ({ startWorkerRun: () => startWorkerRun() }));

const { POST } = await import("./route");

const ID = "0b0e7a52-6c1f-4c56-9a53-0d6f5a7f3c11";
const call = () =>
  POST(new Request(`http://localhost/api/items/${ID}/retry`, { method: "POST", body: "{}" }), {
    params: Promise.resolve({ id: ID }),
  } as Parameters<typeof POST>[1]);

beforeEach(() => {
  tasks.length = 0;
  startWorkerRun.mockClear();
  handleRetry.mockReset();
});

describe("the retry route's worker run", () => {
  it("schedules one run for an accepted retry, after the reply", async () => {
    const reply = Response.json({ result: "queued" }, { status: 200 });
    handleRetry.mockResolvedValueOnce(reply);
    expect(await call()).toBe(reply);
    expect(handleRetry).toHaveBeenCalledWith(expect.any(Request), ID);
    expect(tasks).toHaveLength(1);
    expect(startWorkerRun).not.toHaveBeenCalled();
    await tasks[0]();
    expect(startWorkerRun).toHaveBeenCalledTimes(1);
  });

  // 404 is also the answer for another account's item.
  it.each([401, 403, 404, 409, 429, 500])("schedules no run for a refused retry (%i)", async (status) => {
    handleRetry.mockResolvedValueOnce(new Response(null, { status }));
    expect((await call()).status).toBe(status);
    expect(tasks).toHaveLength(0);
  });

  it("keeps the reply when the run fails", async () => {
    const reply = Response.json({ result: "queued" }, { status: 200 });
    handleRetry.mockResolvedValueOnce(reply);
    startWorkerRun.mockRejectedValueOnce(new Error("boom"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    const answer = await call();
    await expect(tasks[0]()).resolves.toBeUndefined();
    expect(answer).toBe(reply);
  });
});
