import { beforeEach, describe, expect, it, vi } from "vitest";

// The capture core is replaced: these tests are about what the route does
// with the core's reply, not about capture itself. Its dependencies are
// loaded but never called.
const handleCapture = vi.fn<(request: Request) => Promise<Response>>();
vi.mock("@/lib/capture/handlers", () => ({ handleCapture: (request: Request) => handleCapture(request) }));

// `after` is recorded instead of run, so the order of reply and run can be checked.
const tasks: (() => Promise<void>)[] = [];
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (task: () => Promise<void>) => void tasks.push(task),
}));

const startWorkerRun = vi.fn(async () => ({ status: "config_error" as const }));
vi.mock("@/lib/worker/start", () => ({ startWorkerRun: () => startWorkerRun() }));

const { POST } = await import("./route");

const request = () => new Request("http://localhost/api/capture", { method: "POST", body: "{}" });

beforeEach(() => {
  tasks.length = 0;
  startWorkerRun.mockClear();
  handleCapture.mockReset();
});

describe("the capture route's worker run", () => {
  it("schedules exactly one run for a new item, and starts it only after the reply", async () => {
    const reply = Response.json({ id: "x" }, { status: 201 });
    handleCapture.mockResolvedValueOnce(reply);
    const answer = await POST(request());
    expect(answer).toBe(reply);
    expect(tasks).toHaveLength(1);
    // The reply is in hand and no run has started yet.
    expect(startWorkerRun).not.toHaveBeenCalled();
    await tasks[0]();
    expect(startWorkerRun).toHaveBeenCalledTimes(1);
  });

  // 200 is a repeat of a save that already succeeded. 401 covers a signed-out
  // caller and a revoked or unknown token; 429 a token over its daily cap.
  it.each([200, 400, 401, 403, 413, 415, 429, 500])("schedules no run for %i", async (status) => {
    handleCapture.mockResolvedValueOnce(new Response(null, { status }));
    const answer = await POST(request());
    expect(answer.status).toBe(status);
    expect(tasks).toHaveLength(0);
  });

  it("keeps the reply when the run fails", async () => {
    const reply = Response.json({ id: "x" }, { status: 201 });
    handleCapture.mockResolvedValueOnce(reply);
    startWorkerRun.mockRejectedValueOnce(new Error("boom"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    const answer = await POST(request());
    await expect(tasks[0]()).resolves.toBeUndefined();
    expect(answer).toBe(reply);
    expect(answer.status).toBe(201);
    expect(await answer.json()).toEqual({ id: "x" });
  });
});
