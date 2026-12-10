import { describe, expect, it } from "vitest";

import { KEEPS_2047_BYTE_WORD_FROM, serverVersionNum } from "./fixtures/word-cases";

// The Postgres release from which tests/db/words-parity.test.ts compares a
// token of exactly 2,047 bytes directly, and before which it expects the
// stack to leave it out (USE-135). No stack: the parity test checks the
// format against the stack's own two settings.

describe("the parity test's Postgres release for a token of exactly 2,047 bytes", () => {
  it("reads a release as server_version_num gives it, major * 10000 + minor", () => {
    expect(serverVersionNum("17.6")).toBe(170006);
    expect(serverVersionNum("17.11")).toBe(170011);
    expect(serverVersionNum("17.12")).toBe(170012);
    expect(serverVersionNum("18.0")).toBe(180000);
    expect(serverVersionNum("17.12 (Debian 17.12-1.pgdg120+1)")).toBe(170012);
    expect(() => serverVersionNum("devel")).toThrow("Not a Postgres release: devel");
  });

  it("is 17.12, so 17.6 to 17.11 leave the token out and 17.12 keeps it", () => {
    // ts_parse.c tests `lenlemm >= MAXSTRLEN` up to REL_17_11 and `>` from
    // REL_17_12. Every 17.x is below 171200, so that number would never
    // compare such a token directly.
    expect(KEEPS_2047_BYTE_WORD_FROM).toBe(170012);
    expect(["17.6", "17.11", "17.12", "17.13"].map((version) => serverVersionNum(version) >= KEEPS_2047_BYTE_WORD_FROM)).toEqual([false, false, true, true]);
  });
});
