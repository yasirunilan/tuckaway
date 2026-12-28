import { z } from "zod";

import { isUuid, toCursorTime } from "@/lib/items/cursor";
import { finalAddress } from "@/lib/items/url";

// One item as it is written into items.json (USE-46). Every field is named
// here, so what leaves the server is an allow-list: never the owner's id, the
// file path, the capture token, the import, the search text, embeddings or
// worker state. The server turns a row into an `ExportRow`; the browser adds
// where the item's image is, which only the plan knows.

/** An item's content once its sealed values are opened (src/lib/export/read.ts). Not a row: no readable column is stored (USE-143). */
type OpenedContent = {
  title: string | null;
  summary: string | null;
  item_type: string | null;
  tags: string[] | null;
  extracted_text: string | null;
  model: string | null;
  updated_at: string;
  /** The owner's corrections (USE-50). Null: not changed by the owner. */
  owner_title: string | null;
  owner_tags_added: string[] | null;
  owner_tags_removed: string[] | null;
  owner_changed_at: string | null;
};

// The content row as stored: every content column sealed (USE-136, USE-143).
// The server opens them (src/lib/export/read.ts) before a row becomes a
// record. A sealed column is absent only in rows made up by unit tests.
const storedContentSchema = z.object({
  model: z.string().nullable(),
  updated_at: z.string(),
  owner_changed_at: z.string().nullable(),
  title_sealed: z.string().nullish(),
  summary_sealed: z.string().nullish(),
  item_type_sealed: z.string().nullish(),
  tags_sealed: z.string().nullish(),
  extracted_text_sealed: z.string().nullish(),
  owner_title_sealed: z.string().nullish(),
  owner_tags_added_sealed: z.string().nullish(),
  owner_tags_removed_sealed: z.string().nullish(),
});

/** The columns the items endpoint reads. Named, so a new column is never exported by accident. */
export const EXPORT_COLUMNS =
  "id, kind, status, source_url_sealed, final_url_sealed, user_note_sealed, shared_title_sealed, skip_ai, created_at, updated_at, " +
  "item_content(model, updated_at, owner_changed_at, " +
  "title_sealed, summary_sealed, item_type_sealed, tags_sealed, extracted_text_sealed, owner_title_sealed, owner_tags_added_sealed, owner_tags_removed_sealed)";

const rowBase = {
  id: z.string().refine(isUuid),
  kind: z.enum(["link", "image", "note"]),
  status: z.enum(["pending", "ready", "failed"]),
  skip_ai: z.boolean(),
  created_at: z.string().refine((value) => toCursorTime(value) !== null),
  updated_at: z.string().refine((value) => toCursorTime(value) !== null),
};

// No readable column is named: zod drops keys it does not know (USE-143).
export const exportRowSchema = z.object({
  ...rowBase,
  // Absent only in rows made up by unit tests.
  source_url_sealed: z.string().nullish(),
  final_url_sealed: z.string().nullish(),
  user_note_sealed: z.string().nullish(),
  shared_title_sealed: z.string().nullish(),
  item_content: z.union([storedContentSchema, z.array(storedContentSchema).max(1)]).nullable(),
});

/** A row as stored, its content sealed. */
export type StoredExportRow = z.infer<typeof exportRowSchema>;
/** A row with every field the export writes opened. The names are the opened fields', not columns. */
export type ReadableExportRow = {
  id: string;
  kind: "link" | "image" | "note";
  status: "pending" | "ready" | "failed";
  source_url: string | null;
  final_url: string | null;
  user_note: string | null;
  /** A link's title as its sharing app sent it (USE-209). Absent only in rows made up by unit tests. */
  shared_title?: string | null;
  skip_ai: boolean;
  created_at: string;
  updated_at: string;
  /** One object or a list of at most one, as the database API sends the relationship. */
  item_content: OpenedContent | OpenedContent[] | null;
};

/** The content row of a stored row, or null. */
export function storedContentOf(row: StoredExportRow): z.infer<typeof storedContentSchema> | null {
  return (Array.isArray(row.item_content) ? row.item_content[0] : row.item_content) ?? null;
}

/**
 * Whether the content row holds a description. A content row can hold the
 * owner's corrections only, for an item that was never described: that is
 * no description.
 */
export function isDescribed(stored: z.infer<typeof storedContentSchema> | null): boolean {
  if (stored === null) return false;
  const set = (sealed: unknown) => sealed !== null && sealed !== undefined;
  return set(stored.title_sealed) || set(stored.summary_sealed) || set(stored.item_type_sealed) || set(stored.extracted_text_sealed) || stored.model !== null || set(stored.tags_sealed);
}

export type Description = {
  title: string | null;
  summary: string | null;
  type: string | null;
  tags: string[];
  text: string | null;
  model: string | null;
  updatedAt: string;
};

