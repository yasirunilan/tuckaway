import { describe, expect, it } from "vitest";

import { NAME_HAS_TITLE, rowTitle, sheetItemOf } from "./row-delete";
import { toListItem, unreadableListItem, UNREADABLE_TITLE, type ItemSource } from "./summary";

// What a row tells its confirmation (USE-214): the item page's sheet, with
// the row's own title, fixed as it opens.

const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const source = (change: Partial<ItemSource> = {}): ItemSource => ({
  id: ID,
  kind: "link",
  status: "ready",
  sourceUrl: "https://example.com/made-up/page",
  note: null,
  skipAi: false,
  createdAt: "2026-12-21T10:00:00Z",
  title: "Train times from the station board",
  ...change,
});

describe("the row Delete's name", () => {
  it("carries the row's title, the designer's recommendation awaiting the owner", () => {
    expect(NAME_HAS_TITLE).toBe(true);
  });
});

describe("the confirmation opened from a row", () => {
  it("is told the id, the kind, the status and the row's own title", () => {
    expect(sheetItemOf(toListItem(source()))).toEqual({ id: ID, kind: "link", status: "ready", skipAi: false, title: "Train times from the station board" });
  });

  it("shows the address for a link saved without a title, and a note's first words for a note: what the row shows", () => {
    expect(sheetItemOf(toListItem(source({ title: null })))?.title).toBe("example.com/made-up/page");
    expect(sheetItemOf(toListItem(source({ kind: "note", sourceUrl: null, note: "Made-up note words", title: null })))?.title).toBe("Made-up note words");
    expect(sheetItemOf(toListItem(source({ kind: "image", sourceUrl: null, title: null })))?.title).toBe("Image");
  });

  it("names an item that can't be shown with the fixed words, never anything saved", () => {
    const row = unreadableListItem(source({ status: "failed" }));
    expect(rowTitle(row)).toBe(UNREADABLE_TITLE);
    expect(sheetItemOf(row)).toEqual({ id: ID, kind: "link", status: "failed", skipAi: false, title: UNREADABLE_TITLE });
  });

  it("knows an item saved with \"don't analyze\" from its row, which is always ready", () => {
    expect(sheetItemOf(toListItem(source({ skipAi: true })))?.skipAi).toBe(true);
    expect(sheetItemOf(toListItem(source({ status: "pending" })))).toMatchObject({ status: "pending", skipAi: false });
    expect(sheetItemOf(toListItem(source({ status: "failed" })))).toMatchObject({ status: "failed", skipAi: false });
  });

  it("is not offered for a row still saving or not saved (USE-172)", () => {
    expect(sheetItemOf({ ...toListItem(source({ kind: "image", sourceUrl: null })), status: "saving" })).toBeNull();
    expect(sheetItemOf({ ...toListItem(source()), status: "not_saved" })).toBeNull();
  });
});
