import { describe, expect, it } from "vitest";

import { EXPORT_COLUMNS, exportRowReply, exportRowSchema, isDescribed, toExportRecord, toExportRow, unreadableExportRow, type ReadableExportRow } from "./record";

const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";
const OWNER_NONE = { owner_title: null, owner_tags_added: null, owner_tags_removed: null, owner_changed_at: null };

/** An item with its content opened, as `toExportRow` takes it. */
function row(change: Partial<ReadableExportRow> = {}): ReadableExportRow {
  return {
    id: ID,
    kind: "link",
    status: "ready",
    source_url: "https://example.com/a",
    final_url: null,
    user_note: "my note",
    skip_ai: false,
    created_at: "2026-12-05T09:24:52.464123+00:00",
    updated_at: "2026-12-05T10:00:00+00:00",
    item_content: { title: "A title", summary: "A summary", item_type: "article", tags: ["one", "", "two"], extracted_text: "The text", model: "fake/describe", updated_at: "2026-12-05T09:30:00.5+00:00", ...OWNER_NONE },
    ...change,
  };
}

describe("an item as the export writes it", () => {
  it("names exactly these fields, and nothing about the owner, the file, tokens or the worker", () => {
    const record = toExportRecord(toExportRow(row()), null);
    expect(Object.keys(record)).toEqual(["id", "kind", "status", "createdAt", "updatedAt", "url", "finalUrl", "sharedTitle", "note", "analyze", "unreadable", "image", "description", "edited"]);
    expect(Object.keys(record.description!)).toEqual(["title", "summary", "type", "tags", "text", "model", "updatedAt"]);
    expect(record).toEqual({
      id: ID,
      kind: "link",
      status: "ready",
      createdAt: "2026-12-05T09:24:52.464123Z",
      updatedAt: "2026-12-05T10:00:00.000000Z",
      url: "https://example.com/a",
      finalUrl: null,
      sharedTitle: null,
      note: "my note",
      analyze: true,
      unreadable: false,
      image: null,
      description: { title: "A title", summary: "A summary", type: "article", tags: ["one", "two"], text: "The text", model: "fake/describe", updatedAt: "2026-12-05T09:30:00.500000Z" },
      edited: null,
    });
  });

  it("gives an item marked \"don't analyze\" no description, whatever was stored (threat 64)", () => {
    const record = toExportRow(row({ skip_ai: true }));
    expect(record.analyze).toBe(false);
    expect(record.description).toBeNull();
  });

  it("reads the joined description as an object or a list of one", () => {
    const content = row().item_content as Exclude<ReadableExportRow["item_content"], null | unknown[]>;
    expect(toExportRow(row({ item_content: [content] })).description?.title).toBe("A title");
    expect(toExportRow(row({ item_content: [] })).description).toBeNull();
    expect(toExportRow(row({ item_content: null })).description).toBeNull();
  });

  it("writes the address a link led to when it differs from the saved one, for links only (USE-57)", () => {
    expect(toExportRow(row({ final_url: "https://www.example.com/landing" })).finalUrl).toBe("https://www.example.com/landing");
    expect(toExportRow(row({ final_url: "https://example.com/a" })).finalUrl).toBeNull();
    expect(toExportRow(row({ final_url: "https://example.com/a#top" })).finalUrl).toBeNull();
    expect(toExportRow(row({ final_url: null })).finalUrl).toBeNull();
    expect(toExportRow(row({ kind: "note", final_url: "https://www.example.com/landing" })).finalUrl).toBeNull();
    // Not a description: exported for an item marked "don't analyze" too.
    expect(toExportRow(row({ skip_ai: true, final_url: "https://www.example.com/landing" })).finalUrl).toBe("https://www.example.com/landing");
    expect(EXPORT_COLUMNS.split(", ")).toContain("final_url_sealed");
    expect(exportRowReply.safeParse({ ...toExportRow(row()), finalUrl: 7 }).success).toBe(false);
  });

  it("writes the title a sharing app sent, for links only, whether the app shows it or not (USE-209)", () => {
    expect(toExportRow(row({ shared_title: "A shared page" })).sharedTitle).toBe("A shared page");
    // Exported with a description too, and for "don't analyze": it is not one.
    expect(toExportRow(row({ shared_title: "A shared page", skip_ai: true })).sharedTitle).toBe("A shared page");
    expect(toExportRow(row({ shared_title: null })).sharedTitle).toBeNull();
    expect(toExportRow(row({ shared_title: "" })).sharedTitle).toBeNull();
    expect(toExportRow(row()).sharedTitle).toBeNull();
    expect(toExportRow(row({ kind: "note", shared_title: "A shared page" })).sharedTitle).toBeNull();
    expect(EXPORT_COLUMNS.split(", ")).toContain("shared_title_sealed");
    expect(exportRowReply.safeParse({ ...toExportRow(row({ shared_title: "A shared page" })) }).success).toBe(true);
    expect(exportRowReply.safeParse({ ...toExportRow(row()), sharedTitle: 7 }).success).toBe(false);
    const without: Record<string, unknown> = { ...toExportRow(row()) };
    delete without.sharedTitle;
    expect(exportRowReply.safeParse(without).success).toBe(false);
    expect(toExportRecord(toExportRow(row({ shared_title: "A shared page" })), null).sharedTitle).toBe("A shared page");
  });

  it("writes an address for links only, and keeps the image's place for image items only", () => {
    expect(toExportRow(row({ kind: "note", source_url: "https://example.com/x" })).url).toBeNull();
    const place = { part: 2, bytes: 10, missing: false, leftOut: false };
    expect(toExportRecord(toExportRow(row({ kind: "image" })), place).image).toEqual(place);
    expect(toExportRecord(toExportRow(row({ kind: "link" })), place).image).toBeNull();
  });

  it("refuses a database row that carries more, or the wrong shape", () => {
    expect(exportRowSchema.safeParse({ ...row(), item_content: null, id: "not-a-uuid" }).success).toBe(false);
    expect(exportRowSchema.safeParse({ ...row(), item_content: null }).success).toBe(true);
    // The browser accepts exactly the fields the server sends, so nothing more can ride along.
    expect(exportRowReply.safeParse({ ...toExportRow(row()), user_id: ID }).success).toBe(false);
    expect(exportRowReply.safeParse(toExportRow(row())).success).toBe(true);
  });
});

