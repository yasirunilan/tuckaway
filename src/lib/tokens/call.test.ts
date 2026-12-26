import { describe, expect, it, vi } from "vitest";

import { SESSION_BUSY, sessionBusyActionResponse, sessionBusyResponse } from "@/lib/auth/session-busy";

import { callServer, explainFailure } from "./call";

const OWNER = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const answering = (status: number) => vi.fn(async () => new Response(null, { status }));

describe("explainFailure", () => {
  it("asks the session check for the page's own account", async () => {
    const fetcher = answering(401);
    await explainFailure(fetcher, OWNER);
    expect(fetcher).toHaveBeenCalledWith("/api/session", expect.objectContaining({ headers: expect.objectContaining({ "x-tuckaway-account": OWNER }), cache: "no-store" }));
  });

  it("says signed out for 401, account changed for 409, and failed otherwise", async () => {
    expect(await explainFailure(answering(401), OWNER)).toBe("signed_out");
    expect(await explainFailure(answering(409), OWNER)).toBe("account_changed");
    expect(await explainFailure(answering(204), OWNER)).toBe("failed");
    expect(await explainFailure(answering(500), OWNER)).toBe("failed");
    expect(await explainFailure(async () => Promise.reject(new TypeError("offline")), OWNER)).toBe("failed");
  });

  // USE-226: the session check's own busy answer, and a plain 503 that is not it.
  it("says session_busy when the session check meets busy, and failed for any other 503", async () => {
    expect(await explainFailure(async () => sessionBusyResponse(), OWNER)).toBe("session_busy");
    expect(await explainFailure(async () => Response.json({ error: "unavailable" }, { status: 503 }), OWNER)).toBe("failed");
    expect(await explainFailure(answering(503), OWNER)).toBe("failed");
  });
});

describe("callServer", () => {
  it("passes a reply through without asking anything", async () => {
    const fetcher = answering(401);
    expect(await callServer(async () => ({ ok: false, error: "too_many_tokens" }), fetcher, OWNER)).toEqual({ ok: false, error: "too_many_tokens" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  // The sign-in gate redirects a signed-out call to the sign-in page, and the call throws.
  it("turns a call that threw into the reason the session check gives", async () => {
    const thrown = async () => Promise.reject(new Error("An unexpected response was received from the server."));
    expect(await callServer(thrown, answering(401), OWNER)).toEqual({ ok: false, error: "signed_out" });
    expect(await callServer(thrown, answering(204), OWNER)).toEqual({ ok: false, error: "failed" });
  });
});

// USE-226: while busy the proxy answers a server action with
// `sessionBusyActionResponse()`, and Next.js's action client rejects the call
// with an Error whose message is its body.
describe("callServer while Tuckaway is busy", () => {
  it("says session_busy for the busy answer, without asking the session check", async () => {
    const fetcher = answering(204);
    const body = await sessionBusyActionResponse().text();
    expect(await callServer(async () => Promise.reject(new Error(body)), fetcher, OWNER)).toEqual({ ok: false, error: SESSION_BUSY });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("asks the session check for any other failure, as before, and says failed for a plain 503", async () => {
    const fetcher = answering(204);
    expect(await callServer(async () => Promise.reject(new Error("An unexpected response was received from the server.")), fetcher, OWNER)).toEqual({ ok: false, error: "failed" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
