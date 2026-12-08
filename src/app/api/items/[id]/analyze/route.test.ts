import { beforeEach, describe, expect, it, vi } from "vitest";

// The analyze core is replaced: these tests are about what the route does with
// its reply. The database side of analyze is in tests/db/analyze.test.ts.
const handleAnalyze = vi.fn<(request: Request, id: unknown) => Promise<Response>>();
vi.mock("@/lib/items/deps", () => ({ itemDetailDeps: {} }));
vi.mock("@/lib/items/analyze", () => ({ handleAnalyze: (request: Request, id: unknown) => handleAnalyze(request, id) }));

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
  POST(new Request(`http://localhost/api/items/${ID}/analyze`, { method: "POST", body: "{}" }), {
    params: Promise.resolve({ id: ID }),
  } as Parameters<typeof POST>[1]);

beforeEach(() => {
  tasks.length = 0;
  startWorkerRun.mockClear();
  handleAnalyze.mockReset();
});

describe("the analyze route's worker run", () => {
  it("schedules one run for an analyze that queued a job, after the reply, and leaves the reply readable", async () => {
    const reply = Response.json({ result: "queued", owner: "x" }, { status: 200 });
    handleAnalyze.mockResolvedValueOnce(reply);
    const answer = await call();
    expect(answer).toBe(reply);
    expect(await answer.json()).toEqual({ result: "queued", owner: "x" });
    expect(handleAnalyze).toHaveBeenCalledWith(expect.any(Request), ID);
    expect(tasks).toHaveLength(1);
    expect(startWorkerRun).not.toHaveBeenCalled();
    await tasks[0]();
    expect(startWorkerRun).toHaveBeenCalledTimes(1);
  });

  // None queues a job, and the limits count none (threat 33).
  it.each(["already_pending", "ready", "failed"])("schedules no run for an analyze that answers %s", async (result) => {
    const reply = Response.json({ result, owner: "x" }, { status: 200 });
    handleAnalyze.mockResolvedValueOnce(reply);
    const answer = await call();
    expect(answer).toBe(reply);
    expect(await answer.json()).toEqual({ result, owner: "x" });
    expect(tasks).toHaveLength(0);
  });

  it.each([
    ["a body that is not JSON", () => new Response("queued", { status: 200 })],
    ["a 201 that says queued", () => Response.json({ result: "queued" }, { status: 201 })],
  ])("schedules no run for %s", async (_what, make) => {
    const reply = make();
    handleAnalyze.mockResolvedValueOnce(reply);
    expect(await call()).toBe(reply);
    expect(tasks).toHaveLength(0);
  });

  // 404 is also the answer for another account's item.
  it.each([401, 403, 404, 409, 429, 500])("schedules no run for a refused analyze (%i)", async (status) => {
    handleAnalyze.mockResolvedValueOnce(new Response(null, { status }));
    expect((await call()).status).toBe(status);
    expect(tasks).toHaveLength(0);
  });

  it("keeps the reply when the run fails", async () => {
    const reply = Response.json({ result: "queued" }, { status: 200 });
    handleAnalyze.mockResolvedValueOnce(reply);
    startWorkerRun.mockRejectedValueOnce(new Error("boom"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    const answer = await call();
    await expect(tasks[0]()).resolves.toBeUndefined();
    expect(answer).toBe(reply);
  });
});
