import { randomInt } from "node:crypto";

import { describe, expect, it } from "vitest";

import { makeReviewCode } from "../../../scripts/review-code-new.mjs";

import { REVIEW_CODE_LENGTH, REVIEW_EMAIL_SETTING, ReviewSettingError, reviewSettings } from "./review-settings";

// The review sign-in's two settings (USE-110), as next.config.ts checks them
// when the app is built and when it starts. Every code here is made up at run
// time, and none is printed.

const ADDRESS = "review+tuck@example.com";
const digits = (count: number) => Array.from({ length: count }, () => String(randomInt(10))).join("");

/** The error the settings give, checked to name a setting and to hold none of the values. */
function refusal(env: Record<string, string | undefined>): string {
  let caught: unknown;
  try {
    reviewSettings(env);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ReviewSettingError);
  const message = (caught as Error).message;
  expect(message).toMatch(/^REVIEW_ACCOUNT_(EMAIL|CODE) is not usable: .*\. See \.env\.example\.$/);
  for (const value of Object.values(env)) if (value && value.trim().length > 3) expect(message).not.toContain(value.trim());
  return message;
}

describe("the review settings", () => {
  it("are off with the code blank, whatever the address says", () => {
    for (const code of [undefined, "", "   ", "\n"]) {
      expect(reviewSettings({ REVIEW_ACCOUNT_CODE: code })).toBeNull();
      expect(reviewSettings({ REVIEW_ACCOUNT_EMAIL: ADDRESS, REVIEW_ACCOUNT_CODE: code })).toBeNull();
      expect(reviewSettings({ REVIEW_ACCOUNT_EMAIL: "not an address", REVIEW_ACCOUNT_CODE: code })).toBeNull();
    }
    expect(reviewSettings({})).toBeNull();
  });

  it("give the address as the sign-in page sends one, and the code, when both are usable", () => {
    const code = digits(24);
    expect(REVIEW_CODE_LENGTH).toBe(24);
    expect(REVIEW_EMAIL_SETTING).toBe("REVIEW_ACCOUNT_EMAIL");
    expect(reviewSettings({ REVIEW_ACCOUNT_EMAIL: ADDRESS, REVIEW_ACCOUNT_CODE: code })).toEqual({ email: ADDRESS, code });
    // Trimmed, and the address in lower case.
    expect(reviewSettings({ REVIEW_ACCOUNT_EMAIL: "  Review+Tuck@Example.COM \n", REVIEW_ACCOUNT_CODE: ` ${code}\n` })).toEqual({ email: ADDRESS, code });
  });

  it("accept what pnpm review-code:new makes", () => {
    for (let i = 0; i < 20; i += 1) {
      const code = makeReviewCode();
      expect(reviewSettings({ REVIEW_ACCOUNT_EMAIL: ADDRESS, REVIEW_ACCOUNT_CODE: code })).toEqual({ email: ADDRESS, code });
    }
  });

  it("stop the start when the code is set and the address is blank", () => {
    for (const address of [undefined, "", "  "]) {
      expect(refusal({ REVIEW_ACCOUNT_EMAIL: address, REVIEW_ACCOUNT_CODE: digits(24) })).toMatch(/^REVIEW_ACCOUNT_EMAIL is not usable: it is blank while REVIEW_ACCOUNT_CODE is set/);
    }
  });

  it.each(["review", "review@", "@example.net", "two@example.net, three@example.net", "review @example.net", `${"a".repeat(250)}@example.net`])(
    "stop the start when the address %j is not one email address",
    (address) => {
      expect(refusal({ REVIEW_ACCOUNT_EMAIL: address, REVIEW_ACCOUNT_CODE: digits(24) })).toMatch(/^REVIEW_ACCOUNT_EMAIL is not usable: it must be one email address/);
    },
  );

  it.each([
    ["23 digits", () => digits(23)],
    ["25 digits", () => digits(25)],
    ["10 digits, as an emailed code", () => digits(10)],
    ["a letter among the digits", () => `${digits(23)}a`],
    ["spaces inside", () => `${digits(12)} ${digits(12)}`],
    ["a dash inside", () => `${digits(12)}-${digits(12)}`],
    ["digits of another script", () => "١٢٣٤٥٦٧٨٩٠١٢٣٤٥٦٧٨٩٠١٢٣٤"],
    ["full-width digits", () => "１２３４５６７８９０１２３４５６７８９０１２３４"],
    ["a sign in front", () => `+${digits(23)}`],
  ])("stop the start when the code has %s", (_name, make) => {
    expect(refusal({ REVIEW_ACCOUNT_EMAIL: ADDRESS, REVIEW_ACCOUNT_CODE: make() })).toMatch(/^REVIEW_ACCOUNT_CODE is not usable: it must be exactly 24 digits/);
  });

  it("check the address before the code, so one fix at a time is asked for", () => {
    expect(refusal({ REVIEW_ACCOUNT_EMAIL: "review", REVIEW_ACCOUNT_CODE: digits(10) })).toMatch(/^REVIEW_ACCOUNT_EMAIL /);
  });
});
