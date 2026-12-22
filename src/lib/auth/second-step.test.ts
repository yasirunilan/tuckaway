import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The settings page's server functions for the authenticator app (USE-49),
// with the session client replaced, so each answer is seen alone. The real
// functions run against the sign-in service in tests/db/second-step.test.ts.

const mocks = vi.hoisted(() => ({
  checkCaller: vi.fn(),
  getClaims: vi.fn(),
  listFactors: vi.fn(),
  enroll: vi.fn(),
  unenroll: vi.fn(),
  challengeAndVerify: vi.fn(),
  signOutSessions: vi.fn(),
  refreshSession: vi.fn(),
  setSession: vi.fn(),
  rpc: vi.fn(),
  reviewOn: vi.fn(),
}));

vi.mock("./caller", () => ({ checkCaller: mocks.checkCaller }));
// Whether the review sign-in is on (USE-110): the deployment's settings, read in src/lib/auth/review-code.ts.
vi.mock("./review-code", () => ({ reviewSignInOn: mocks.reviewOn }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: mocks.rpc,
    auth: {
      getClaims: mocks.getClaims,
      refreshSession: mocks.refreshSession,
      setSession: mocks.setSession,
      admin: { signOut: mocks.signOutSessions },
      mfa: { listFactors: mocks.listFactors, enroll: mocks.enroll, unenroll: mocks.unenroll, challengeAndVerify: mocks.challengeAndVerify },
    },
  }),
}));

import * as functions from "./second-step";
import { cancelSecondStepSetup, confirmSecondStep, readSecondStep, startSecondStep, turnOffSecondStep } from "./second-step";

const OWNER = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const FACTOR = "5f0c6c3e-1d2b-4a5c-9e8f-7a6b5c4d3e2f";
const OLD_FACTOR = "6a1d7d4f-2e3c-4b6d-8f9a-8b7c6d5e4f3a";
// Made up, and built from parts so that no secret scanner mistakes it for a key.
const KEY = ["MZXW", "6YTB", "OI33", "QZLT"].join("").repeat(2);
const SVG = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>';
const URI = `otpauth://totp/Tuckaway:owner@example.com?algorithm=SHA1&digits=6&issuer=Tuckaway&period=30&secret=${KEY}`;
const CODE = "123456";
// The session a check returns: made up, and built from parts.
const RAISED = ["head", "raised", "sign"].join(".");
const CHECKED_REFRESH = ["after", "check"].join("-");
const minutesAgo = (minutes: number) => [{ method: "otp", timestamp: Math.floor((Date.now() - minutes * 60_000) / 1000) }];
const factor = (id: string, status: "verified" | "unverified", type = "totp") => ({ id, factor_type: type, status, created_at: "2026-12-07T10:00:00Z", updated_at: "2026-12-07T10:00:00Z" });
const authError = (status: number, code?: string) => ({ __isAuthError: true, name: status >= 500 || status === 0 ? "AuthRetryableFetchError" : "AuthApiError", status, code, message: `${CODE} ${KEY} ${FACTOR}` });

let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.checkCaller.mockResolvedValue({ user: { id: OWNER }, live: true });
  mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OWNER, amr: minutesAgo(2) } }, error: null });
  mocks.listFactors.mockResolvedValue({ data: { all: [] }, error: null });
  mocks.enroll.mockResolvedValue({ data: { id: FACTOR, type: "totp", friendly_name: "Authenticator app", totp: { qr_code: `data:image/svg+xml;utf-8,${SVG}`, secret: KEY, uri: URI } }, error: null });
  mocks.unenroll.mockResolvedValue({ data: { id: FACTOR }, error: null });
  mocks.challengeAndVerify.mockResolvedValue({ data: { access_token: RAISED, refresh_token: CHECKED_REFRESH, token_type: "bearer", expires_in: 3600, user: { id: OWNER } }, error: null });
  mocks.signOutSessions.mockResolvedValue({ data: null, error: null });
  mocks.refreshSession.mockResolvedValue({ data: { session: { access_token: "renewed" }, user: { id: OWNER } }, error: null });
  mocks.setSession.mockResolvedValue({ data: { session: null, user: null }, error: null });
  mocks.reviewOn.mockReturnValue(false);
  mocks.rpc.mockResolvedValue({ data: false, error: null });
});

