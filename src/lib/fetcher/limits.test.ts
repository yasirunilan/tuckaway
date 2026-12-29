import { describe, expect, it } from "vitest";

import { FETCH_LIMITS } from "./types";

// The tests that show a page being cut compare it with `FETCH_LIMITS`, so
// they move with a limit that is changed by accident. This one holds each
// limit to its number (USE-378). They are the numbers docs/ARCHITECTURE.md
// gives, under "Limits" and "Parsing limits": to change one, change it there
// and here too.
describe("the fetcher's limits", () => {
  it("are exactly these", () => {
    expect(FETCH_LIMITS).toEqual({
      maxUrlLength: 2_048,
      maxRedirects: 5,
      totalTimeoutMs: 10_000,
      // 2 MiB, after decompression and before it.
      maxBodyBytes: 2_097_152,
      maxWireBytes: 2_097_152,
      maxTextChars: 200_000,
      maxTitleChars: 500,
      maxDescriptionChars: 1_000,
      maxParseNodes: 100_000,
      maxParseMs: 2_000,
    });
  });
});
