import { describe, expect, it } from "vitest";

import {
  afterSignInCookie,
  callbackAddress,
  GOOGLE_AGAIN,
  GOOGLE_NOTICES,
  googleNoticeOf,
  googleNoticePath,
  googleStartPath,
  isSupabaseAuthorizeUrl,
  isVerifierCookie,
  noticeForCallbackError,
  verifierCookieName,
} from "./google";

// "Continue with Google", stage 1 (USE-119): the pure parts.

const PROJECT = "https://abcdefghijklmnopqrst.supabase.co";

describe("the notices after Google", () => {
  it("are exactly docs/DESIGN.md's words", () => {
    expect(GOOGLE_NOTICES).toEqual({
      no_account: {
        first: "No Tuckaway account uses this Google address.",
        second: "Try a different Google account, or sign in with an email code to the address your account uses.",
      },
      cancelled: { first: "Google sign-in was cancelled.", second: null },
      failed: {
        first: "Google sign-in didn't work.",
        second: "It works only with a Gmail or Google Workspace address that already has a Tuckaway account. Try again, or sign in with an email code.",
      },
      // docs/DESIGN.md, "Limits", section 8 (USE-116).
      stopped: { first: "This account can't sign in.", second: "If you think this is a mistake, ask whoever runs this Tuckaway." },
      // USE-106: true for a new account at the cap and for one that already counts. The designer's words, 16 December 2026.
      no_room: {
        first: "Tuckaway couldn't sign you in just now.",
        second: "If you already have an account, try again. If you're new, Tuckaway isn't taking new accounts right now.",
      },
    });
  });

  it.each(["no_account", "cancelled", "failed", "stopped", "no_room"])("reads %s from the address", (value) => {
    expect(googleNoticeOf(value)).toBe(value);
  });

  it.each([null, undefined, "", "Failed", "refused", "toString", "__proto__", "constructor", "valueOf", 1, ["failed"], { failed: 1 }])("reads nothing from %s", (value) => {
    expect(googleNoticeOf(value)).toBeNull();
  });

  it("maps Supabase's error codes to a fixed notice, and anything else to failed", () => {
    expect(noticeForCallbackError("server_error", "signup_disabled")).toBe("no_account");
    expect(noticeForCallbackError(null, "signup_disabled")).toBe("no_account");
    expect(noticeForCallbackError("access_denied", null)).toBe("cancelled");
    expect(noticeForCallbackError(null, "access_denied")).toBe("cancelled");
    // An account the owner stopped (USE-116), however the service words the error beside it.
    expect(noticeForCallbackError("access_denied", "user_banned")).toBe("stopped");
    expect(noticeForCallbackError("server_error", "user_banned")).toBe("stopped");
    for (const [error, code] of [
      ["server_error", "unexpected_failure"],
      ["invalid_request", "bad_oauth_callback"],
      ["invalid_request", "bad_oauth_state"],
      ["server_error", "flow_state_expired"],
      [null, "provider_disabled"],
      ["x", null],
      ["", ""],
      ["<script>", "<b>"],
    ] as const) {
      expect(noticeForCallbackError(error, code), `${error} ${code}`).toBe("failed");
    }
  });

  it("goes back to sign-in with the notice, keeping where the sign-in leads", () => {
    expect(googleNoticePath("/", "failed")).toBe("/sign-in?google=failed");
    expect(googleNoticePath("/settings#sign-in", "cancelled")).toBe("/sign-in?next=%2Fsettings%23sign-in&google=cancelled");
  });
});

describe("the link and the return address", () => {
  it("starts at /sign-in/google, carrying next only when there is one", () => {
    expect(googleStartPath("")).toBe("/sign-in/google");
    expect(googleStartPath("/")).toBe("/sign-in/google");
    expect(googleStartPath("/share?id=x")).toBe("/sign-in/google?next=%2Fshare%3Fid%3Dx");
    // Whatever the page was given is encoded; the start step checks it.
    expect(googleStartPath("https://evil.example/&x=1")).toBe("/sign-in/google?next=https%3A%2F%2Fevil.example%2F%26x%3D1");
  });

  // USE-389: a press that was sent back once, and the page it was sent back to.
  it("says again after a press was sent back, keeping next, and the page shows no notice for it", () => {
    expect(googleStartPath("", true)).toBe("/sign-in/google?google=again");
    expect(googleStartPath("/settings", true)).toBe("/sign-in/google?next=%2Fsettings&google=again");
    expect(googleNoticePath("/settings", GOOGLE_AGAIN)).toBe("/sign-in?next=%2Fsettings&google=again");
    expect(googleNoticeOf(GOOGLE_AGAIN)).toBeNull();
  });

  it("returns to the callback on the address the visitor used, with nothing else in it", () => {
    expect(callbackAddress("https://app.example.com")).toBe("https://app.example.com/sign-in/google/callback");
  });
});