afterEach(() => {
  // Whatever happened, no code, key, QR code or factor id was logged.
  const output = JSON.stringify(logged.mock.calls);
  for (const secret of [CODE, KEY, FACTOR, OLD_FACTOR, "svg"]) expect(output).not.toContain(secret);
  logged.mockRestore();
});

describe("the authenticator app's server functions", () => {
  it("are exactly these five, each an async function", () => {
    expect(Object.keys(functions).sort()).toEqual(["cancelSecondStepSetup", "confirmSecondStep", "readSecondStep", "startSecondStep", "turnOffSecondStep"]);
  });

  it.each([
    ["forbidden", "failed"],
    ["signed_out", "signed_out"],
    ["account_changed", "account_changed"],
  ] as const)("refuse a caller refused as %s, and ask the service nothing", async (refused, error) => {
    mocks.checkCaller.mockResolvedValue({ refused });
    expect(await startSecondStep(OWNER)).toEqual({ ok: false, error });
    expect(await confirmSecondStep(OWNER, FACTOR, CODE)).toEqual({ ok: false, error });
    expect(await cancelSecondStepSetup(OWNER, FACTOR)).toEqual({ ok: false, error });
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: false, error });
    expect(await readSecondStep(OWNER)).toEqual({ ok: false, error });
    expect(mocks.listFactors).not.toHaveBeenCalled();
    expect(mocks.enroll).not.toHaveBeenCalled();
    expect(mocks.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("change nothing on an unclear answer about the session: each acts only on a clean live", async () => {
    mocks.checkCaller.mockResolvedValue({ user: { id: OWNER }, live: null });
    expect(await startSecondStep(OWNER)).toEqual({ ok: false, error: "failed" });
    expect(await confirmSecondStep(OWNER, FACTOR, CODE)).toEqual({ ok: false, error: "failed" });
    expect(await cancelSecondStepSetup(OWNER, FACTOR)).toEqual({ ok: false, error: "failed" });
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: false, error: "failed" });
    expect(mocks.enroll).not.toHaveBeenCalled();
    expect(mocks.unenroll).not.toHaveBeenCalled();
    expect(mocks.challengeAndVerify).not.toHaveBeenCalled();
    // Reading is let through: the service answers for the session itself.
    expect(await readSecondStep(OWNER)).toEqual({ ok: true, status: { on: false, since: null } });
  });
});

