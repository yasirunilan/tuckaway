import { describe, expect, it, vi } from "vitest";

import { UNAUTHORIZED_BODY } from "./routes";
import { isSessionEnded, PROBE_TIMEOUT_MS, sessionEnded, sessionIsLive, signedOutIfEnded, type ProbeClient } from "./session-ended";

// The answer PostgREST gives when guard.check_request refuses an ended session.
const ENDED = { code: "session_ended", message: "This session has ended. Sign in again.", details: null, hint: null };

function client(answer: { data: unknown; error: unknown } | Error): ProbeClient & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    rpc: async (name) => {
      asked.push(name);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

describe("isSessionEnded", () => {
  it("recognises the pre-request's refusal and nothing else", () => {
    expect(isSessionEnded(ENDED)).toBe(true);
    for (const other of [null, undefined, "session_ended", { code: "PGRST301" }, { code: "42501" }, { message: "session_ended" }, { code: ["session_ended"] }, new Error("session_ended")]) {
      expect(isSessionEnded(other), String(other)).toBe(false);
    }
  });
});

describe("sessionIsLive", () => {
  it("asks the probe function and nothing else", async () => {
    const probe = client({ data: true, error: null });
    expect(await sessionIsLive(probe)).toBe(true);
    expect(probe.asked).toEqual(["session_is_live"]);
  });

  it("is false when the rule says so, or when the pre-request refused the probe itself", async () => {
    expect(await sessionIsLive(client({ data: false, error: null }))).toBe(false);
    expect(await sessionIsLive(client({ data: null, error: ENDED }))).toBe(false);
  });

  // Only a clean answer counts: an outage must not sign everyone out, and a
  // strange answer must not let a session through as live.
  it("is null on no usable answer, and never throws", async () => {
    for (const answer of [
      { data: null, error: { code: "PGRST000", message: "down" } },
      { data: null, error: { code: "42501", message: "permission denied" } },
      { data: "true", error: null },
      { data: 1, error: null },
      { data: null, error: null },
    ]) {
      expect(await sessionIsLive(client(answer))).toBeNull();
    }
    expect(await sessionIsLive(client(new TypeError("fetch failed")))).toBeNull();
  });

  it("gives up on a database that never answers: null within the timeout, with the call aborted", async () => {
    let signal: AbortSignal | undefined;
    const never = new Promise<never>(() => {});
    const hanging: ProbeClient = { rpc: () => Object.assign(never, { abortSignal: (given: AbortSignal) => ((signal = given), never) }) };
    const started = Date.now();
    expect(await sessionIsLive(hanging, 50)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(signal?.aborted).toBe(true);
    // A client that cannot abort is still waited out.
    expect(await sessionIsLive({ rpc: () => never }, 50)).toBeNull();
    expect(await sessionEnded(hanging)).toBe(false);
  });

  it("waits about a second and a half at most by default", () => {
    expect(PROBE_TIMEOUT_MS).toBe(1_500);
  });

  it("sessionEnded is true only for a definite end", async () => {
    expect(await sessionEnded(client({ data: false, error: null }))).toBe(true);
    expect(await sessionEnded(client({ data: true, error: null }))).toBe(false);
    expect(await sessionEnded(client({ data: null, error: { code: "PGRST000" } }))).toBe(false);
  });
});

describe("signedOutIfEnded", () => {
  const serverError = () => Response.json({ error: "server_error", message: "Try again." }, { status: 500 });

  it("turns a server error into the signed-out reply when the session has ended", async () => {
    const reply = await signedOutIfEnded(serverError(), async () => true);
    expect(reply.status).toBe(401);
    expect(await reply.json()).toEqual(UNAUTHORIZED_BODY);
    expect(reply.headers.get("cache-control")).toBe("private, no-store");
  });

  it("keeps the server error when the session is live or the answer is unknown", async () => {
    const reply = await signedOutIfEnded(serverError(), async () => false);
    expect(reply.status).toBe(500);
    expect((await signedOutIfEnded(serverError(), undefined)).status).toBe(500);
  });

  it("does not ask at all for any reply under 500, so a request that went well costs nothing more", async () => {
    const ended = vi.fn(async () => true);
    for (const status of [200, 201, 204, 400, 401, 404, 409, 429]) {
      const reply = new Response(null, { status });
      expect(await signedOutIfEnded(reply, ended)).toBe(reply);
    }
    expect(ended).not.toHaveBeenCalled();
  });
});