describe("the authorize address", () => {
  it("is accepted only on the project's own origin and path", () => {
    expect(isSupabaseAuthorizeUrl(`${PROJECT}/auth/v1/authorize?provider=google&code_challenge=x`, PROJECT)).toBe(true);
    expect(isSupabaseAuthorizeUrl("http://127.0.0.1:54321/auth/v1/authorize?provider=google", "http://127.0.0.1:54321")).toBe(true);
  });

  it.each([
    "https://accounts.google.com/o/oauth2/v2/auth",
    "https://evil.example/auth/v1/authorize",
    "https://abcdefghijklmnopqrst.supabase.co.evil.example/auth/v1/authorize",
    "http://abcdefghijklmnopqrst.supabase.co/auth/v1/authorize",
    "https://abcdefghijklmnopqrst.supabase.co:444/auth/v1/authorize",
    "https://other1234567890abcdef.supabase.co/auth/v1/authorize",
    "https://abcdefghijklmnopqrst.supabase.co/auth/v1/token",
    "https://abcdefghijklmnopqrst.supabase.co/auth/v1/authorize/x",
    "https://user:pass@abcdefghijklmnopqrst.supabase.co/auth/v1/authorize",
    "//abcdefghijklmnopqrst.supabase.co/auth/v1/authorize",
    "/auth/v1/authorize",
    "javascript:alert(1)",
    "",
  ])("refuses %s", (url) => {
    expect(isSupabaseAuthorizeUrl(url, PROJECT)).toBe(false);
  });

  it("refuses something that is not a string", () => {
    expect(isSupabaseAuthorizeUrl(undefined, PROJECT)).toBe(false);
    expect(isSupabaseAuthorizeUrl(null, PROJECT)).toBe(false);
  });
});

describe("the cookies", () => {
  it("carries next in a __Host- cookie in production: HttpOnly, Secure, Lax, the whole site, ten minutes, no domain", () => {
    const cookie = afterSignInCookie(true);
    expect(cookie.name).toBe("__Host-tuckaway-after-sign-in");
    expect(cookie.options).toEqual({ httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 600 });
  });

  it("drops the prefix and Secure together under next dev and in tests", () => {
    const cookie = afterSignInCookie(false);
    expect(cookie.name).toBe("tuckaway-after-sign-in");
    expect(cookie.options).toMatchObject({ secure: false, sameSite: "lax", path: "/" });
  });

  const BASE = "__Host-tuckaway-auth-token";
  it.each([
    `${BASE}-code-verifier`,
    `${BASE}-code-verifier.0`,
    `${BASE}-flows-code-verifier`,
    `${BASE}-flow-0123456789abcdef0123456789abcdef-code-verifier`,
    `${BASE}-flow-0123456789abcdef0123456789abcdef-code-verifier.1`,
  ])("knows %s for a verifier", (name) => {
    expect(isVerifierCookie(name, BASE)).toBe(true);
  });

  it.each([
    BASE,
    `${BASE}.0`,
    `${BASE}-code-verifierx`,
    `${BASE}-flow--code-verifier`,
    `${BASE}-flow-short-code-verifier`,
    `${BASE}-flow-a.b.c.d.e.f.g.h-code-verifier`,
    `tuckaway-auth-token-code-verifier`,
    `x${BASE}-code-verifier`,
    "__Host-tuckaway-after-sign-in",
    "__Host-tuckaway-session-ended",
  ])("does not take %s for a verifier", (name) => {
    expect(isVerifierCookie(name, BASE)).toBe(false);
  });

  it("names the verifier the exchange reads", () => {
    expect(verifierCookieName(BASE)).toBe("__Host-tuckaway-auth-token-code-verifier");
  });
});