describe("startSecondStep", () => {
  it("makes a key, and returns it with the QR picture, the service's link, and nothing else", async () => {
    const reply = await startSecondStep(OWNER);
    expect(reply).toEqual({ ok: true, factorId: FACTOR, key: KEY, qrSvg: SVG, link: URI, replacedUnfinished: false });
    expect(mocks.enroll).toHaveBeenCalledExactlyOnceWith({ factorType: "totp", friendlyName: "Authenticator app", issuer: "Tuckaway" });
  });

  it("offers no link when the service's address does not carry exactly the key", async () => {
    mocks.enroll.mockResolvedValue({ data: { id: FACTOR, totp: { qr_code: `data:image/svg+xml;utf-8,${SVG}`, secret: KEY, uri: URI.replace(KEY, "AAAAAAAAAAAAAAAA") } }, error: null });
    expect(await startSecondStep(OWNER)).toMatchObject({ ok: true, link: null });
  });

  it("asks for a recent sign-in when this one is more than 10 minutes old, or its time is not known", async () => {
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OWNER, amr: minutesAgo(11) } }, error: null });
    expect(await startSecondStep(OWNER)).toEqual({ ok: false, error: "too_old" });
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OWNER } }, error: null });
    expect(await startSecondStep(OWNER)).toEqual({ ok: false, error: "too_old" });
    expect(mocks.enroll).not.toHaveBeenCalled();
  });

  it("says already on when the account has an authenticator app, and makes no key", async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor(OLD_FACTOR, "verified")] }, error: null });
    expect(await startSecondStep(OWNER)).toEqual({ ok: false, error: "already_on" });
    expect(mocks.enroll).not.toHaveBeenCalled();
    // One turned on meanwhile: enrolling another needs both codes.
    mocks.listFactors.mockResolvedValue({ data: { all: [] }, error: null });
    mocks.enroll.mockResolvedValue({ data: null, error: authError(403, "insufficient_aal") });
    expect(await startSecondStep(OWNER)).toEqual({ ok: false, error: "already_on" });
  });

  it("removes every unfinished setup first, and says so", async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor(OLD_FACTOR, "unverified")] }, error: null });
    expect(await startSecondStep(OWNER)).toMatchObject({ ok: true, replacedUnfinished: true });
    expect(mocks.unenroll).toHaveBeenCalledExactlyOnceWith({ factorId: OLD_FACTOR });
    expect(mocks.unenroll.mock.invocationCallOrder[0]).toBeLessThan(mocks.enroll.mock.invocationCallOrder[0]);
  });

  it("makes no key when an unfinished setup cannot be removed", async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor(OLD_FACTOR, "unverified")] }, error: null });
    mocks.unenroll.mockResolvedValue({ data: null, error: authError(500, "unexpected_failure") });
    expect(await startSecondStep(OWNER)).toEqual({ ok: false, error: "failed" });
    expect(mocks.enroll).not.toHaveBeenCalled();
  });

  // USE-110: the database refuses the shared review account a factor, and
  // the sign-in service answers that with a 500 (tests/db/review-account.test.ts):
  // what the review account gets when its flag couldn't be read.
  it("says it failed, with no key, when the service refuses the enrol for the review account", async () => {
    mocks.enroll.mockResolvedValue({ data: null, error: authError(500, "unexpected_failure") });
    expect(await startSecondStep(OWNER)).toEqual({ ok: false, error: "failed" });
    expect(mocks.unenroll).not.toHaveBeenCalled();
  });

  it("removes a setup whose reply it cannot show, and says it failed", async () => {
    mocks.enroll.mockResolvedValue({ data: { id: FACTOR, totp: { qr_code: "<svg/>", secret: KEY, uri: URI } }, error: null });
    expect(await startSecondStep(OWNER)).toEqual({ ok: false, error: "failed" });
    expect(mocks.unenroll).toHaveBeenCalledExactlyOnceWith({ factorId: FACTOR });
  });

  it("says signed out when the service no longer has the session, and failed for anything else", async () => {
    mocks.listFactors.mockResolvedValue({ data: null, error: authError(403, "session_not_found") });
    expect(await startSecondStep(OWNER)).toEqual({ ok: false, error: "signed_out" });
    mocks.listFactors.mockResolvedValue({ data: null, error: authError(0) });
    expect(await startSecondStep(OWNER)).toEqual({ ok: false, error: "failed" });
    mocks.listFactors.mockResolvedValue({ data: { all: [] }, error: null });
    mocks.enroll.mockRejectedValue(new TypeError("fetch failed"));
    expect(await startSecondStep(OWNER)).toEqual({ ok: false, error: "failed" });
  });
});

