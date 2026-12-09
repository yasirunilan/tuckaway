import { describe, expect, it } from "vitest";

import {
  APP_CODE_WINDOW_MS,
  APP_CODE_WRONG_AGAIN_MESSAGE,
  APP_CODE_WRONG_MESSAGE,
  appCodeSchema,
  appCodeTimedOut,
  isSessionGone,
  NEAR_LIMIT_MS,
  phoneLink,
  readCheckError,
  SETUP_CODE_WRONG_AGAIN_MESSAGE,
  SETUP_FRESH_MS,
  signedInAt,
  signInAge,
  tooOldForSetup,
  wrongCodeMessage,
} from "./second-step-state";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const secondsAgo = (seconds: number) => Math.floor(NOW / 1000) - seconds;
// A made-up base32 key, built from parts so that no secret scanner mistakes it for one.
const KEY = ["JBSW", "Y3DP", "EHPK", "3PXP"].join("").repeat(2);

describe("the app code", () => {
  it.each(["123456", " 123 456 ", "123 456", "​123456‍", "12 34 56\n"])("accepts %j as six digits, spaces and invisible characters dropped", (code) => {
    expect(appCodeSchema.parse(code)).toBe("123456");
  });

  it.each(["", "12345", "1234567", "12345a", "１２３４５６", "123-456", "+123456", "12345.6"])("refuses %j", (code) => {
    expect(appCodeSchema.safeParse(code).success).toBe(false);
  });
});

describe("when the email sign-in happened, from the token's amr", () => {
  it("is the earliest method's time, because an app code is added later", () => {
    expect(signedInAt([{ method: "totp", timestamp: secondsAgo(10) }, { method: "otp", timestamp: secondsAgo(600) }])).toBe((Math.floor(NOW / 1000) - 600) * 1000);
    expect(signInAge([{ method: "otp", timestamp: secondsAgo(60) }], NOW)).toBe(60_000);
  });

  it.each([undefined, null, "otp", [], [{ method: "otp" }], [{ method: "otp", timestamp: "123" }], [{ method: "otp", timestamp: -1 }], [null]])("is not known for %j", (amr) => {
    expect(signedInAt(amr)).toBeNull();
    expect(signInAge(amr, NOW)).toBeNull();
  });

  // USE-119: a Google sign-in's token says `oauth`; the window counts from it the same way.
  it("reads a Google sign-in's time too, and times its app-code step out after 15 minutes", () => {
    expect(signInAge([{ method: "oauth", timestamp: secondsAgo(60) }], NOW)).toBe(60_000);
    expect(signedInAt([{ method: "totp", timestamp: secondsAgo(10) }, { method: "oauth", timestamp: secondsAgo(300) }])).toBe((Math.floor(NOW / 1000) - 300) * 1000);
    expect(appCodeTimedOut([{ method: "oauth", timestamp: secondsAgo(14 * 60) }], NOW)).toBe(false);
    expect(appCodeTimedOut([{ method: "oauth", timestamp: secondsAgo(16 * 60) }], NOW)).toBe(true);
  });

  it("is never a negative age when the clocks differ", () => {
    expect(signInAge([{ method: "otp", timestamp: secondsAgo(-30) }], NOW)).toBe(0);
  });

  it("times the app-code step out after 15 minutes, and not when the time is not known", () => {
    expect(APP_CODE_WINDOW_MS).toBe(15 * 60 * 1000);
    expect(appCodeTimedOut([{ method: "otp", timestamp: secondsAgo(14 * 60) }], NOW)).toBe(false);
    expect(appCodeTimedOut([{ method: "otp", timestamp: secondsAgo(16 * 60) }], NOW)).toBe(true);
    expect(appCodeTimedOut(undefined, NOW)).toBe(false);
  });

  it("asks a setup for a sign-in in the last 10 minutes, and treats a time not known as old", () => {
    expect(SETUP_FRESH_MS).toBe(10 * 60 * 1000);
    expect(tooOldForSetup(NOW - 9 * 60_000, NOW)).toBe(false);
    expect(tooOldForSetup(NOW - 11 * 60_000, NOW)).toBe(true);
    expect(tooOldForSetup(null, NOW)).toBe(true);
    // A server error this close to the 15 minutes is read as the time limit.
    expect(NEAR_LIMIT_MS).toBe(14 * 60 * 1000);
  });
});

