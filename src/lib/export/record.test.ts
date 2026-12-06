import { describe, expect, it } from "vitest";

import { exportRowReply, exportRowSchema, toExportRecord, toExportRow, type StoredExportRow } from "./record";

const ID = "3f2b8c1e-5d4a-4b6f-9a7e-0c1d2e3f4a5b";

function row(change: Partial<StoredExportRow> = {}): StoredExportRow {
  return {
    id: ID,
    kind: "link",
    status: "ready",
    source_url: "https://example.com/a",
    user_note: "my note",
    skip_ai: false,
    created_at: "2026-12-05T09:24:52.464123+00:00",
    updated_at: "2026-12-05T10:00:00+00:00",
    item_content: { title: "A title", summary: "A summary", item_type: "article", tags: ["one", "", "two"], extracted_text: "The text", model: "fake/describe", updated_at: "2026-12-05T09:30:00.5+00:00" },
    ...change,
  };
}

describe("an item as the export writes it", () => {
  it("names exactly these fields, and nothing about the owner, the file, tokens or the worker", () => {
    const record = toExportRecord(toExportRow(row()), null);
    expect(Object.keys(record)).toEqual(["id", "kind", "status", "createdAt", "updatedAt", "url", "note", "analyze", "image", "description"]);
    expect(Object.keys(record.description!)).toEqual(["title", "summary", "type", "tags", "text", "model", "updatedAt"]);
    expect(record).toEqual({
      id: ID,
      kind: "link",
      status: "ready",
      createdAt: "2026-12-05T09:24:52.464123Z",
      updatedAt: "2026-12-05T10:00:00.000000Z",
      url: "https://example.com/a",
      note: "my note",
      analyze: true,
      image: null,
      description: { title: "A title", summary: "A summary", type: "article", tags: ["one", "two"], text: "The text", model: "fake/describe", updatedAt: "2026-12-05T09:30:00.500000Z" },
    });
  });

  it("gives an item marked \"don't analyze\" no description, whatever was stored (threat 64)", () => {
    const record = toExportRow(row({ skip_ai: true }));
    expect(record.analyze).toBe(false);
    expect(record.description).toBeNull();
  });

  it("reads the joined description as an object or a list of one", () => {
    const content = row().item_content as Exclude<StoredExportRow["item_content"], null | unknown[]>;
    expect(toExportRow(row({ item_content: [content] })).description?.title).toBe("A title");
    expect(toExportRow(row({ item_content: [] })).description).toBeNull();
    expect(toExportRow(row({ item_content: null })).description).toBeNull();
  });

  it("writes an address for links only, and keeps the image's place for image items only", () => {
    expect(toExportRow(row({ kind: "note", source_url: "https://example.com/x" })).url).toBeNull();
    const place = { part: 2, bytes: 10, missing: false, leftOut: false };
    expect(toExportRecord(toExportRow(row({ kind: "image" })), place).image).toEqual(place);
    expect(toExportRecord(toExportRow(row({ kind: "link" })), place).image).toBeNull();
  });

  it("refuses a database row that carries more, or the wrong shape", () => {
    expect(exportRowSchema.safeParse({ ...row(), id: "not-a-uuid" }).success).toBe(false);
    // The browser accepts exactly the fields the server sends, so nothing more can ride along.
    expect(exportRowReply.safeParse({ ...toExportRow(row()), user_id: ID }).success).toBe(false);
    expect(exportRowReply.safeParse(toExportRow(row())).success).toBe(true);
  });
});