// USE-110, the architect's addendum B: the review account's own answer, so
// the sheet can say why, asked before anything is listed or enrolled.
describe("startSecondStep with the review sign-in on", () => {
  beforeEach(() => {
    mocks.reviewOn.mockReturnValue(true);
  });

  it("answers review_account for the review account, and lists, removes and enrols nothing", async () => {
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    // Before the sign-in's age: the answer doesn't depend on it.
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OWNER, amr: minutesAgo(11) } }, error: null });
    expect(await startSecondStep(OWNER)).toEqual({ ok: false, error: "review_account" });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("my_review_account");
    expect(mocks.listFactors).not.toHaveBeenCalled();
    expect(mocks.unenroll).not.toHaveBeenCalled();
    expect(mocks.enroll).not.toHaveBeenCalled();
    // No line for a refusal, as for too_old and already_on.
    expect(logged).not.toHaveBeenCalled();
  });

  it("makes a key as today for any other account", async () => {
    expect(await startSecondStep(OWNER)).toMatchObject({ ok: true, factorId: FACTOR });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("my_review_account");
    expect(mocks.listFactors).toHaveBeenCalledOnce();
    expect(mocks.enroll).toHaveBeenCalledOnce();
  });

  it.each([
    ["an error", () => mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST301", message: "JWT expired" } }), "PGRST301"],
    ["an answer that isn't true or false", () => mocks.rpc.mockResolvedValue({ data: "yes", error: null }), "unknown"],
    ["a throw", () => mocks.rpc.mockRejectedValue(new TypeError("fetch failed")), "unknown"],
  ])("logs one line for a flag it couldn't read (%s), then goes on as today, enrol included", async (_name, fail, code) => {
    fail();
    expect(await startSecondStep(OWNER)).toMatchObject({ ok: true, factorId: FACTOR });
    expect(logged.mock.calls.map((call: unknown[]) => call.join(" "))).toEqual([`Authenticator setup, review account failed: ${code}`]);
    expect(mocks.enroll).toHaveBeenCalledOnce();
  });

  it("asks nothing while the review sign-in is off", async () => {
    mocks.reviewOn.mockReturnValue(false);
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    expect(await startSecondStep(OWNER)).toMatchObject({ ok: true });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("confirmSecondStep", () => {
  beforeEach(() => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor(FACTOR, "unverified")] }, error: null });
  });

  it("checks the first code with the setup's authenticator, in one call", async () => {
    expect(await confirmSecondStep(OWNER, FACTOR.toUpperCase(), " 123 456 ")).toEqual({ ok: true });
    expect(mocks.challengeAndVerify).toHaveBeenCalledExactlyOnceWith({ factorId: FACTOR, code: CODE });
  });

  it("renews the session once after the code, with the refresh token the check returned (threat 150)", async () => {
    expect(await confirmSecondStep(OWNER, FACTOR, CODE)).toEqual({ ok: true });
    expect(mocks.refreshSession).toHaveBeenCalledExactlyOnceWith({ refresh_token: CHECKED_REFRESH });
    expect(mocks.challengeAndVerify.mock.invocationCallOrder[0]).toBeLessThan(mocks.refreshSession.mock.invocationCallOrder[0]);
    // A wrong code renews nothing.
    mocks.refreshSession.mockClear();
    mocks.challengeAndVerify.mockResolvedValue({ data: null, error: authError(422, "mfa_verification_failed") });
    expect(await confirmSecondStep(OWNER, FACTOR, CODE)).toEqual({ ok: false, error: "wrong" });
    expect(mocks.refreshSession).not.toHaveBeenCalled();
  });

  it("stays turned on when the renewal fails, puts the checked session back, and logs rotate_failed", async () => {
    mocks.refreshSession.mockResolvedValue({ data: { session: null, user: null }, error: authError(429, "over_request_rate_limit") });
    expect(await confirmSecondStep(OWNER, FACTOR, CODE)).toEqual({ ok: true });
    expect(mocks.setSession).toHaveBeenCalledExactlyOnceWith({ access_token: RAISED, refresh_token: CHECKED_REFRESH });
    expect(logged).toHaveBeenCalledWith("Authenticator setup: rotate_failed (over_request_rate_limit)");
    expect(JSON.stringify(logged.mock.calls)).not.toContain(CHECKED_REFRESH);
  });

  it("answers a malformed code as wrong and a malformed setup as failed, asking nothing", async () => {
    expect(await confirmSecondStep(OWNER, FACTOR, "12345")).toEqual({ ok: false, error: "wrong" });
    expect(await confirmSecondStep(OWNER, "not-a-setup", CODE)).toEqual({ ok: false, error: "failed" });
    expect(mocks.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("answers too late after 15 minutes, before asking the service", async () => {
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OWNER, amr: minutesAgo(16) } }, error: null });
    expect(await confirmSecondStep(OWNER, FACTOR, CODE)).toEqual({ ok: false, error: "too_late" });
    expect(mocks.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("says the setup is gone when it was replaced or cancelled, and already on when another was turned on", async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor(OLD_FACTOR, "unverified")] }, error: null });
    expect(await confirmSecondStep(OWNER, FACTOR, CODE)).toEqual({ ok: false, error: "setup_gone" });
    mocks.listFactors.mockResolvedValue({ data: { all: [factor(OLD_FACTOR, "verified")] }, error: null });
    expect(await confirmSecondStep(OWNER, FACTOR, CODE)).toEqual({ ok: false, error: "already_on" });
    expect(mocks.challengeAndVerify).not.toHaveBeenCalled();
  });

  it.each([
    [authError(422, "mfa_verification_failed"), "wrong"],
    [authError(429, "over_request_rate_limit"), "busy"],
    [authError(422, "mfa_factor_not_found"), "setup_gone"],
    [authError(403, "session_not_found"), "signed_out"],
    [authError(0), "failed"],
  ])("maps the service's %j to %s", async (error, answer) => {
    mocks.challengeAndVerify.mockResolvedValue({ data: null, error });
    expect(await confirmSecondStep(OWNER, FACTOR, CODE)).toEqual({ ok: false, error: answer });
  });

  it.each(["mfa_ip_address_mismatch", "mfa_challenge_expired"])("tries once more after %s, then says busy", async (code) => {
    mocks.challengeAndVerify.mockResolvedValue({ data: null, error: authError(422, code) });
    expect(await confirmSecondStep(OWNER, FACTOR, CODE)).toEqual({ ok: false, error: "busy" });
    expect(mocks.challengeAndVerify).toHaveBeenCalledTimes(2);
  });

  it("reads the database's refusal: another authenticator, or the time limit near 15 minutes", async () => {
    mocks.challengeAndVerify.mockResolvedValue({ data: null, error: authError(500) });
    mocks.listFactors.mockResolvedValueOnce({ data: { all: [factor(FACTOR, "unverified")] }, error: null }).mockResolvedValueOnce({ data: { all: [factor(FACTOR, "unverified"), factor(OLD_FACTOR, "verified")] }, error: null });
    expect(await confirmSecondStep(OWNER, FACTOR, CODE)).toEqual({ ok: false, error: "already_on" });
    mocks.listFactors.mockResolvedValue({ data: { all: [factor(FACTOR, "unverified")] }, error: null });
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OWNER, amr: minutesAgo(14.5) } }, error: null });
    expect(await confirmSecondStep(OWNER, FACTOR, CODE)).toEqual({ ok: false, error: "too_late" });
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OWNER, amr: minutesAgo(3) } }, error: null });
    expect(await confirmSecondStep(OWNER, FACTOR, CODE)).toEqual({ ok: false, error: "failed" });
  });
});

