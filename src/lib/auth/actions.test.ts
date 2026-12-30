import { randomInt } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyOtp: vi.fn(),
  signOut: vi.fn(),
  getSession: vi.fn(),
  getClaims: vi.fn(),
  adminSignOut: vi.fn(),
  assuranceLevel: vi.fn(),
  listFactors: vi.fn(),
  challengeAndVerify: vi.fn(),
  refreshSession: vi.fn(),
  setSession: vi.fn(),
  rpc: vi.fn(),
  signUpState: vi.fn(),
  headers: { value: new Headers() },
  setCookie: vi.fn(),
  checkCaller: vi.fn(),
  requireUser: vi.fn(),
  reviewSignIn: vi.fn(),
  redirect: vi.fn((to: string): never => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/headers", () => ({ headers: async () => mocks.headers.value, cookies: async () => ({ set: mocks.setCookie }) }));
vi.mock("./session", () => ({ requireUser: mocks.requireUser }));
vi.mock("./caller", () => ({ checkCaller: mocks.checkCaller }));
vi.mock("./sign-up-flow", () => ({ askSignUpState: mocks.signUpState }));
// The review sign-in module holds the service key (USE-110); its own tests
// are in review-sign-in.test.ts. Which sign-ins reach it is the real
// review-code.ts, with made-up settings.
vi.mock("./review-sign-in", () => ({ reviewSignIn: mocks.reviewSignIn }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      verifyOtp: mocks.verifyOtp,
      signOut: mocks.signOut,
      getSession: mocks.getSession,
      getClaims: mocks.getClaims,
      refreshSession: mocks.refreshSession,
      setSession: mocks.setSession,
      admin: { signOut: mocks.adminSignOut },
      mfa: { getAuthenticatorAssuranceLevel: mocks.assuranceLevel, listFactors: mocks.listFactors, challengeAndVerify: mocks.challengeAndVerify },
    },
    rpc: mocks.rpc,
  }),
}));

import * as actions from "./actions";
import { signInAgain, signOutEverywhere, verifyAppCode, verifyCode } from "./actions";
import { CODE_FORMAT_MESSAGE, SIGN_IN_BUSY_MESSAGE, STOPPED_ACCOUNT_MESSAGE, WRONG_CODE_MESSAGE } from "./sign-in-state";
import { NO_ROOM_AT_CODE_MESSAGE } from "./sign-up-state";

// As the deployed app receives a request from its own page: Vercel names the scheme (USE-182).
const PAGE = { host: "tuckaway.example", "x-forwarded-proto": "https", origin: "https://tuckaway.example", "sec-fetch-site": "same-origin" };

const EMAIL = "owner@example.test";
const CODE = "1234567890";

function form(fields: Record<string, string | Blob>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.requireUser.mockResolvedValue({ id: "user-1" });
});

afterEach(() => {
  logged.mockRestore();
});

describe("the sign-in server functions", () => {
  // An exported server function can be called by a direct POST even when no
  // page uses it. Asking for a code from the server would put every visitor's
  // request on the server's one address with the sign-in service (threat 145).
  // deleteAccount (USE-105) checks a code; the page asks for it from the browser.
  it("are exactly these five: none asks for a code", () => {
    expect(Object.keys(actions).sort()).toEqual(["deleteAccount", "signInAgain", "signOutEverywhere", "verifyAppCode", "verifyCode"]);
  });
});

/** What deletes both markers of a session that is over (marker-cookies.test.ts). */
const MARKERS_DELETED = ["tuckaway-session-ended", "tuckaway-account-deleted"].map((name) => [name, "", { path: "/", sameSite: "lax", httpOnly: false, secure: false, maxAge: 0 }]);

