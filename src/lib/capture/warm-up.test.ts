import { beforeEach, describe, expect, it, vi } from "vitest";

// The warm-up's GET on both save paths (USE-172, decision 209). It must read
// nothing it is sent and call nothing: no session check, no request count,
// no save, no worker run. Everything it could call is replaced by a spy that
// fails the test if it is reached. Whether the built app answers it without a
// database call, and leaves it out of the prerendered set, is checked in
// tests/built/warm-up.test.ts.

const reached = vi.fn<(what: string) => void>();
vi.mock("@/lib/capture/handlers", () => ({
  handleCaptureRequest: () => reached("handleCaptureRequest"),
  handleUpload: () => reached("handleUpload"),
}));
vi.mock("@/lib/capture/deps", () => ({
  captureDeps: new Proxy({}, { get: (_target, name) => reached(`captureDeps.${String(name)}`) }),
}));
vi.mock("@/lib/worker/after-reply", () => ({ startRunAfterReply: () => reached("startRunAfterReply") }));

// `connection()` is recorded: without it the build would prerender the reply.
const steps: string[] = [];
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: async () => void steps.push("connection"),
}));

const capture = await import("@/app/api/capture/route");
const upload = await import("@/app/api/capture/upload/route");

beforeEach(() => {
  reached.mockClear();
  steps.length = 0;
});

describe.each([
  ["/api/capture", capture.GET],
  ["/api/capture/upload", upload.GET],
])("a warm-up of %s", (_path, GET) => {
  it("answers 204 with no body, for no cache, after waiting for a real request", async () => {
    const reply = await GET();
    expect(reply.status).toBe(204);
    expect(await reply.text()).toBe("");
    expect(reply.headers.get("cache-control")).toBe("private, no-store");
    expect([...reply.headers.keys()]).toEqual(["cache-control"]);
    expect(steps).toEqual(["connection"]);
  });

  it("is handed no request, so it cannot read a cookie, a header or a body", () => {
    expect(GET.length).toBe(0);
  });

  it("calls nothing: no session check, no count, no save and no worker run", async () => {
    await GET();
    expect(reached).not.toHaveBeenCalled();
  });
});

describe("the save paths", () => {
  it("still save only by POST, and keep their time limits", () => {
    expect(typeof capture.POST).toBe("function");
    expect(typeof upload.POST).toBe("function");
    expect(capture.maxDuration).toBe(120);
    expect(upload.maxDuration).toBe(60);
  });
});