describe("the sign-in service's answers to a code", () => {
  it.each([
    [{ code: "mfa_verification_failed", status: 422 }, "wrong"],
    [{ code: "over_request_rate_limit", status: 429 }, "busy"],
    [{ code: "mfa_ip_address_mismatch", status: 422 }, "busy"],
    [{ code: "mfa_challenge_expired", status: 422 }, "busy"],
    [{ code: "mfa_factor_not_found", status: 422 }, "factor_gone"],
    [{ code: "session_not_found", status: 403 }, "gone"],
    [{ code: "bad_jwt", status: 401 }, "gone"],
    [{ status: 403 }, "gone"],
    [{ name: "AuthSessionMissingError" }, "gone"],
    [{ name: "AuthRetryableFetchError", status: 500 }, "server_error"],
    [{ code: "unexpected_failure", status: 500 }, "server_error"],
    [{ name: "AuthRetryableFetchError", status: 0 }, "failed"],
    [{ code: "something_new", status: 400 }, "failed"],
    [null, "failed"],
  ])("reads %j as %s", (error, answer) => {
    expect(readCheckError(error)).toBe(answer);
  });

  it("does not take a missing permission for a gone session", () => {
    expect(isSessionGone({ code: "mfa_verification_failed", status: 422 })).toBe(false);
    expect(isSessionGone(undefined)).toBe(false);
  });
});

describe("the wrong-code words", () => {
  it("say it again differently the second time, in the sheet or on the sign-in step", () => {
    expect(wrongCodeMessage(1)).toBe(APP_CODE_WRONG_MESSAGE);
    expect(wrongCodeMessage(2)).toBe(APP_CODE_WRONG_AGAIN_MESSAGE);
    expect(wrongCodeMessage(3, SETUP_CODE_WRONG_AGAIN_MESSAGE)).toBe(SETUP_CODE_WRONG_AGAIN_MESSAGE);
    // The code changes every 30 seconds: never "the same code".
    for (const words of [APP_CODE_WRONG_MESSAGE, APP_CODE_WRONG_AGAIN_MESSAGE, SETUP_CODE_WRONG_AGAIN_MESSAGE]) expect(words).not.toMatch(/same code/);
  });
});

// Decision 85, with the architect's condition 2: the service's own address,
// only when it carries exactly the key returned beside it.
describe("the one-tap link on phones", () => {
  const uri = (query: string, path = "/Tuckaway:owner@example.com") => `otpauth://totp${path}?${query}`;

  it("is the service's address when it holds exactly the key", () => {
    const address = uri(`algorithm=SHA1&digits=6&issuer=Tuckaway&period=30&secret=${KEY}`);
    expect(phoneLink(address, KEY)).toBe(address);
  });

  it.each([
    ["another key", uri("secret=AAAAAAAAAAAAAAAA&issuer=Tuckaway")],
    ["two keys", uri(`secret=${KEY}&secret=${KEY}`)],
    ["no key", uri("issuer=Tuckaway")],
    ["another kind", `otpauth://hotp/Tuckaway:x?secret=${KEY}`],
    ["another scheme", `https://example.com/totp?secret=${KEY}`],
    ["an intent address", `intent://totp/x?secret=${KEY}#Intent;scheme=otpauth;end`],
    ["a script address", `javascript:alert(1)//?secret=${KEY}`],
    ["no label", uri(`secret=${KEY}`, "")],
    ["a fragment", `${uri(`secret=${KEY}`)}#x`],
    ["a user part", `otpauth://user@totp/x?secret=${KEY}`],
    ["something that is not an address", "not an address"],
  ])("is not offered for %s", (_name, address) => {
    expect(phoneLink(address, KEY)).toBeNull();
  });
});