/**
 * What the owner corrected (USE-50, the owner's decision 93). Each part is
 * null when the owner never changed it. `tagsRemoved` is null for an item
 * marked "don't analyze", whose AI tags are not exported (threat 64).
 */
export type Edited = {
  title: string | null;
  tagsAdded: string[] | null;
  tagsRemoved: string[] | null;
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
  /** Links only: the address the link led to when it was last read, when that differs from `url`; otherwise null (USE-57). */
  finalUrl: string | null;
  /**
   * Links only: the title the sharing app sent, as the link keeps it,
   * whether or not the app shows it now (USE-209); otherwise null. Not
   * written by you, nor by the page: any app can send any title.
   */
  sharedTitle: string | null;
  note: string | null;
  /** False when the item was saved with "Don't analyze". */
  analyze: boolean;
  /**
   * True when the item's saved content can't be read (USE-136): it is listed
   * with its id, kind, status, dates and `analyze`, and `url`, `finalUrl`,
   * `sharedTitle`, `note`, `description` and `edited` are null. An image
   * item's picture is still in the export.
   */
  unreadable: boolean;
  description: Description | null;
  /** Null when the owner never corrected the item. */
  edited: Edited | null;
};

/**
 * Where an image item's picture is. Null for links and notes.
 * - In a part: `part` and `bytes` are set; the file is listed in that part's images.json.
 * - `missing`: storage had no file for it when the export was planned.
 * - `leftOut`: an export made without images.
 */
export type ImagePlace = { part: number | null; bytes: number | null; missing: boolean; leftOut: boolean };

/** One entry of items.json. */
export type ExportRecord = Omit<ExportRow, "description" | "edited"> & { image: ImagePlace | null; description: Description | null; edited: Edited | null };

/** The time as the export writes every time: ISO 8601 in UTC, with the six digits the database keeps. */
function isoTime(value: string): string {
  return toCursorTime(value) ?? "";
}

const filled = (text: string | null | undefined): string | null => (text ? text : null);

/**
 * The record of an item whose saved content can't be read (USE-136): what is
 * not content, and `unreadable`. Never left out: the owner can see from the
 * export which items it could not hold (threat 222).
 */
export function unreadableExportRow(row: Pick<StoredExportRow, "id" | "kind" | "status" | "created_at" | "updated_at" | "skip_ai">): ExportRow {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    createdAt: isoTime(row.created_at),
    updatedAt: isoTime(row.updated_at),
    url: null,
    finalUrl: null,
    sharedTitle: null,
    note: null,
    analyze: !row.skip_ai,
    unreadable: true,
    description: null,
    edited: null,
  };
}

/**
 * The row, as the export writes it, once every field it writes is readable.
 * An item marked "don't analyze" carries no description, whatever a
 * description left behind (threat 64), as on the item page.
 */
export function toExportRow(row: ReadableExportRow): ExportRow {
  const stored = (Array.isArray(row.item_content) ? row.item_content[0] : row.item_content) ?? null;
  // A content row can hold the owner's corrections only, for an item that
  // was never described: that is no description.
  const described = stored !== null && (stored.title !== null || stored.summary !== null || stored.item_type !== null || stored.extracted_text !== null || stored.model !== null || (stored.tags ?? []).length > 0);
  const content = row.skip_ai || !described ? null : stored;
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    createdAt: isoTime(row.created_at),
    updatedAt: isoTime(row.updated_at),
    url: row.kind === "link" ? filled(row.source_url) : null,
    // Found by the fetcher, not written by a model: exported whatever "don't analyze" says.
    finalUrl: row.kind === "link" ? finalAddress(row.source_url, row.final_url) : null,
    sharedTitle: row.kind === "link" ? filled(row.shared_title) : null,
    note: filled(row.user_note),
    analyze: !row.skip_ai,
    unreadable: false,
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
    edited:
      stored && stored.owner_changed_at !== null
        ? {
            title: stored.owner_title,
            tagsAdded: stored.owner_tags_added,
            tagsRemoved: row.skip_ai ? null : stored.owner_tags_removed,
            updatedAt: isoTime(stored.owner_changed_at),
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
  finalUrl: z.string().nullable(),
  sharedTitle: z.string().nullable(),
  note: z.string().nullable(),
  analyze: z.boolean(),
  unreadable: z.boolean(),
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
  edited: z
    .strictObject({
      title: z.string().nullable(),
      tagsAdded: z.array(z.string()).nullable(),
      tagsRemoved: z.array(z.string()).nullable(),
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
    finalUrl: row.finalUrl,
    sharedTitle: row.sharedTitle,
    note: row.note,
    analyze: row.analyze,
    unreadable: row.unreadable,
    image: row.kind === "image" ? image : null,
    description: row.description,
    edited: row.edited,
  };
}