describe("the owner's corrections in the export (USE-50, decision 93)", () => {
  const corrected = { owner_title: "Mine", owner_tags_added: ["mine"], owner_tags_removed: ["one"], owner_changed_at: "2026-12-07T08:00:00+00:00" };
  const content = { title: "A title", summary: "A summary", item_type: "article", tags: ["one", "two"], extracted_text: "The text", model: "fake/describe", updated_at: "2026-12-05T09:30:00.5+00:00" };

  it("adds edited beside the AI's description, which stays as the AI wrote it", () => {
    const exported = toExportRow(row({ item_content: { ...content, ...corrected } }));
    expect(exported.description).toMatchObject({ title: "A title", tags: ["one", "two"] });
    expect(exported.edited).toEqual({ title: "Mine", tagsAdded: ["mine"], tagsRemoved: ["one"], updatedAt: "2026-12-07T08:00:00.000000Z" });
  });

  it("writes each part null when it was never changed", () => {
    const exported = toExportRow(row({ item_content: { ...content, ...corrected, owner_tags_added: null, owner_tags_removed: null } }));
    expect(exported.edited).toEqual({ title: "Mine", tagsAdded: null, tagsRemoved: null, updatedAt: "2026-12-07T08:00:00.000000Z" });
  });

  it("for an item marked don't analyze, has no description and leaves the removed tags out", () => {
    const exported = toExportRow(row({ skip_ai: true, item_content: { ...content, ...corrected } }));
    expect(exported.description).toBeNull();
    expect(exported.edited).toEqual({ title: "Mine", tagsAdded: ["mine"], tagsRemoved: null, updatedAt: "2026-12-07T08:00:00.000000Z" });
  });

  it("gives no description for a content row that holds only the owner's columns", () => {
    const only = { title: null, summary: null, item_type: null, tags: [], extracted_text: null, model: null, updated_at: "2026-12-07T08:00:00+00:00", ...corrected };
    const exported = toExportRow(row({ status: "pending", item_content: only }));
    expect(exported.description).toBeNull();
    expect(exported.edited?.title).toBe("Mine");
  });

  it("is accepted by the browser's strict check, and nothing else is", () => {
    const exported = toExportRow(row({ item_content: { ...content, ...corrected } }));
    expect(exportRowReply.safeParse(exported).success).toBe(true);
    expect(exportRowReply.safeParse({ ...exported, edited: { ...exported.edited, owner_tags_removed: [] } }).success).toBe(false);
  });
});

