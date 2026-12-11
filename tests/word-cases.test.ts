import { describe, expect, it } from "vitest";

import { keeps2047ByteWord, KEEPS_2047_BYTE_WORD_FROM, serverVersionNum } from "./fixtures/word-cases";

// The Postgres releases that keep a token of exactly 2,047 bytes, as the
// cutter does, and those that leave it out (USE-135, USE-152).
// tests/db/words-parity.test.ts compares such tokens only on a stack that
// keeps them. No stack: the parity test checks the format against the
// stack's own two settings, and this rule against what the stack does.

describe("the parity test's Postgres release for a token of exactly 2,047 bytes", () => {
  it("reads a release as server_version_num gives it, major * 10000 + minor", () => {
    expect(serverVersionNum("17.6")).toBe(170006);
    expect(serverVersionNum("17.11")).toBe(170011);
    expect(serverVersionNum("17.12")).toBe(170012);
    expect(serverVersionNum("18.0")).toBe(180000);
    expect(serverVersionNum("17.12 (Debian 17.12-1.pgdg120+1)")).toBe(170012);
    expect(() => serverVersionNum("devel")).toThrow("Not a Postgres release: devel");
  });

  it("is 17.12 in Postgres 17, so 17.6 to 17.11 leave the token out and 17.12 keeps it", () => {
    // ts_parse.c tests `lenlemm >= MAXSTRLEN` up to REL_17_11 and `>` from
    // REL_17_12. Every 17.x is below 171200, so that number would never
    // compare such a token directly.
    expect(KEEPS_2047_BYTE_WORD_FROM.get(17)).toBe(170012);
    expect(["17.0", "17.6", "17.11", "17.12", "17.13"].map((version) => keeps2047ByteWord(serverVersionNum(version)))).toEqual([
      false,
      false,
      false,
      true,
      true,
    ]);
  });

  it("is 18.7 in Postgres 18, so 18.0 to 18.6 leave the token out, though their numbers are above 17.12's", () => {
    // ts_parse.c tests `>=` up to REL_18_6 and `>` from REL_18_7.
    expect(KEEPS_2047_BYTE_WORD_FROM.get(18)).toBe(180007);
    expect(["18.0", "18.1", "18.6", "18.7", "18.8"].map((version) => keeps2047ByteWord(serverVersionNum(version)))).toEqual([
      false,
      false,
      false,
      true,
      true,
    ]);
  });

  it("refuses a major release whose rule it does not know, naming it", () => {
    for (const version of ["16.9", "19.0", "20.1"]) {
      expect(() => keeps2047ByteWord(serverVersionNum(version)), version).toThrow(
        `Postgres ${version.split(".")[0]} (server_version_num ${serverVersionNum(version)}) is not in KEEPS_2047_BYTE_WORD_FROM`,
      );
    }
  });
});