describe("cancelSecondStepSetup", () => {
  it("removes the setup's unverified authenticator", async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor(FACTOR, "unverified")] }, error: null });
    expect(await cancelSecondStepSetup(OWNER, FACTOR)).toEqual({ ok: true });
    expect(mocks.unenroll).toHaveBeenCalledExactlyOnceWith({ factorId: FACTOR });
  });

  it("is done when the setup is already gone, and never removes one that was turned on", async () => {
    expect(await cancelSecondStepSetup(OWNER, FACTOR)).toEqual({ ok: true });
    mocks.listFactors.mockResolvedValue({ data: { all: [factor(FACTOR, "verified")] }, error: null });
    expect(await cancelSecondStepSetup(OWNER, FACTOR)).toEqual({ ok: false, error: "already_on" });
    expect(mocks.unenroll).not.toHaveBeenCalled();
  });
});

describe("turnOffSecondStep", () => {
  beforeEach(() => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor(FACTOR, "verified")] }, error: null });
  });

  it("checks a current code, renews the session, signs the other sessions out and removes the authenticator in this one call, in that order", async () => {
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: true });
    expect(mocks.challengeAndVerify).toHaveBeenCalledExactlyOnceWith({ factorId: FACTOR, code: CODE });
    // Renewed with the refresh token the check returned (threat 150).
    expect(mocks.refreshSession).toHaveBeenCalledExactlyOnceWith({ refresh_token: CHECKED_REFRESH });
    // With the token of the session the check raised: the service ends that account's other sessions and no one else's.
    expect(mocks.signOutSessions).toHaveBeenCalledExactlyOnceWith(RAISED, "others");
    expect(mocks.unenroll).toHaveBeenCalledExactlyOnceWith({ factorId: FACTOR });
    const [checked, renewed, signedOut, removed] = [mocks.challengeAndVerify, mocks.refreshSession, mocks.signOutSessions, mocks.unenroll].map((mock) => mock.mock.invocationCallOrder[0]);
    expect(checked).toBeLessThan(renewed);
    expect(renewed).toBeLessThan(signedOut);
    expect(signedOut).toBeLessThan(removed);
  });

  it("renews the session even when the removal then fails (failed_after_signout)", async () => {
    mocks.unenroll.mockResolvedValue({ data: null, error: authError(500, "unexpected_failure") });
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: false, error: "failed_after_signout" });
    expect(mocks.refreshSession).toHaveBeenCalledExactlyOnceWith({ refresh_token: CHECKED_REFRESH });
  });

  it("goes on when the renewal fails, logging rotate_failed", async () => {
    mocks.refreshSession.mockRejectedValue(new Error("boom"));
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: true });
    expect(logged).toHaveBeenCalledWith("Authenticator removal: rotate_failed (unknown)");
    expect(mocks.setSession).toHaveBeenCalledOnce();
  });

  it("removes nothing without a right code", async () => {
    expect(await turnOffSecondStep(OWNER, "12a456")).toEqual({ ok: false, error: "wrong" });
    mocks.challengeAndVerify.mockResolvedValue({ data: null, error: authError(422, "mfa_verification_failed") });
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: false, error: "wrong" });
    mocks.challengeAndVerify.mockResolvedValue({ data: null, error: authError(429, "over_request_rate_limit") });
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: false, error: "busy" });
    expect(mocks.signOutSessions).not.toHaveBeenCalled();
    expect(mocks.unenroll).not.toHaveBeenCalled();
  });

  it.each([
    // Refused before anything was done: nothing changed.
    [401, "signed_out"],
    [403, "signed_out"],
    [404, "signed_out"],
    [429, "failed"],
    // No answer the library trusts (a lost reply, or a server error it treats as one): the other sessions may have ended.
    [0, "failed_after_signout"],
    [500, "failed_after_signout"],
    [503, "failed_after_signout"],
  ] as const)("removes nothing when signing the other sessions out answers %i, and says %s", async (status, error) => {
    mocks.signOutSessions.mockResolvedValue({ data: null, error: authError(status, status === 429 ? "over_request_rate_limit" : undefined) });
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: false, error });
    expect(mocks.unenroll).not.toHaveBeenCalled();
  });

  it("tells a failure before the other sessions were asked to end (nothing changed) from one after", async () => {
    mocks.challengeAndVerify.mockResolvedValue({ data: null, error: authError(500, "unexpected_failure") });
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: false, error: "failed" });
    mocks.challengeAndVerify.mockRejectedValueOnce(new Error("boom"));
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: false, error: "failed" });
    expect(mocks.signOutSessions).not.toHaveBeenCalled();

    mocks.challengeAndVerify.mockResolvedValue({ data: { access_token: RAISED, refresh_token: CHECKED_REFRESH }, error: null });
    mocks.signOutSessions.mockRejectedValueOnce(new Error("boom"));
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: false, error: "failed_after_signout" });
    mocks.unenroll.mockRejectedValueOnce(new Error("boom"));
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: false, error: "failed_after_signout" });
  });

  it("signs nothing out and removes nothing when the check's reply holds no session", async () => {
    mocks.challengeAndVerify.mockResolvedValue({ data: {}, error: null });
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: false, error: "failed" });
    expect(mocks.signOutSessions).not.toHaveBeenCalled();
    expect(mocks.unenroll).not.toHaveBeenCalled();
  });

  it("logs no token", async () => {
    mocks.signOutSessions.mockResolvedValue({ data: null, error: { ...authError(500, "unexpected_failure"), message: RAISED } });
    await turnOffSecondStep(OWNER, CODE);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(RAISED);
  });

  it("says already off when there is no authenticator app", async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor(OLD_FACTOR, "unverified")] }, error: null });
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: false, error: "already_off" });
    expect(mocks.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("says the other sessions were signed out when the removal itself fails, as when another device signs in between the steps", async () => {
    mocks.unenroll.mockResolvedValue({ data: null, error: authError(500, "unexpected_failure") });
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: false, error: "failed_after_signout" });
    expect(mocks.signOutSessions).toHaveBeenCalledOnce();
    // This session itself gone by then: signed out, still on.
    mocks.unenroll.mockResolvedValue({ data: null, error: authError(403, "session_not_found") });
    expect(await turnOffSecondStep(OWNER, CODE)).toEqual({ ok: false, error: "signed_out" });
  });
});

describe("readSecondStep", () => {
  it("says on, since when the authenticator was added, or off", async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [factor(FACTOR, "verified")] }, error: null });
    expect(await readSecondStep(OWNER)).toEqual({ ok: true, status: { on: true, since: "2026-12-07T10:00:00Z" } });
    mocks.listFactors.mockResolvedValue({ data: { all: [factor(FACTOR, "unverified"), factor(OLD_FACTOR, "verified", "phone")] }, error: null });
    expect(await readSecondStep(OWNER)).toEqual({ ok: true, status: { on: false, since: null } });
  });

  it("never draws an answer it cannot read as off", async () => {
    mocks.listFactors.mockResolvedValue({ data: { all: [{ id: "x", status: "verified" }] }, error: null });
    expect(await readSecondStep(OWNER)).toEqual({ ok: false, error: "failed" });
  });
});
