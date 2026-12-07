import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyOtp: vi.fn(),
  signOut: vi.fn(),
  getSession: vi.fn(),
  adminSignOut: vi.fn(),
  checkCaller: vi.fn(),
  requireUser: vi.fn(),
  redirect: vi.fn((to: string): never => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("./session", () => ({ requireUser: mocks.requireUser }));
vi.mock("./caller", () => ({ checkCaller: mocks.checkCaller }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { verifyOtp: mocks.verifyOtp, signOut: mocks.signOut, getSession: mocks.getSession, admin: { signOut: mocks.adminSignOut } },
  }),
}));

import * as actions from "./actions";
import { signOut, signOutEverywhere, verifyCode } from "./actions";
import { CODE_FORMAT_MESSAGE, SIGN_IN_BUSY_MESSAGE, WRONG_CODE_MESSAGE } from "./sign-in-state";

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
  it("are exactly these three: none asks for a code", () => {
    expect(Object.keys(actions).sort()).toEqual(["signOut", "signOutEverywhere", "verifyCode"]);
  });
});

describe("verifyCode", () => {
  const verify = (fields: Record<string, string>) => verifyCode({}, form(fields));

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

  it("never sends a code for a malformed address", async () => {
    expect(await verify({ email: "nope", code: CODE })).toEqual({ error: WRONG_CODE_MESSAGE });
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it("gives one generic message when the sign-in service refuses the code", async () => {
    mocks.verifyOtp.mockResolvedValue({ data: { session: null }, error: { code: "otp_expired", message: "Token has expired" } });
    expect(await verify({ email: EMAIL, code: CODE })).toEqual({ error: WRONG_CODE_MESSAGE });
    expect(mocks.verifyOtp).toHaveBeenCalledExactlyOnceWith({ email: EMAIL, token: CODE, type: "email" });
    expect(mocks.redirect).not.toHaveBeenCalled();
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
      mocks.verifyOtp.mockResolvedValue({ data: { session: { access_token: "t" } }, error: null });
    });

    it("goes to the home page by default", async () => {
      await expect(verify({ email: EMAIL, code: CODE })).rejects.toThrow("REDIRECT:/");
      expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith("/");
    });

    it("goes back to the page the owner first asked for", async () => {
      await expect(verify({ email: EMAIL, code: CODE, next: "/items/1?x=1" })).rejects.toThrow("REDIRECT:/items/1?x=1");
    });

    it.each(["https://evil.example", "//evil.example", "/\\evil.example", "/%2F%2Fevil.example", "/sign-in"])(
      "ignores the unsafe return address %j",
      async (next) => {
        await expect(verify({ email: EMAIL, code: CODE, next })).rejects.toThrow("REDIRECT:/");
        expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith("/");
      },
    );
  });
});

describe("signOut", () => {
  it("checks the session, ends this browser's session only, and goes to sign-in", async () => {
    mocks.signOut.mockResolvedValue({ error: null });
    await expect(signOut()).rejects.toThrow("REDIRECT:/sign-in");
    expect(mocks.requireUser).toHaveBeenCalledOnce();
    expect(mocks.signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
  });

  it("does nothing for a visitor who is not signed in", async () => {
    mocks.requireUser.mockRejectedValue(new Error("REDIRECT:/sign-in"));
    await expect(signOut()).rejects.toThrow("REDIRECT:/sign-in");
    expect(mocks.signOut).not.toHaveBeenCalled();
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
  });

  it.each(["forbidden", "signed_out", "account_changed"] as const)("refuses, and ends nothing, when the caller is refused (%s)", async (refused) => {
    mocks.checkCaller.mockResolvedValue({ refused });
    expect(await signOutEverywhere(OWNER)).toEqual({ ok: false, error: refused });
    expect(mocks.adminSignOut).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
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
  });

  it("answers failed when the call throws", async () => {
    mocks.adminSignOut.mockRejectedValue(new TypeError("fetch failed"));
    expect(await signOutEverywhere(OWNER)).toEqual({ ok: false, error: "failed" });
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
