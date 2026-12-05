import { describe, expect, it } from "vitest";

import { decodeCursor, encodeCursor } from "./cursor";

const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const AT = "2026-12-05T09:24:52.464123+00:00";

describe("cursor", () => {
  it("comes back as it went out", () => {
    expect(decodeCursor(encodeCursor({ createdAt: AT, id: ID }))).toEqual({ createdAt: AT, id: ID });
  });

  it.each([`2026-12-05T09:24:52Z~${ID}`, `2026-12-05T09:24:52.1-05:30~${ID}`])("accepts %s", (text) => {
    expect(decodeCursor(text)).not.toBeNull();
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
    // Short enough to pass the length limit, so only the shape check stops it.
    ["a short filter in place of the id", "2099-01-01T00:00:00Z~0),id.not.is.null"],
    ["a short filter in place of the time", `x",id.neq."y~${ID}`],
    ["a filter inside the time", `2026-12-05T09:24:52Z",user_id.neq."x~${ID}`],
    ["a closing bracket in the time", `2026-12-05T09:24:52Z)~${ID}`],
    ["a time with a space", `2026-12-05 09:24:52Z~${ID}`],
    ["a time with no zone", `2026-12-05T09:24:52~${ID}`],
    ["a date that does not exist", `2026-13-45T09:24:52Z~${ID}`],
    ["a wildcard", `*~${ID}`],
    ["a trailing line break", `${AT}~${ID}\n`],
    ["something far too long", `${AT}~${ID}${"a".repeat(100)}`],
    ["a number", 5],
    ["a list", [`${AT}~${ID}`]],
    ["null", null],
  ])("refuses %s", (_what, text) => {
    expect(decodeCursor(text)).toBeNull();
  });
});