describe("verifyCode", () => {
  const verify = (fields: Record<string, string>) => verifyCode({}, form(fields));

  beforeEach(() => {
    mocks.signUpState.mockReset();
    mocks.signUpState.mockResolvedValue("open");
  });

  it.each([
    "",
    "   ",
    "123456789",
    "12345678901",
    "123456789a",
    "12345-67890",
    "１２３４５６７８９０",
    "-123456789",
    "123456789.0",
    // A code from an email sent before codes had 10 digits.
    "12345678",
  ])("never sends the malformed code %j to the sign-in service", async (code) => {
    expect(await verify({ email: EMAIL, code })).toEqual({ error: CODE_FORMAT_MESSAGE });
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it("never sends anything when the code field is missing", async () => {
    expect(await verify({ email: EMAIL })).toEqual({ error: CODE_FORMAT_MESSAGE });
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  // The field drops the same as it is typed; this is the server's own copy of the rule.
  it.each([
    "12345 67890",
    " 1234567890 ",
    "12 34 56 78 90",
    "12345\t67890\n",
    "\r\n1234567890\r\n",
    "12345 67890",
    "​1234567890‍",
    "12345‌67890⁠",
    "﻿1234567890 ",
    "12345­67890‎",
  ])("ignores spaces and invisible characters in the code %j", async (code) => {
    mocks.verifyOtp.mockResolvedValue({ data: { session: null }, error: { code: "otp_expired", message: "no" } });
    await verify({ email: EMAIL, code });
    expect(mocks.verifyOtp).toHaveBeenCalledExactlyOnceWith({ email: EMAIL, token: CODE, type: "email" });
  });

  it("checks the address as the browser sends it: trimmed and lower case", async () => {
    mocks.verifyOtp.mockResolvedValue({ data: { session: null }, error: { code: "otp_expired", message: "no" } });
    await verify({ email: "  Owner@Example.TEST ", code: CODE });
    expect(mocks.verifyOtp).toHaveBeenCalledExactlyOnceWith({ email: EMAIL, token: CODE, type: "email" });
  });

  // USE-31, threat 146: the service turned the check away before it looked at
  // the code, so the code may still be right.
  it("says sign-in is busy, as a notice and not an error, when the service turns the check away", async () => {
    mocks.verifyOtp.mockResolvedValue({ data: { session: null }, error: { status: 429, code: "over_request_rate_limit", message: "Request rate limit reached" } });
    expect(await verify({ email: EMAIL, code: CODE })).toEqual({ notice: SIGN_IN_BUSY_MESSAGE });
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  // USE-116: the owner stopped this account. The service answers so only for a right code.
  it("says the account can't sign in when the service answers that it is banned", async () => {
    mocks.verifyOtp.mockResolvedValue({ data: { session: null }, error: { status: 403, code: "user_banned", message: "User is banned" } });
    expect(await verify({ email: EMAIL, code: CODE })).toEqual({ refusal: STOPPED_ACCOUNT_MESSAGE });
    expect(STOPPED_ACCOUNT_MESSAGE).toBe("This account can't sign in. If you think this is a mistake, ask whoever runs this Tuckaway.");
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it.each([
    [429, "over_email_send_rate_limit"],
    [429, undefined],
    [403, "otp_expired"],
    [422, "validation_failed"],
    [500, "unexpected_failure"],
  ])("says the code is wrong for every other refusal (%i %s)", async (status, code) => {
    mocks.verifyOtp.mockResolvedValue({ data: { session: null }, error: { status, code, message: "refused" } });
    expect(await verify({ email: EMAIL, code: CODE })).toEqual({ error: WRONG_CODE_MESSAGE });
  });

  // USE-106, decision 136: the database refuses a new account's first
  // sign-in when the last place went after "Send code", and the sign-in
  // service reports that only as a 500. The state is asked then, and only
  // then, so no other answer can depend on it.
  describe("when a new account's first sign-in finds no place left", () => {
    const refusedByDatabase = { status: 500, code: "unexpected_failure", message: "Database error granting user" };

    // The same answer comes for an account that already counts and meets a
    // passing 500 meanwhile, so the words hold for both, and are no error.
    it.each(["full", "closed"])("says Tuckaway couldn't sign you in when the state is %s, as plain info", async (state) => {
      mocks.signUpState.mockResolvedValue(state);
      mocks.verifyOtp.mockResolvedValue({ data: { session: null }, error: refusedByDatabase });
      expect(await verify({ email: EMAIL, code: CODE })).toEqual({ info: NO_ROOM_AT_CODE_MESSAGE });
      expect(NO_ROOM_AT_CODE_MESSAGE).toMatch(/^Tuckaway couldn't sign you in just now\. If you already have an account, /);
      expect(mocks.signUpState).toHaveBeenCalledOnce();
      expect(mocks.redirect).not.toHaveBeenCalled();
    });

    it("says the code is wrong for a 500 when there is room, or when the state can't be asked", async () => {
      mocks.verifyOtp.mockResolvedValue({ data: { session: null }, error: refusedByDatabase });
      expect(await verify({ email: EMAIL, code: CODE })).toEqual({ error: WRONG_CODE_MESSAGE });
      for (const odd of ["OPEN", null, 1]) {
        mocks.signUpState.mockResolvedValueOnce(odd);
        expect(await verify({ email: EMAIL, code: CODE })).toEqual({ error: WRONG_CODE_MESSAGE });
      }
      mocks.signUpState.mockRejectedValueOnce(new Error("network"));
      expect(await verify({ email: EMAIL, code: CODE })).toEqual({ error: WRONG_CODE_MESSAGE });
    });

    it.each([
      [403, "otp_expired"],
      [429, "over_request_rate_limit"],
      [403, "user_banned"],
      [500, "otp_expired"],
      [500, "over_request_rate_limit"],
      [500, "user_banned"],
      [422, "validation_failed"],
      [429, undefined],
      [undefined, undefined],
    ])("never asks the state for any other answer (%s %s)", async (status, code) => {
      mocks.signUpState.mockResolvedValue("full");
      mocks.verifyOtp.mockResolvedValue({ data: { session: null }, error: { status, code, message: "refused" } });
      expect(await verify({ email: EMAIL, code: CODE })).not.toEqual({ info: NO_ROOM_AT_CODE_MESSAGE });
      expect(mocks.signUpState).not.toHaveBeenCalled();
    });

    it("never asks the state for a right code, a wrong format or an unreachable service", async () => {
      mocks.verifyOtp.mockRejectedValueOnce(new Error("fetch failed"));
      await verify({ email: EMAIL, code: CODE });
      await verify({ email: EMAIL, code: "123" });
      mocks.verifyOtp.mockResolvedValueOnce({ data: { session: { access_token: "t" } }, error: null });
      mocks.assuranceLevel.mockResolvedValueOnce({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null });
      await expect(verify({ email: EMAIL, code: CODE })).rejects.toThrow("REDIRECT:/");
      expect(mocks.signUpState).not.toHaveBeenCalled();
    });
  });

  it("never sends a code for a malformed address", async () => {
    expect(await verify({ email: "nope", code: CODE })).toEqual({ error: WRONG_CODE_MESSAGE });
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it("gives one generic message when the sign-in service refuses the code", async () => {
    mocks.verifyOtp.mockResolvedValue({ data: { session: null }, error: { code: "otp_expired", message: "Token has expired" } });
    expect(await verify({ email: EMAIL, code: CODE })).toEqual({ error: WRONG_CODE_MESSAGE });
    expect(mocks.verifyOtp).toHaveBeenCalledExactlyOnceWith({ email: EMAIL, token: CODE, type: "email" });
    expect(mocks.redirect).not.toHaveBeenCalled();
    // No session has started, so a marker still has its work to do (USE-389).
    expect(mocks.setCookie).not.toHaveBeenCalled();
  });

  it("gives the same message when the service is unreachable or returns no session", async () => {
    mocks.verifyOtp.mockRejectedValueOnce(new Error("fetch failed"));
    expect(await verify({ email: EMAIL, code: CODE })).toEqual({ error: WRONG_CODE_MESSAGE });
    mocks.verifyOtp.mockResolvedValueOnce({ data: { session: null }, error: null });
    expect(await verify({ email: EMAIL, code: CODE })).toEqual({ error: WRONG_CODE_MESSAGE });
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("never logs the address or the code", async () => {
    mocks.verifyOtp.mockResolvedValue({ data: { session: null }, error: { code: "otp_expired", message: `${EMAIL} ${CODE}` } });
    await verify({ email: EMAIL, code: CODE });
    const output = JSON.stringify(logged.mock.calls);
    expect(output).toContain("otp_expired");
    expect(output).not.toContain(EMAIL);
    expect(output).not.toContain(CODE);
  });

  describe("after a correct code", () => {
    beforeEach(() => {
      mocks.verifyOtp.mockResolvedValue({ data: { session: { access_token: "new-token" } }, error: null });
      // An account without an authenticator app.
      mocks.assuranceLevel.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal1", currentAuthenticationMethods: [] }, error: null });
    });

    it("goes to the home page by default", async () => {
      await expect(verify({ email: EMAIL, code: CODE })).rejects.toThrow("REDIRECT:/");
      expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith("/");
    });

    // USE-389: one left from an earlier session would clear this device again in this one.
    it("deletes both markers of an earlier session's end, whether or not there is one", async () => {
      await expect(verify({ email: EMAIL, code: CODE })).rejects.toThrow("REDIRECT:/");
      expect(mocks.setCookie.mock.calls).toEqual(MARKERS_DELETED);
    });

    it("deletes them before the app-code step too: a session has started", async () => {
      mocks.assuranceLevel.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal2", currentAuthenticationMethods: [] }, error: null });
      await expect(verify({ email: EMAIL, code: CODE })).rejects.toThrow("REDIRECT:/sign-in/app-code");
      expect(mocks.setCookie.mock.calls).toEqual(MARKERS_DELETED);
    });

    it("goes back to the page the owner first asked for", async () => {
      await expect(verify({ email: EMAIL, code: CODE, next: "/items/1?x=1" })).rejects.toThrow("REDIRECT:/items/1?x=1");
    });

    it.each(["https://evil.example", "//evil.example", "/\\evil.example", "/%2F%2Fevil.example", "/sign-in", "/sign-in/app-code"])(
      "ignores the unsafe return address %j",
      async (next) => {
        await expect(verify({ email: EMAIL, code: CODE, next })).rejects.toThrow("REDIRECT:/");
        expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith("/");
      },
    );

    // USE-49: the account's level is asked with the new access token, so the
    // service reads its authenticators itself and not the cookie's copy.
    it("goes on to the app-code step, keeping where it leads, when the account has an authenticator app", async () => {
      mocks.assuranceLevel.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal2", currentAuthenticationMethods: [] }, error: null });
      await expect(verify({ email: EMAIL, code: CODE, next: "/settings#sign-in" })).rejects.toThrow(`REDIRECT:/sign-in/app-code?next=${encodeURIComponent("/settings#sign-in")}`);
      expect(mocks.assuranceLevel).toHaveBeenCalledExactlyOnceWith("new-token");
      await expect(verify({ email: EMAIL, code: CODE })).rejects.toThrow("REDIRECT:/sign-in/app-code");
    });

    it("goes to next when the level cannot be asked: the proxy sends an unfinished sign-in to the app-code step anyway", async () => {
      mocks.assuranceLevel.mockResolvedValue({ data: null, error: { code: "unexpected_failure", status: 500 } });
      await expect(verify({ email: EMAIL, code: CODE, next: "/settings" })).rejects.toThrow("REDIRECT:/settings");
    });
  });
});

// USE-110, threat 196: the review account's address with the review code
// signs in to the review account, and nothing else changes. The settings are
// made up for each test, and the code is never written down.
describe("verifyCode with the review sign-in", () => {
  const REVIEW = "review+tuck@example.test";
  const CODE_SETTING = ["REVIEW", "ACCOUNT", "CODE"].join("_");
  const HASH = ["made", "up", "hash"].join("-");
  const ACCOUNT = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
  const verify = (fields: Record<string, string>) => verifyCode({}, form(fields));
  let reviewCode: string;

  beforeEach(() => {
    reviewCode = Array.from({ length: 24 }, () => String(randomInt(10))).join("");
    vi.stubEnv("REVIEW_ACCOUNT_EMAIL", REVIEW);
    vi.stubEnv(CODE_SETTING, reviewCode);
    mocks.signUpState.mockResolvedValue("open");
    mocks.reviewSignIn.mockResolvedValue({ ok: true, tokenHash: HASH });
    mocks.verifyOtp.mockResolvedValue({ data: { session: { access_token: "new-token" } }, error: null });
    mocks.assuranceLevel.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal1", currentAuthenticationMethods: [] }, error: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const reviewLines = (): string[] => logged.mock.calls.map((call: unknown[]) => String(call[0])).filter((line: string) => line.includes('"review_sign_in"'));

  it("signs in to the review account with the pair: the module's one-time sign-in, exchanged on this request's cookies", async () => {
    await expect(verify({ email: REVIEW, code: reviewCode, next: "/settings" })).rejects.toThrow("REDIRECT:/settings");
    expect(mocks.reviewSignIn).toHaveBeenCalledExactlyOnceWith(REVIEW);
    expect(mocks.verifyOtp).toHaveBeenCalledExactlyOnceWith({ token_hash: HASH, type: "recovery" });
    expect(mocks.reviewSignIn.mock.invocationCallOrder[0]).toBeLessThan(mocks.verifyOtp.mock.invocationCallOrder[0]);
    expect(mocks.setCookie.mock.calls).toEqual(MARKERS_DELETED);
    expect(reviewLines().map((line) => JSON.parse(line))).toEqual([{ source: "auth", event: "review_sign_in", outcome: "signed_in" }]);
  });

  it("takes the pair as typed into the page: capitals in the address, spaces in the code", async () => {
    await expect(verify({ email: " Review+Tuck@Example.TEST ", code: `${reviewCode.slice(0, 12)} ${reviewCode.slice(12)}` })).rejects.toThrow("REDIRECT:/");
    expect(mocks.reviewSignIn).toHaveBeenCalledExactlyOnceWith(REVIEW);
  });

  // The fixed code works for that one address only (Done when).
  it("gives another address with the review code today's format message, and asks nothing", async () => {
    for (const email of [EMAIL, "review@example.test", "review+tuck@example.test.evil.example"]) {
      expect(await verify({ email, code: reviewCode })).toEqual({ error: CODE_FORMAT_MESSAGE });
    }
    expect(mocks.reviewSignIn).not.toHaveBeenCalled();
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it("gives the review address with another 24 digits today's format message, and asks nothing", async () => {
    const other = `${reviewCode.slice(0, 23)}${(Number(reviewCode[23]) + 1) % 10}`;
    expect(await verify({ email: REVIEW, code: other })).toEqual({ error: CODE_FORMAT_MESSAGE });
    expect(mocks.reviewSignIn).not.toHaveBeenCalled();
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it("checks an emailed code for the review address as for anyone", async () => {
    await expect(verify({ email: REVIEW, code: CODE })).rejects.toThrow("REDIRECT:/");
    expect(mocks.verifyOtp).toHaveBeenCalledExactlyOnceWith({ email: REVIEW, token: CODE, type: "email" });
    expect(mocks.reviewSignIn).not.toHaveBeenCalled();
  });

  // With the setting blank, this path does not exist (Done when).
  it.each([
    ["blank", ""],
    ["unusable", "12345"],
  ])("does not exist with the code's setting %s: the pair gets today's format message", async (_name, value) => {
    vi.stubEnv(CODE_SETTING, value);
    expect(await verify({ email: REVIEW, code: reviewCode })).toEqual({ error: CODE_FORMAT_MESSAGE });
    expect(mocks.reviewSignIn).not.toHaveBeenCalled();
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it.each([
    // The address isn't the one the database marks: as if the path were off.
    ["not_review", { error: CODE_FORMAT_MESSAGE }],
    ["stopped", { refusal: STOPPED_ACCOUNT_MESSAGE }],
    // Over the review account's own limit: the sign-in rate limits apply to it.
    ["over_limit", { notice: SIGN_IN_BUSY_MESSAGE }],
    ["failed", { notice: SIGN_IN_BUSY_MESSAGE }],
  ] as const)("answers %s from the module with one of today's replies, and exchanges nothing", async (outcome, reply) => {
    mocks.reviewSignIn.mockResolvedValue({ ok: false, outcome });
    expect(await verify({ email: REVIEW, code: reviewCode })).toEqual(reply);
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(reviewLines().map((line) => JSON.parse(line))).toEqual([{ source: "auth", event: "review_sign_in", outcome }]);
  });

  it.each([
    ["banned since the database answered", { data: { session: null }, error: { status: 403, code: "user_banned", message: "User is banned" } }, { refusal: STOPPED_ACCOUNT_MESSAGE }, "stopped"],
    ["turned away by the service's limit", { data: { session: null }, error: { status: 429, code: "over_request_rate_limit", message: "limit" } }, { notice: SIGN_IN_BUSY_MESSAGE }, "busy"],
    ["refused", { data: { session: null }, error: { status: 403, code: "otp_expired", message: "Token has expired" } }, { notice: SIGN_IN_BUSY_MESSAGE }, "failed"],
    ["answered with no session", { data: { session: null }, error: null }, { notice: SIGN_IN_BUSY_MESSAGE }, "failed"],
  ])("when the exchange is %s, answers with one of today's replies", async (_name, answer, reply, outcome) => {
    mocks.verifyOtp.mockResolvedValue(answer);
    expect(await verify({ email: REVIEW, code: reviewCode })).toEqual(reply);
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(reviewLines().map((line) => JSON.parse(line).outcome)).toEqual([outcome]);
  });

  it("says sign-in is busy when the exchange throws", async () => {
    mocks.verifyOtp.mockRejectedValue(new TypeError("fetch failed"));
    expect(await verify({ email: REVIEW, code: reviewCode })).toEqual({ notice: SIGN_IN_BUSY_MESSAGE });
  });

  it("never logs the address, the code, the token or the account", async () => {
    mocks.reviewSignIn.mockResolvedValueOnce({ ok: false, outcome: "failed", code: "PGRST301" });
    await verify({ email: REVIEW, code: reviewCode });
    mocks.verifyOtp.mockResolvedValueOnce({ data: { session: null }, error: { code: `${REVIEW} ${reviewCode} ${HASH} ${ACCOUNT}`, message: `${REVIEW} ${reviewCode}` } });
    await verify({ email: REVIEW, code: reviewCode });
    await expect(verify({ email: REVIEW, code: reviewCode })).rejects.toThrow("REDIRECT:/");
    const output = JSON.stringify(logged.mock.calls);
    expect(reviewLines()).toHaveLength(3);
    expect(output).toContain("PGRST301");
    for (const value of [REVIEW, reviewCode, HASH, ACCOUNT]) expect(output).not.toContain(value);
  });
});

describe("verifyAppCode", () => {
  const OWNER = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
  const FACTOR = "5f0c6c3e-1d2b-4a5c-9e8f-7a6b5c4d3e2f";
  const APP_CODE = "123456";
  const minutesAgo = (minutes: number) => [{ method: "otp", timestamp: Math.floor((Date.now() - minutes * 60_000) / 1000) }];
  const verify = (fields: Record<string, string>) => verifyAppCode({}, form(fields));
  const authError = (status: number, code?: string) => ({ __isAuthError: true, name: status >= 500 || status === 0 ? "AuthRetryableFetchError" : "AuthApiError", status, code });
  // The session the check returns. Made up, and built from parts so nothing mistakes it for a real one.
  const CHECKED = { access_token: ["head", "body", "sign"].join("."), refresh_token: ["after", "code"].join("-") };
  const ROTATED = { access_token: ["head", "body2", "sign2"].join("."), refresh_token: ["rotated", "once"].join("-") };

  beforeEach(() => {
    mocks.headers.value = new Headers(PAGE);
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OWNER, amr: minutesAgo(1) } }, error: null });
    mocks.rpc.mockResolvedValue({ data: "second_factor_required", error: null });
    mocks.listFactors.mockResolvedValue({ data: { all: [{ id: FACTOR, factor_type: "totp", status: "verified", created_at: "2026-12-07T10:00:00Z" }] }, error: null });
    mocks.challengeAndVerify.mockResolvedValue({ data: { ...CHECKED, token_type: "bearer", expires_in: 3600, user: { id: OWNER } }, error: null });
    mocks.refreshSession.mockResolvedValue({ data: { session: ROTATED, user: { id: OWNER } }, error: null });
    mocks.setSession.mockResolvedValue({ data: { session: CHECKED, user: { id: OWNER } }, error: null });
  });

  describe("after the code is checked (threat 150)", () => {
    it("renews the session once, with the refresh token the check returned, never one read from the cookies", async () => {
      await expect(verify({ code: APP_CODE, next: "/settings" })).rejects.toThrow("REDIRECT:/settings");
      expect(mocks.refreshSession).toHaveBeenCalledExactlyOnceWith({ refresh_token: CHECKED.refresh_token });
      expect(mocks.getSession).not.toHaveBeenCalled();
      expect(mocks.setSession).not.toHaveBeenCalled();
      expect(logged).not.toHaveBeenCalled();
    });

    it.each([
      ["refused", () => mocks.refreshSession.mockResolvedValue({ data: { session: null, user: null }, error: authError(429, "over_request_rate_limit") }), "over_request_rate_limit"],
      ["lost on the network", () => mocks.refreshSession.mockResolvedValue({ data: { session: null, user: null }, error: authError(0) }), "unknown"],
      ["thrown", () => mocks.refreshSession.mockRejectedValue(new Error("boom")), "unknown"],
    ])("when the renewal is %s: logs rotate_failed, puts the checked session back, and the sign-in stands", async (_how, fail, code) => {
      fail();
      await expect(verify({ code: APP_CODE, next: "/settings" })).rejects.toThrow("REDIRECT:/settings");
      expect(mocks.setSession).toHaveBeenCalledExactlyOnceWith(CHECKED);
      expect(logged).toHaveBeenCalledWith(`App-code sign-in: rotate_failed (${code})`);
      // No token in the log.
      const output = JSON.stringify(logged.mock.calls);
      for (const token of [...Object.values(CHECKED), ...Object.values(ROTATED)]) expect(output).not.toContain(token);
    });

    it("still goes on when the session cannot be put back either, and logs that too", async () => {
      mocks.refreshSession.mockResolvedValue({ data: { session: null, user: null }, error: authError(500, "unexpected_failure") });
      mocks.setSession.mockResolvedValue({ data: { session: null, user: null }, error: authError(500, "unexpected_failure") });
      await expect(verify({ code: APP_CODE, next: "/x" })).rejects.toThrow("REDIRECT:/x");
      expect(logged).toHaveBeenCalledWith("App-code sign-in, keeping the session failed: unexpected_failure");
    });

    it("renews nothing when the reply holds no session, and logs rotate_failed", async () => {
      mocks.challengeAndVerify.mockResolvedValue({ data: { token_type: "bearer" }, error: null });
      await expect(verify({ code: APP_CODE, next: "/x" })).rejects.toThrow("REDIRECT:/x");
      expect(mocks.refreshSession).not.toHaveBeenCalled();
      expect(mocks.setSession).not.toHaveBeenCalled();
      expect(logged).toHaveBeenCalledWith("App-code sign-in: rotate_failed (unknown)");
    });

    it("renews nothing when no code was checked: a complete sign-in, or an account with no authenticator app", async () => {
      mocks.rpc.mockResolvedValueOnce({ data: "live", error: null });
      await expect(verify({ code: APP_CODE, next: "/a" })).rejects.toThrow("REDIRECT:/a");
      mocks.listFactors.mockResolvedValueOnce({ data: { all: [] }, error: null });
      await expect(verify({ code: APP_CODE, next: "/b" })).rejects.toThrow("REDIRECT:/b");
      mocks.challengeAndVerify.mockResolvedValueOnce({ data: null, error: authError(422, "mfa_verification_failed") });
      expect(await verify({ code: APP_CODE })).toEqual({ answer: "wrong" });
      expect(mocks.refreshSession).not.toHaveBeenCalled();
    });
  });

  it("checks the code with the account's authenticator, in one call, and goes on to next", async () => {
    await expect(verify({ code: APP_CODE, next: "/settings" })).rejects.toThrow("REDIRECT:/settings");
    expect(mocks.challengeAndVerify).toHaveBeenCalledExactlyOnceWith({ factorId: FACTOR, code: APP_CODE });
    expect(mocks.rpc).toHaveBeenCalledWith("session_state");
  });

  it("drops spaces from the code, and keeps nothing under the sign-in page as a place to land", async () => {
    await expect(verify({ code: " 123 456 ", next: "/sign-in/app-code" })).rejects.toThrow("REDIRECT:/");
    expect(mocks.challengeAndVerify).toHaveBeenCalledExactlyOnceWith({ factorId: FACTOR, code: APP_CODE });
  });

  it.each(["", "12345", "1234567", "12345a", "１２３４５６", "123-456"])("answers the format error for %j without asking the service", async (code) => {
    expect(await verify({ code })).toEqual({ answer: "format" });
    expect(mocks.challengeAndVerify).not.toHaveBeenCalled();
    expect(mocks.getClaims).not.toHaveBeenCalled();
  });

  it.each([
    ["no Origin", { host: "tuckaway.example" }],
    ["another site's Origin", { ...PAGE, origin: "https://evil.example", "sec-fetch-site": "cross-site" }],
    ["a capture token", { ...PAGE, authorization: `Bearer ${["tka", "x".repeat(43)].join("_")}` }],
  ])("refuses a request with %s before looking at anything", async (_name, headers) => {
    mocks.headers.value = new Headers(headers);
    expect(await verify({ code: APP_CODE })).toEqual({ answer: "failed" });
    expect(mocks.getClaims).not.toHaveBeenCalled();
    expect(mocks.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("answers a wrong code", async () => {
    mocks.challengeAndVerify.mockResolvedValue({ data: null, error: authError(422, "mfa_verification_failed") });
    expect(await verify({ code: APP_CODE })).toEqual({ answer: "wrong" });
  });

  it("says busy when the service turns the check away", async () => {
    mocks.challengeAndVerify.mockResolvedValue({ data: null, error: authError(429, "over_request_rate_limit") });
    expect(await verify({ code: APP_CODE })).toEqual({ answer: "busy" });
    expect(mocks.challengeAndVerify).toHaveBeenCalledOnce();
  });

  it.each(["mfa_ip_address_mismatch", "mfa_challenge_expired"])("tries once more after %s, then says busy", async (code) => {
    mocks.challengeAndVerify.mockResolvedValue({ data: null, error: authError(422, code) });
    expect(await verify({ code: APP_CODE })).toEqual({ answer: "busy" });
    expect(mocks.challengeAndVerify).toHaveBeenCalledTimes(2);
    // The retry can succeed.
    mocks.challengeAndVerify.mockReset();
    mocks.challengeAndVerify.mockResolvedValueOnce({ data: null, error: authError(422, code) }).mockResolvedValueOnce({ data: { ...CHECKED }, error: null });
    await expect(verify({ code: APP_CODE, next: "/x" })).rejects.toThrow("REDIRECT:/x");
  });

  it("answers too late after 15 minutes without asking the service", async () => {
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OWNER, amr: minutesAgo(16) } }, error: null });
    expect(await verify({ code: APP_CODE })).toEqual({ answer: "too_late" });
    expect(mocks.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("reads a server error near the 15 minutes as the database's time limit, and an earlier one as a failure", async () => {
    mocks.challengeAndVerify.mockResolvedValue({ data: null, error: authError(500) });
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OWNER, amr: minutesAgo(14.5) } }, error: null });
    expect(await verify({ code: APP_CODE })).toEqual({ answer: "too_late" });
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: OWNER, amr: minutesAgo(2) } }, error: null });
    expect(await verify({ code: APP_CODE })).toEqual({ answer: "failed" });
  });

  it("answers ended when the sign-in is gone: no session, the database says ended, or the service no longer has it", async () => {
    mocks.getClaims.mockResolvedValueOnce({ data: null, error: null });
    expect(await verify({ code: APP_CODE })).toEqual({ answer: "ended" });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "session_ended" } });
    expect(await verify({ code: APP_CODE })).toEqual({ answer: "ended" });
    mocks.rpc.mockResolvedValueOnce({ data: "ended", error: null });
    expect(await verify({ code: APP_CODE })).toEqual({ answer: "ended" });
    mocks.challengeAndVerify.mockResolvedValueOnce({ data: null, error: authError(403, "session_not_found") });
    expect(await verify({ code: APP_CODE })).toEqual({ answer: "ended" });
  });

  // USE-265: a stopped account's session is over as well, and checks no code; sign-in then shows why.
  it("answers ended, and checks nothing, when the database says the account is stopped", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: "stopped", error: null });
    expect(await verify({ code: APP_CODE })).toEqual({ answer: "ended" });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "account_stopped" } });
    expect(await verify({ code: APP_CODE })).toEqual({ answer: "ended" });
    expect(mocks.listFactors).not.toHaveBeenCalled();
    expect(mocks.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("goes on to next when the sign-in is already complete, or the account no longer has an authenticator app", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: "live", error: null });
    await expect(verify({ code: APP_CODE, next: "/a" })).rejects.toThrow("REDIRECT:/a");
    mocks.listFactors.mockResolvedValueOnce({ data: { all: [] }, error: null });
    await expect(verify({ code: APP_CODE, next: "/b" })).rejects.toThrow("REDIRECT:/b");
    expect(mocks.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("answers failed, and checks nothing, when the database gives no usable answer", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST000" } });
    expect(await verify({ code: APP_CODE })).toEqual({ answer: "failed" });
    expect(mocks.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("logs error codes only: never the code, the factor or the address", async () => {
    mocks.challengeAndVerify.mockResolvedValue({ data: null, error: { ...authError(422, "mfa_verification_failed"), message: `${APP_CODE} ${FACTOR} ${EMAIL}` } });
    await verify({ code: APP_CODE });
    const output = JSON.stringify(logged.mock.calls);
    expect(output).toContain("mfa_verification_failed");
    for (const secret of [APP_CODE, FACTOR, EMAIL]) expect(output).not.toContain(secret);
  });
});

describe("signInAgain", () => {
  it("ends this browser's session only, and loads the email step leading back to next, with the email field focused", async () => {
    mocks.signOut.mockResolvedValue({ error: null });
    await expect(signInAgain(form({ next: "/settings#sign-in" }))).rejects.toThrow(`REDIRECT:/sign-in?next=${encodeURIComponent("/settings#sign-in")}&again=1`);
    expect(mocks.signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    // No sign-out: what this phone keeps waits for the same person (USE-389).
    expect(mocks.setCookie).not.toHaveBeenCalled();
  });

  it("still loads the email step when nothing is left of the session, and checks next", async () => {
    mocks.signOut.mockResolvedValue({ error: { name: "AuthSessionMissingError" } });
    await expect(signInAgain(form({ next: "https://evil.example" }))).rejects.toThrow("REDIRECT:/sign-in?again=1");
    expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith("/sign-in?again=1");
    mocks.signOut.mockRejectedValue(new TypeError("fetch failed"));
    await expect(signInAgain(form({}))).rejects.toThrow("REDIRECT:/sign-in?again=1");
  });
});

describe("signOutEverywhere", () => {
  const OWNER = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
  // Built from parts, so that no secret scanner mistakes it for a token.
  const ACCESS = ["header", "payload", "signature"].join(".");
  const authError = (status: number, code: string) => Object.assign(new Error(code), { __isAuthError: true, name: "AuthApiError", status, code });

  beforeEach(() => {
    mocks.checkCaller.mockResolvedValue({ user: { id: OWNER }, live: true });
    mocks.getSession.mockResolvedValue({ data: { session: { access_token: ACCESS } }, error: null });
    mocks.adminSignOut.mockResolvedValue({ data: null, error: null });
    mocks.signOut.mockResolvedValue({ error: null });
  });

  it("checks the caller, ends every session with this session's own token, then clears this browser's cookies", async () => {
    expect(await signOutEverywhere(OWNER)).toEqual({ ok: true });
    expect(mocks.checkCaller).toHaveBeenCalledExactlyOnceWith(OWNER);
    expect(mocks.adminSignOut).toHaveBeenCalledExactlyOnceWith(ACCESS, "global");
    // Never a bare signOut(): the library's default scope is "global".
    expect(mocks.signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    expect(mocks.adminSignOut.mock.invocationCallOrder[0]).toBeLessThan(mocks.signOut.mock.invocationCallOrder[0]);
    // It does not leave the page: the page clears its import records first.
    expect(mocks.redirect).not.toHaveBeenCalled();
    // As the sign-out route's reply does, in case the page is closed before it has (USE-389).
    expect(mocks.setCookie.mock.calls).toEqual([["tuckaway-session-ended", "out", { path: "/", maxAge: 600, sameSite: "lax", httpOnly: false, secure: false }]]);
  });

  it.each(["forbidden", "signed_out", "account_changed"] as const)("refuses, and ends nothing, when the caller is refused (%s)", async (refused) => {
    mocks.checkCaller.mockResolvedValue({ refused });
    expect(await signOutEverywhere(OWNER)).toEqual({ ok: false, error: refused });
    expect(mocks.adminSignOut).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.setCookie).not.toHaveBeenCalled();
  });

  // The library's own signOut counts these as success. Here nothing was
  // ended, so the page must not say it was.
  it.each([
    [401, "bad_jwt"],
    [403, "session_not_found"],
    [404, "user_not_found"],
  ])("answers signed_out, not ok, when the service refuses this session (%i %s)", async (status, code) => {
    mocks.adminSignOut.mockResolvedValue({ data: null, error: authError(status, code) });
    expect(await signOutEverywhere(OWNER)).toEqual({ ok: false, error: "signed_out" });
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it.each([
    [500, "unexpected_failure"],
    [429, "over_request_rate_limit"],
    [0, "network"],
  ])("answers failed, and keeps this browser signed in, on any other error (%i %s)", async (status, code) => {
    mocks.adminSignOut.mockResolvedValue({ data: null, error: authError(status, code) });
    expect(await signOutEverywhere(OWNER)).toEqual({ ok: false, error: "failed" });
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.setCookie).not.toHaveBeenCalled();
  });

  it("answers failed when the call throws", async () => {
    mocks.adminSignOut.mockRejectedValue(new TypeError("fetch failed"));
    expect(await signOutEverywhere(OWNER)).toEqual({ ok: false, error: "failed" });
    expect(mocks.setCookie).not.toHaveBeenCalled();
  });

  it("answers signed_out when there is no session token to end", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
    expect(await signOutEverywhere(OWNER)).toEqual({ ok: false, error: "signed_out" });
    expect(mocks.adminSignOut).not.toHaveBeenCalled();
  });

  it("is still ok when only clearing this browser's cookies failed: every session is already gone", async () => {
    mocks.signOut.mockResolvedValue({ error: authError(500, "unexpected_failure") });
    expect(await signOutEverywhere(OWNER)).toEqual({ ok: true });
  });

  it("logs the error code only, never the token", async () => {
    mocks.adminSignOut.mockResolvedValue({ data: null, error: authError(500, "unexpected_failure") });
    await signOutEverywhere(OWNER);
    const lines = logged.mock.calls.map((call: unknown[]) => call.join(" "));
    expect(lines).toEqual(["Sign-out everywhere failed: unexpected_failure"]);
    expect(lines.join("\n")).not.toContain(ACCESS);
  });
});
