import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { generateToken, hashToken, isTokenShaped, namesBearerScheme } from "./format";

describe("generateToken", () => {
  it("makes tka_ plus 43 base64url characters, which is 32 bytes", () => {
    const token = generateToken();
    expect(token).toMatch(/^tka_[A-Za-z0-9_-]{43}$/);
    expect(token).toHaveLength(47);
    expect(Buffer.from(token.slice(4), "base64url")).toHaveLength(32);
  });

  it("never repeats and uses the whole alphabet", () => {
    const tokens = Array.from({ length: 500 }, generateToken);
    expect(new Set(tokens).size).toBe(500);
    // 500 tokens hold 21,000 full random characters (the last one of each
    // carries only four bits and is left out). A generator stuck on a few
    // values, or one that skipped part of the alphabet, would not show all 64.
    expect(new Set(tokens.flatMap((token) => [...token.slice(4, 46)])).size).toBe(64);
  });

  it("always passes its own shape check", () => {
    for (let n = 0; n < 200; n += 1) expect(isTokenShaped(generateToken())).toBe(true);
  });
});

describe("isTokenShaped", () => {
  const good = `tka_${"A".repeat(43)}`;

  it("accepts a well-formed token", () => {
    expect(isTokenShaped(good)).toBe(true);
    expect(isTokenShaped(`tka_${"a-_0".repeat(10)}abc`)).toBe(true);
  });

  it.each([
    ["an empty string", ""],
    ["the prefix alone", "tka_"],
    ["one character short", good.slice(0, -1)],
    ["one character long", `${good}A`],
    ["another prefix", `tkb_${"A".repeat(43)}`],
    ["a prefix in capitals", `TKA_${"A".repeat(43)}`],
    ["a character outside base64url", `tka_${"A".repeat(42)}+`],
    ["padding", `tka_${"A".repeat(42)}=`],
    ["a space in front", ` ${good}`],
    ["a line break after", `${good}\n`],
    ["a second line", `${good}\n${good}`],
    ["a stored hash", "a".repeat(64)],
  ])("refuses %s", (_name, value) => {
    expect(isTokenShaped(value)).toBe(false);
  });

  it.each([undefined, null, 7, {}, [good]])("refuses a non-string (%j)", (value) => {
    expect(isTokenShaped(value)).toBe(false);
  });
});

describe("hashToken", () => {
  it("is the lowercase hex SHA-256 of the whole token, prefix included", () => {
    const token = `tka_${"B".repeat(43)}`;
    expect(hashToken(token)).toBe(createHash("sha256").update(token).digest("hex"));
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(token)).not.toBe(hashToken(token.slice(4)));
  });

  it("gives a different hash for a token that differs in one character", () => {
    expect(hashToken(`tka_${"B".repeat(43)}`)).not.toBe(hashToken(`tka_${"B".repeat(42)}C`));
  });
});

describe("namesBearerScheme", () => {
  it("is true for the Bearer scheme in any case, whatever follows the word", () => {
    for (const header of ["Bearer tka_x", "bearer x", "BEARER", "Bearer", "Bearer,x", "Bearer  x y", "  Bearer x"]) {
      expect(namesBearerScheme(header), header).toBe(true);
    }
  });

  it("is false for another scheme, a longer word, or no header", () => {
    for (const header of ["Basic dXNlcjpwYXNz", "Bearerx y", "Bearer-x", "Token x", "tka_x", "", null, undefined]) {
      expect(namesBearerScheme(header), String(header)).toBe(false);
    }
  });
});
