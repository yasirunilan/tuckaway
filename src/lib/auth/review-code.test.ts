import { randomInt, timingSafeEqual } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reviewPair, reviewSignInOn } from "./review-code";

// Which sign-ins are the review pair (USE-110, threat 196). Every code here is
// made up at run time, and none is printed.

const ADDRESS = "review+tuck@example.com";
const OTHER = "owner@example.com";
const digits = (count: number) => Array.from({ length: count }, () => String(randomInt(10))).join("");
/** The code with one digit changed. */
const oneDigitOff = (code: string, place: number) => `${code.slice(0, place)}${(Number(code[place]) + 1) % 10}${code.slice(place + 1)}`;

let code: string;
let env: Record<string, string>;
let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  code = digits(24);
  env = { REVIEW_ACCOUNT_EMAIL: ADDRESS, REVIEW_ACCOUNT_CODE: code };
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  logged.mockRestore();
});

describe("the review pair", () => {
  it("is the review address with the review code, and answers the settings' address", () => {
    expect(reviewPair(ADDRESS, code, { env })).toBe(ADDRESS);
  });

  it("is nothing while the code's setting is blank", () => {
    for (const blank of [{}, { REVIEW_ACCOUNT_EMAIL: ADDRESS }, { REVIEW_ACCOUNT_EMAIL: ADDRESS, REVIEW_ACCOUNT_CODE: "  " }]) {
      expect(reviewPair(ADDRESS, code, { env: blank })).toBeNull();
      expect(reviewSignInOn({ env: blank })).toBe(false);
    }
    expect(reviewSignInOn({ env })).toBe(true);
  });

  it("is never the code with another address", () => {
    expect(reviewPair(OTHER, code, { env })).toBeNull();
    expect(reviewPair("review@example.com", code, { env })).toBeNull();
    expect(reviewPair(`${ADDRESS}.evil.example`, code, { env })).toBeNull();
  });

  it("is never the review address with another code", () => {
    expect(reviewPair(ADDRESS, digits(24), { env })).toBeNull();
    expect(reviewPair(ADDRESS, digits(10), { env })).toBeNull();
    expect(reviewPair(ADDRESS, code.slice(0, 23), { env })).toBeNull();
    expect(reviewPair(ADDRESS, `${code}0`, { env })).toBeNull();
    for (const place of [0, 12, 23]) expect(reviewPair(ADDRESS, oneDigitOff(code, place), { env })).toBeNull();
    expect(reviewPair(ADDRESS, "", { env })).toBeNull();
    expect(reviewPair(ADDRESS, undefined, { env })).toBeNull();
    expect(reviewPair(ADDRESS, 123, { env })).toBeNull();
  });

  // The sign-in page sends the address trimmed and in lower case (emailSchema),
  // and the settings' address is read the same way.
  it("matches with capitals or spaces in either address, and spaces or invisible characters in the code", () => {
    expect(reviewPair(ADDRESS, code, { env: { ...env, REVIEW_ACCOUNT_EMAIL: "  Review+TUCK@Example.com " } })).toBe(ADDRESS);
    for (const typed of [` ${code} `, `${code.slice(0, 12)} ${code.slice(12)}`, `${code.slice(0, 8)}​${code.slice(8, 16)}­${code.slice(16)}`, `\r\n${code}\t`]) {
      expect(reviewPair(ADDRESS, typed, { env })).toBe(ADDRESS);
    }
  });

  // How long it takes must not say which of the two differs.
  it("always runs both comparisons, in constant time, on digests of the same length", () => {
    const compare = vi.fn((a: Buffer, b: Buffer) => timingSafeEqual(a, b));
    for (const [email, typed] of [
      [ADDRESS, code],
      [OTHER, code],
      [ADDRESS, digits(24)],
      [OTHER, digits(3)],
    ] as const) {
      compare.mockClear();
      reviewPair(email, typed, { env, compare });
      expect(compare).toHaveBeenCalledTimes(2);
      for (const [a, b] of compare.mock.calls) {
        expect(a).toHaveLength(32);
        expect(b).toHaveLength(32);
      }
    }
  });

  it("is nothing, logs one line once and never a value, when the settings can't be used", () => {
    const broken = { REVIEW_ACCOUNT_EMAIL: "not an address", REVIEW_ACCOUNT_CODE: code };
    expect(reviewPair(ADDRESS, code, { env: broken })).toBeNull();
    expect(reviewSignInOn({ env: broken })).toBe(false);
    // The first unusable read in this file: one line for the two calls.
    const lines = logged.mock.calls.map((call: unknown[]) => String(call[0]));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({ source: "auth", event: "review_settings", outcome: "unusable" });
    expect(lines[0]).not.toContain(code);
  });

  it("logs nothing on any answer", () => {
    reviewPair(ADDRESS, code, { env });
    reviewPair(OTHER, code, { env });
    reviewPair(ADDRESS, digits(24), { env });
    expect(logged).not.toHaveBeenCalled();
  });
});
