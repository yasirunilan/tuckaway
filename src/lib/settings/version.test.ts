import { describe, expect, it } from "vitest";

import { microsOf, rankOf } from "./version";

describe("microsOf", () => {
  it("reads the forms Postgres writes, to the microsecond", () => {
    const base = Date.parse("2026-12-06T06:20:26Z") * 1000;
    expect(microsOf("2026-12-06T06:20:26+00:00")).toBe(base);
    expect(microsOf("2026-12-06T06:20:26.7+00:00")).toBe(base + 700_000);
    expect(microsOf("2026-12-06T06:20:26.711123+00:00")).toBe(base + 711_123);
    expect(microsOf("2026-12-06T06:20:26.711123Z")).toBe(base + 711_123);
    expect(microsOf("2026-12-06T08:20:26.711123+02")).toBe(base + 711_123);
    expect(microsOf("2026-12-06T08:20:26.711123+0200")).toBe(base + 711_123);
  });

  it.each(["", "yesterday", "2026-12-06", "2026-12-06T06:20:26.7111234+00:00", "2026-13-06T06:20:26+00:00"])("is null for %j", (text) => {
    expect(microsOf(text)).toBeNull();
  });
});

describe("rankOf", () => {
  it("puts not known below no row, no row below any written time, and later times higher", () => {
    const ranks = [rankOf(null, null), rankOf(false, null), rankOf(true, "2026-12-06T06:20:26.711123+00:00"), rankOf(false, "2026-12-06T06:20:26.711124+00:00")];
    expect([...ranks].sort((x, y) => x - y)).toEqual(ranks);
    expect(new Set(ranks).size).toBe(4);
  });

  it("treats a time it cannot read like no row", () => {
    expect(rankOf(true, "not a time")).toBe(rankOf(true, null));
  });
});
