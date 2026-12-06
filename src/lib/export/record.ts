import { z } from "zod";

import { isUuid, toCursorTime } from "@/lib/items/cursor";

// One item as it is written into items.json (USE-46). Every field is named
// here, so what leaves the server is an allow-list: never the owner's id, the
// file path, the capture token, the import, the search text, embeddings or
// worker state. The server turns a row into an `ExportRow`; the browser adds
// where the item's image is, which only the plan knows.

const contentSchema = z.object({
  title: z.string().nullable(),
  summary: z.string().nullable(),
  item_type: z.string().nullable(),
  tags: z.array(z.string()).nullable(),
  extracted_text: z.string().nullable(),
  model: z.string().nullable(),
  updated_at: z.string(),
});

/** The columns the items endpoint reads. Named, so a new column is never exported by accident. */
export const EXPORT_COLUMNS = "id, kind, status, source_url, user_note, skip_ai, created_at, updated_at, item_content(title, summary, item_type, tags, extracted_text, model, updated_at)";

export const exportRowSchema = z.object({
  id: z.string().refine(isUuid),
  kind: z.enum(["link", "image", "note"]),
  status: z.enum(["pending", "ready", "failed"]),
  source_url: z.string().nullable(),
  user_note: z.string().nullable(),
  skip_ai: z.boolean(),
  created_at: z.string().refine((value) => toCursorTime(value) !== null),
  updated_at: z.string().refine((value) => toCursorTime(value) !== null),
  // One object or a list of at most one, depending on how the database API reads the relationship.
  item_content: z.union([contentSchema, z.array(contentSchema).max(1)]).nullable(),
});

export type StoredExportRow = z.infer<typeof exportRowSchema>;

export type Description = {
  title: string | null;
  summary: string | null;
  type: string | null;
  tags: string[];
  text: string | null;
  model: string | null;
  updatedAt: string;
};

/** What the items endpoint sends for one item. */
export type ExportRow = {
  id: string;
  kind: "link" | "image" | "note";
  status: "pending" | "ready" | "failed";
  createdAt: string;
  updatedAt: string;
  url: string | null;
  note: string | null;
  /** False when the item was saved with "Don't analyze". */
  analyze: boolean;
  description: Description | null;
};

/**
 * Where an image item's picture is. Null for links and notes.
 * - In a part: `part` and `bytes` are set; the file is listed in that part's images.json.
 * - `missing`: storage had no file for it when the export was planned.
 * - `leftOut`: an export made without images.
 */
export type ImagePlace = { part: number | null; bytes: number | null; missing: boolean; leftOut: boolean };

/** One entry of items.json. */
export type ExportRecord = Omit<ExportRow, "description"> & { image: ImagePlace | null; description: Description | null };

/** The time as the export writes every time: ISO 8601 in UTC, with the six digits the database keeps. */
function isoTime(value: string): string {
  return toCursorTime(value) ?? "";
}

const filled = (text: string | null | undefined): string | null => (text ? text : null);

/**
 * The row, as the export writes it. An item marked "don't analyze" carries no
 * description, whatever a description left behind (threat 64), as on the
 * item page.
 */
export function toExportRow(row: StoredExportRow): ExportRow {
  const content = row.skip_ai ? null : ((Array.isArray(row.item_content) ? row.item_content[0] : row.item_content) ?? null);
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    createdAt: isoTime(row.created_at),
    updatedAt: isoTime(row.updated_at),
    url: row.kind === "link" ? filled(row.source_url) : null,
    note: filled(row.user_note),
    analyze: !row.skip_ai,
    description: content
      ? {
          title: filled(content.title),
          summary: filled(content.summary),
          type: filled(content.item_type),
          tags: (content.tags ?? []).filter((tag) => tag !== ""),
          text: filled(content.extracted_text),
          model: filled(content.model),
          updatedAt: isoTime(content.updated_at),
        }
      : null,
  };
}

/** The browser's check of what the items endpoint sent: exactly these fields, of these shapes. */
export const exportRowReply = z.strictObject({
  id: z.string().refine(isUuid),
  kind: z.enum(["link", "image", "note"]),
  status: z.enum(["pending", "ready", "failed"]),
  createdAt: z.string(),
  updatedAt: z.string(),
  url: z.string().nullable(),
  note: z.string().nullable(),
  analyze: z.boolean(),
  description: z
    .strictObject({
      title: z.string().nullable(),
      summary: z.string().nullable(),
      type: z.string().nullable(),
      tags: z.array(z.string()),
      text: z.string().nullable(),
      model: z.string().nullable(),
      updatedAt: z.string(),
    })
    .nullable(),
});

/** The entry for items.json, given where the plan put the item's image. */
export function toExportRecord(row: ExportRow, image: ImagePlace | null): ExportRecord {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    url: row.url,
    note: row.note,
    analyze: row.analyze,
    image: row.kind === "image" ? image : null,
    description: row.description,
  };
}
