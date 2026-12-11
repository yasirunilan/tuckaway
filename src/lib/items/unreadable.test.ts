import { describe, expect, it } from "vitest";

import { UNREADABLE_CODES, unreadableLine, type UnreadableCode } from "./unreadable";

const ITEM = "3f2c1a54-9b1e-4c7a-8d2f-6a5b4c3d2e1f";

describe("unreadableLine", () => {
  it.each(UNREADABLE_CODES)("holds exactly the source, the event, the item's id and the code %s", (code) => {
    expect(JSON.parse(unreadableLine(ITEM, code))).toEqual({ source: "content", event: "unreadable", itemId: ITEM, code });
    expect(Object.keys(JSON.parse(unreadableLine(ITEM, code)))).toEqual(["source", "event", "itemId", "code"]);
  });

  it("leaves out an id that is not a lower-case UUID, and writes any other code as unreadable", () => {
    expect(JSON.parse(unreadableLine("a note's text", "unreadable"))).toEqual({ source: "content", event: "unreadable", code: "unreadable" });
    expect(JSON.parse(unreadableLine(ITEM.toUpperCase(), "unreadable"))).not.toHaveProperty("itemId");
    expect(JSON.parse(unreadableLine(ITEM, "secret text" as UnreadableCode))).toEqual({ source: "content", event: "unreadable", itemId: ITEM, code: "unreadable" });
  });

  it("has exactly three codes", () => {
    expect(UNREADABLE_CODES).toEqual(["unreadable", "account_key", "content_key"]);
  });
});
