import { describe, expect, it } from "vitest";

import { decodeCursor, encodeCursor, isCursorTime, toCursorTime } from "./cursor";

const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const AT = "2026-12-05T09:24:52.464123Z";
const ZERO_ID = "00000000-0000-4000-8000-000000000000";

describe("cursor", () => {
  it("comes back as it went out", () => {
    expect(decodeCursor(encodeCursor({ createdAt: AT, id: ID }))).toEqual({ createdAt: AT, id: ID });
  });

  it.each([`2026-12-05T09:24:52.000000Z~${ID}`, `2028-02-29T23:59:59.999999Z~${ID}`, `1970-01-01T00:00:00.000000Z~${ID}`, `2999-12-31T23:59:59.999999Z~${ID}`])(
    "accepts %s",
    (text) => {
      expect(decodeCursor(text)).not.toBeNull();
    },
  );

  // Each of these fits a loose "looks like a timestamp" check, and the
  // database refuses every one of them. They were answered with a 500.
  it.each([
    "0000-01-01T00:00:00Z",
    "2026-02-30T00:00:00Z",
    "2026-04-31T13:00:00Z",
    "2027-02-29T13:00:00Z",
    "2026-12-05T13:00:00+23:59",
    "2026-12-05T13:00:00-16:00",
  ])("refuses the impossible time %s, also when written in the cursor's own form", (time) => {
    expect(decodeCursor(`${time}~${ZERO_ID}`)).toBeNull();
    const own = `${time.slice(0, 19)}.000000Z`;
    // The last two are real moments once the offset is gone; the rest are not.
    expect(decodeCursor(`${own}~${ZERO_ID}`) === null).toBe(!time.startsWith("2026-12-05"));
  });

  // One moment has one cursor. Other ways of writing it are refused.
  it.each([
    ["no fraction", "2026-12-05T09:24:52Z"],
    ["a short fraction", "2026-12-05T09:24:52.1Z"],
    ["a long fraction", "2026-12-05T09:24:52.4641234Z"],
    ["an offset of zero", "2026-12-05T09:24:52.464123+00:00"],
    ["another offset", "2026-12-05T09:24:52.464123-05:30"],
    ["a small z", "2026-12-05T09:24:52.464123z"],
    ["a small t", "2026-12-05t09:24:52.464123Z"],
    ["a space", "2026-12-05 09:24:52.464123Z"],
    ["no zone", "2026-12-05T09:24:52.464123"],
    ["hour 24", "2026-12-05T24:00:00.000000Z"],
    ["minute 60", "2026-12-05T09:60:00.000000Z"],
    ["second 60", "2026-12-05T09:24:60.000000Z"],
    ["month 13", "2026-13-05T09:24:52.464123Z"],
    ["day 0", "2026-12-00T09:24:52.464123Z"],
    ["a year before the range", "1969-12-31T23:59:59.999999Z"],
    ["a year after the range", "3000-01-01T00:00:00.000000Z"],
    ["a five-digit year", "12026-12-05T09:24:52.464123Z"],
    ["a signed year", "+002026-12-05T09:24:52.464123Z"],
    ["infinity", "infinity"],
  ])("refuses a time with %s", (_what, time) => {
    expect(isCursorTime(time)).toBe(false);
    expect(decodeCursor(`${time}~${ID}`)).toBeNull();
  });

  // Each of these would otherwise reach a database filter.
  it.each([
    ["nothing", ""],
    ["no id", AT],
    ["no time", `~${ID}`],
    ["three parts", `${AT}~${ID}~${ID}`],
    ["an id in capitals", `${AT}~${ID.toUpperCase()}`],
    ["an id that is not a uuid", `${AT}~1`],
    ["a filter after the id", `${AT}~${ID}),user_id.eq.${ID}`],
    // Short, so no length limit could be what stops them.
    ["a short filter in place of the id", "2099-01-01T00:00:00.000000Z~0),id.not.is.null"],
    ["a short filter in place of the time", `x",id.neq."y~${ID}`],
    ["a filter inside the time", `2026-12-05T09:24:52.464123Z",user_id.neq."x~${ID}`],
    ["a closing bracket in the time", `${AT})~${ID}`],
    ["a wildcard", `*~${ID}`],
    ["a trailing line break", `${AT}~${ID}\n`],
    ["a leading space", ` ${AT}~${ID}`],
    ["something far too long", `${AT}~${ID}${"a".repeat(100)}`],
    ["a number", 5],
    ["a list", [`${AT}~${ID}`]],
    ["null", null],
  ])("refuses %s", (_what, text) => {
    expect(decodeCursor(text)).toBeNull();
  });
});

describe("toCursorTime", () => {
  it.each([
    ["2026-12-05T09:24:52.464123+00:00", "2026-12-05T09:24:52.464123Z"],
    ["2026-12-05T09:24:52+00:00", "2026-12-05T09:24:52.000000Z"],
    ["2026-12-05T09:24:52.5+00:00", "2026-12-05T09:24:52.500000Z"],
    ["2026-12-05T09:24:52.464123Z", "2026-12-05T09:24:52.464123Z"],
    // A database set to another time zone still gives the same moment.
    ["2026-12-05T14:54:52.464123+05:30", "2026-12-05T09:24:52.464123Z"],
    ["2026-12-04T23:24:52.000001-10:00", "2026-12-05T09:24:52.000001Z"],
  ])("writes %s as %s", (from, to) => {
    expect(toCursorTime(from)).toBe(to);
    expect(isCursorTime(to)).toBe(true);
  });

  it.each(["", "yesterday", "2026-12-05", "2026-02-30T00:00:00+00:00", "0000-01-01T00:00:00+00:00", "2026-12-05T09:24:52", 5, null])("has nothing for %s", (value) => {
    expect(toCursorTime(value)).toBeNull();
  });
});
