import { describe, expect, it, vi } from "vitest";

import { UNAUTHORIZED_BODY } from "./routes";
import {
  isAccountStopped,
  isRefusedState,
  isSecondFactorRequired,
  isSessionEnded,
  isSessionRefused,
  PROBE_TIMEOUT_MS,
  sessionEnded,
  sessionState,
  signedOutIfEnded,
  type ProbeClient,
} from "./session-ended";

// The answers PostgREST gives when guard.check_request refuses an ended session,
// a session that has given only the email code on an account with an
// authenticator app (USE-49), and any session of a stopped account (USE-265).
const ENDED = { code: "session_ended", message: "This session has ended. Sign in again.", details: null, hint: null };
const SECOND_STEP = { code: "second_factor_required", message: "Give the code from your authenticator app first.", details: null, hint: null };
const STOPPED = { code: "account_stopped", message: "This account can't sign in. If you think this is a mistake, ask whoever runs this Tuckaway.", details: null, hint: null };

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

describe("isSecondFactorRequired", () => {
  it("recognises the pre-request's refusal of an email-code session and nothing else", () => {
    expect(isSecondFactorRequired(SECOND_STEP)).toBe(true);
    for (const other of [null, undefined, ENDED, "second_factor_required", { code: "PGRST301" }, { message: "second_factor_required" }, new Error("second_factor_required")]) {
      expect(isSecondFactorRequired(other), String(other)).toBe(false);
    }
  });
});

describe("isAccountStopped", () => {
  it("recognises the pre-request's refusal of a stopped account's session and nothing else", () => {
    expect(isAccountStopped(STOPPED)).toBe(true);
    for (const other of [null, undefined, ENDED, SECOND_STEP, "account_stopped", { code: "PGRST301" }, { message: "account_stopped" }, { code: ["account_stopped"] }, new Error("account_stopped")]) {
      expect(isAccountStopped(other), String(other)).toBe(false);
    }
  });
});

describe("isSessionRefused", () => {
  it("is true for each of the three refusals, and for nothing else", () => {
    for (const refusal of [ENDED, SECOND_STEP, STOPPED]) expect(isSessionRefused(refusal), refusal.code).toBe(true);
    for (const other of [null, undefined, "session_ended", { code: "PGRST301" }, { code: "42501" }, { code: "TA003" }, { code: "user_banned" }, { message: "account_stopped" }, new Error("session_ended")]) {
      expect(isSessionRefused(other), String(other)).toBe(false);
    }
  });
});

describe("isRefusedState", () => {
  it("is true for every answer but live, and false for no usable answer", () => {
    for (const state of ["ended", "second_factor_required", "stopped"] as const) expect(isRefusedState(state), state).toBe(true);
    expect(isRefusedState("live")).toBe(false);
    expect(isRefusedState(null)).toBe(false);
  });
});

describe("sessionState", () => {
  it("asks the probe function and nothing else", async () => {
    const probe = client({ data: "live", error: null });
    expect(await sessionState(probe)).toBe("live");
    expect(probe.asked).toEqual(["session_state"]);
  });

  it("gives each of the rule's four answers", async () => {
    expect(await sessionState(client({ data: "live", error: null }))).toBe("live");
    expect(await sessionState(client({ data: "ended", error: null }))).toBe("ended");
    expect(await sessionState(client({ data: "second_factor_required", error: null }))).toBe("second_factor_required");
    expect(await sessionState(client({ data: "stopped", error: null }))).toBe("stopped");
  });

  it("reads the pre-request's refusal of the probe itself", async () => {
    expect(await sessionState(client({ data: null, error: ENDED }))).toBe("ended");
    expect(await sessionState(client({ data: null, error: SECOND_STEP }))).toBe("second_factor_required");
    expect(await sessionState(client({ data: null, error: STOPPED }))).toBe("stopped");
  });

  // Only a clean answer counts: an outage must not sign everyone out, and a
  // strange answer must not let a session through as live.
  it("is null on no usable answer, and never throws", async () => {
    for (const answer of [
      { data: null, error: { code: "PGRST000", message: "down" } },
      { data: null, error: { code: "42501", message: "permission denied" } },
      { data: "LIVE", error: null },
      { data: "live ", error: null },
      { data: "Stopped", error: null },
      { data: "account_stopped", error: null },
      { data: true, error: null },
      { data: 1, error: null },
      { data: ["live"], error: null },
      { data: null, error: null },
    ]) {
      expect(await sessionState(client(answer)), JSON.stringify(answer)).toBeNull();
    }
    expect(await sessionState(client(new TypeError("fetch failed")))).toBeNull();
  });

  it("gives up on a database that never answers: null within the timeout, with the call aborted", async () => {
    let signal: AbortSignal | undefined;
    const never = new Promise<never>(() => {});
    const hanging: ProbeClient = { rpc: () => Object.assign(never, { abortSignal: (given: AbortSignal) => ((signal = given), never) }) };
    const started = Date.now();
    expect(await sessionState(hanging, 50)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(signal?.aborted).toBe(true);
    // A client that cannot abort is still waited out.
    expect(await sessionState({ rpc: () => never }, 50)).toBeNull();
    expect(await sessionEnded(hanging)).toBe(false);
  });

  it("waits about a second and a half at most by default", () => {
    expect(PROBE_TIMEOUT_MS).toBe(1_500);
  });

  it("sessionEnded is true for an ended session, one that has not given its app code and one of a stopped account, and nothing else", async () => {
    expect(await sessionEnded(client({ data: "ended", error: null }))).toBe(true);
    expect(await sessionEnded(client({ data: null, error: ENDED }))).toBe(true);
    expect(await sessionEnded(client({ data: "second_factor_required", error: null }))).toBe(true);
    expect(await sessionEnded(client({ data: null, error: SECOND_STEP }))).toBe(true);
    expect(await sessionEnded(client({ data: "stopped", error: null }))).toBe(true);
    expect(await sessionEnded(client({ data: null, error: STOPPED }))).toBe(true);
    expect(await sessionEnded(client({ data: "live", error: null }))).toBe(false);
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