describe("an item whose saved content can't be read (USE-136)", () => {
  it("is written with its id, kind, status, dates and analyze, marked, and nothing of its content", () => {
    const exported = unreadableExportRow(row({ skip_ai: true }));
    expect(exported).toEqual({
      id: ID,
      kind: "link",
      status: "ready",
      createdAt: "2026-12-05T09:24:52.464123Z",
      updatedAt: "2026-12-05T10:00:00.000000Z",
      url: null,
      finalUrl: null,
      sharedTitle: null,
      note: null,
      analyze: false,
      unreadable: true,
      description: null,
      edited: null,
    });
    expect(exportRowReply.safeParse(exported).success).toBe(true);
    // An image keeps its place among the parts.
    const place = { part: 2, bytes: 10, missing: false, leftOut: false };
    expect(toExportRecord(unreadableExportRow(row({ kind: "image" })), place)).toMatchObject({ unreadable: true, image: place });
  });

  it("is a field every record carries: the browser refuses a record without it, or with anything but true or false", () => {
    const without: Record<string, unknown> = { ...toExportRow(row()) };
    delete without.unreadable;
    expect(exportRowReply.safeParse(without).success).toBe(false);
    expect(exportRowReply.safeParse({ ...toExportRow(row()), unreadable: "yes" }).success).toBe(false);
  });

  it("reads every content column's sealed twin, by name", () => {
    const named = EXPORT_COLUMNS.split(/[\s,()]+/);
    for (const column of ["source_url_sealed", "final_url_sealed", "user_note_sealed", "title_sealed", "summary_sealed", "item_type_sealed", "tags_sealed", "extracted_text_sealed", "owner_title_sealed", "owner_tags_added_sealed", "owner_tags_removed_sealed"]) {
      expect(named).toContain(column);
    }
  });

  it("counts a description by its sealed columns and model only (USE-143)", () => {
    const none = { model: null, updated_at: "2026-12-07T08:00:00+00:00", owner_changed_at: null };
    expect(isDescribed(null)).toBe(false);
    expect(isDescribed(none)).toBe(false);
    for (const sealed of ["title_sealed", "summary_sealed", "item_type_sealed", "tags_sealed", "extracted_text_sealed"]) expect(isDescribed({ ...none, [sealed]: "\\x01" }), sealed).toBe(true);
    expect(isDescribed({ ...none, model: "m" })).toBe(true);
    // A readable value is not a column: one a row still carries is not read.
    for (const readable of [{ title: "t" }, { summary: "s" }, { item_type: "x" }, { extracted_text: "x" }, { tags: ["a"] }]) expect(isDescribed({ ...none, ...readable })).toBe(false);
    // The owner's own values are no description.
    expect(isDescribed({ ...none, owner_title_sealed: "\\x01", owner_changed_at: "2026-12-07T08:00:00+00:00" })).toBe(false);
  });

  it("reads no readable column, and parses a row that still carries one as if it did not (USE-143)", () => {
    const named = EXPORT_COLUMNS.split(/[\s,()]+/);
    for (const column of ["source_url", "final_url", "user_note", "title", "summary", "item_type", "tags", "extracted_text", "owner_title", "owner_tags_added", "owner_tags_removed"]) {
      expect(named).not.toContain(column);
    }
    const parsed = exportRowSchema.parse({ ...row(), item_content: { title: "readable", model: null, updated_at: "2026-12-07T08:00:00+00:00", owner_changed_at: null } });
    expect(JSON.stringify(parsed)).not.toMatch(/readable|example\.com|my note/);
  });
});
