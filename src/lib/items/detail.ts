import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { KeyStoreError } from "@/lib/keys/session";

import { effectiveTags } from "./corrections";
import { isUuid, toCursorTime } from "./cursor";
import { imageUrlOf } from "./image-url";
import { BACKEND_TIMEOUT_MS, ItemsBackendError } from "./list";
import { isUnreadable, openFields, type ReadKey, type Unreadable } from "./sealed-read";
import type { ItemKind } from "./summary";
import { finalAddress } from "./url";

// One saved item, read for its owner. `loadItem` decides whether the item
// exists for the caller, `openItem` opens what of it is sealed (USE-136),
// and `toItemDetail` decides what leaves the server; the page and the item
// endpoints all go through the three, so there is one answer to "not found",
// one rule for content that can't be read, and one list of fields that are
// sent.

/** The page arrives with this much of the read text; the rest is fetched when "Show all" is pressed. */
export const TEXT_START_CODE_POINTS = 1200;

const contentSchema = z.object({
  title: z.string().nullable(),
  summary: z.string().nullable(),
  tags: z.array(z.string()).nullable(),
  extracted_text: z.string().nullable(),
  // The owner's corrections (USE-50). Null: not changed by the owner. Always
  // read (see COLUMNS); absent only in rows made up by unit tests.
  owner_title: z.string().nullish(),
  owner_tags_added: z.array(z.string()).nullish(),
  owner_tags_removed: z.array(z.string()).nullish(),
});

// Each content column's sealed twin (USE-136, decision 125). Every one is
// read, the type's included though the page does not show it, so that
// `holdsSealedValue` sees them all. Absent only in rows made up by unit tests.
const sealedContentSchema = contentSchema.extend({
  title_sealed: z.string().nullish(),
  summary_sealed: z.string().nullish(),
  item_type_sealed: z.string().nullish(),
  tags_sealed: z.string().nullish(),
  extracted_text_sealed: z.string().nullish(),
  owner_title_sealed: z.string().nullish(),
  owner_tags_added_sealed: z.string().nullish(),
  owner_tags_removed_sealed: z.string().nullish(),
});

// Named columns only. Of the capture token that added an item, the label and
// nothing else: its hash is not granted to a signed-in user, and its id, its
// times and whether it is revoked are not the item page's to show. The token
// row is read through the caller's own session like the item, so row-level
// security decides that it exists; the item can only name its owner's token.
const COLUMNS =
  "id, kind, status, source_url, final_url, user_note, source_url_sealed, final_url_sealed, user_note_sealed, skip_ai, created_at, file_path, " +
  "item_content(title, summary, tags, extracted_text, owner_title, owner_tags_added, owner_tags_removed, " +
  "title_sealed, summary_sealed, item_type_sealed, tags_sealed, extracted_text_sealed, owner_title_sealed, owner_tags_added_sealed, owner_tags_removed_sealed), " +
  "capture_tokens(label)";

const tokenSchema = z.object({ label: z.string().nullable() });

const readableSchema = z.object({
  id: z.string().refine(isUuid),
  kind: z.enum(["link", "image", "note"]),
  status: z.enum(["pending", "ready", "failed"]),
  source_url: z.string().nullable(),
  // Where the link led when it was last read (USE-57). Absent only in rows
  // made up by unit tests.
  final_url: z.string().nullish(),
  user_note: z.string().nullable(),
  skip_ai: z.boolean(),
  created_at: z.string().refine((value) => toCursorTime(value) !== null),
  file_path: z.string().nullable(),
  // One object or a list of at most one, depending on how the database API reads the relationship.
  item_content: z.union([contentSchema, z.array(contentSchema)]).nullable(),
  // Null when a session saved the item, or when the token has been deleted.
  capture_tokens: z.union([tokenSchema, z.array(tokenSchema)]).nullable().optional(),
});

const rowSchema = readableSchema.extend({
  source_url_sealed: z.string().nullish(),
  final_url_sealed: z.string().nullish(),
  user_note_sealed: z.string().nullish(),
  item_content: z.union([sealedContentSchema, z.array(sealedContentSchema)]).nullable(),
});

/**
 * The item as stored, each content field in the form it is stored in. It
 * holds the file path, the whole read text and sealed values, so it never
 * leaves the server as it is, and it is opened (`openItem`) before anything
 * of its content is shown.
 */
export type StoredItem = z.infer<typeof rowSchema>;

/**
 * The item with every field the page shows in its one readable form: what
 * `openItem` gives. The sealed columns are gone, so a stored item that was
 * not opened is not one of these.
 */
export type ReadableItem = z.infer<typeof readableSchema> & { source_url_sealed?: never; final_url_sealed?: never; user_note_sealed?: never };

export type ItemDetail = {
  id: string;
  kind: ItemKind;
  status: "pending" | "ready" | "failed";
  /** In the one form `toCursorTime` writes: UTC with six digits of fraction. */
  createdAt: string;
  skipAi: boolean;
  /** The owner's title, else the description's, or null. The page picks what to show when there is none. */
  title: string | null;
  /** The owner has set the title (USE-50). */
  titleChanged: boolean;
  /** The owner has added or removed tags (USE-50). Which tags are whose is never sent. */
  tagsChanged: boolean;
  /** The stored address exactly as saved. Link items only. Untrusted: only `safeHttpUrl` may turn it into a link. */
  url: string | null;
  /**
   * Link items only: the address the link led to when it was last read, when
   * that differs from `url`; otherwise null. Chosen by the page, not the
   * owner, and untrusted as `url` is (threat 187).
   */
  finalUrl: string | null;
  note: string | null;
  summary: string | null;
  tags: string[];
  /** The start of the read text and whether there is more. Null when there is none. */
  text: { start: string; more: boolean } | null;
  /** The label of the capture token that added the item, revoked or not. Null when a session added it, the token is deleted, or the item is `unreadable`. Untrusted text. */
  tokenLabel: string | null;
  /**
   * Image items only. `url` is the item's own image route (USE-130), or null
   * when the item has no file in the owner's folder. Never a storage link.
   */
  image: { url: string | null } | null;
  /**
   * Its saved content can't be read (USE-136): the page shows one fixed
   * state, its kind and date, and Delete. Every field of content is then
   * empty: null, false or none, with no picture and no token label.
   */
  unreadable: boolean;
};

/**
 * The first `count` code points of `text`, and whether anything was left.
 * Never splits a pair of surrogates; a lone one counts as one.
 */
export function takeCodePoints(text: string, count: number): { start: string; more: boolean } {
  let end = 0;
  for (let taken = 0; taken < count && end < text.length; taken += 1) {
    end += text.codePointAt(end)! > 0xffff ? 2 : 1;
  }
  return { start: text.slice(0, end), more: end < text.length };
}

function rowContent(row: ReadableItem): z.infer<typeof contentSchema> | null {
  return (Array.isArray(row.item_content) ? row.item_content[0] : row.item_content) ?? null;
}

function storedContent(row: StoredItem): z.infer<typeof sealedContentSchema> | null {
  return (Array.isArray(row.item_content) ? row.item_content[0] : row.item_content) ?? null;
}

function contentOf(row: ReadableItem) {
  // "Don't analyze" hides whatever a description left behind, so the page
  // matches its own sentence "There is no summary". The owner's own title and
  // added tags are not a description, and stay.
  if (row.skip_ai) return null;
  return rowContent(row);
}

const filled = (text: string | null | undefined): string | null => (text ? text : null);

/**
 * The item with `id`, if the caller owns it. Null covers every way of not
 * having it: an id that is not a lower-case UUID (the database is not asked),
 * one that never existed, a deleted item and another account's item, which
 * are all zero rows from the same single read.
 *
 * `supabase` must be the caller's own client, so row-level security decides
 * which rows exist; the `user_id` filter repeats that rule. A database error
 * or an answer of the wrong shape throws `ItemsBackendError` and is never
 * turned into "not found": an outage must not look like a deleted item.
 */
export async function loadItem(supabase: SupabaseClient, userId: string, id: unknown, timeoutMs: number = BACKEND_TIMEOUT_MS): Promise<StoredItem | null> {
  if (!isUuid(id)) return null;
  const { data, error } = await supabase.from("items").select(COLUMNS).eq("id", id).eq("user_id", userId).limit(1).abortSignal(AbortSignal.timeout(timeoutMs));
  // The error is dropped, not passed on: it can quote a row.
  if (error) throw new ItemsBackendError();
  const parsed = z.array(rowSchema).max(1).safeParse(data);
  if (!parsed.success) throw new ItemsBackendError();
  const row = parsed.data[0];
  // The filters were sent; this is the answer checked against them.
  if (row && row.id !== id) throw new ItemsBackendError();
  return row ?? null;
}

const refSchema = z.object({ id: z.string().refine(isUuid), kind: z.enum(["link", "image", "note"]), file_path: z.string().nullable() });

/** What delete and the image route need of an item, and nothing of its content. */
export type ItemRef = z.infer<typeof refSchema>;

/**
 * The item with `id`, if the caller owns it, as `loadItem` finds it, but
 * only its id, kind and file path: delete and the image route never open
 * content, so they work on an item that can't be read (USE-136), and a
 * thumbnail does not read the whole page text.
 */
export async function loadItemRef(supabase: SupabaseClient, userId: string, id: unknown, timeoutMs: number = BACKEND_TIMEOUT_MS): Promise<ItemRef | null> {
  if (!isUuid(id)) return null;
  const { data, error } = await supabase.from("items").select("id, kind, file_path").eq("id", id).eq("user_id", userId).limit(1).abortSignal(AbortSignal.timeout(timeoutMs));
  // The error is dropped, not passed on: it can quote a row.
  if (error) throw new ItemsBackendError();
  const parsed = z.array(refSchema).max(1).safeParse(data);
  if (!parsed.success) throw new ItemsBackendError();
  const row = parsed.data[0];
  if (row && row.id !== id) throw new ItemsBackendError();
  return row ?? null;
}

/** True when any of the item's 11 content columns holds a sealed value, whether or not it opens. */
export function holdsSealedValue(row: StoredItem): boolean {
  const content = storedContent(row);
  return [
    row.source_url_sealed,
    row.final_url_sealed,
    row.user_note_sealed,
    content?.title_sealed,
    content?.summary_sealed,
    content?.item_type_sealed,
    content?.tags_sealed,
    content?.extracted_text_sealed,
    content?.owner_title_sealed,
    content?.owner_tags_added_sealed,
    content?.owner_tags_removed_sealed,
  ].some((value) => value !== null && value !== undefined);
}

/**
 * The item with every field the page, its endpoints and a correction's reply
 * show in its one form (src/lib/items/sealed-read.ts), or `{ unreadable }`.
 * The fields: a link's address and final address, the note, the owner's
 * title and tags, and, unless the item is marked "don't analyze", the AI's
 * title, summary, tags and read text. The type is not shown, and is not
 * opened. A key that can't be read throws `ItemsBackendError`, like any
 * failed read.
 */
export async function openItem(row: StoredItem, key: ReadKey, writeLine: (line: string) => void): Promise<ReadableItem | Unreadable> {
  const content = storedContent(row);
  const link = row.kind === "link";
  const described = !row.skip_ai;
  let opened;
  try {
    opened = await openFields(
      row.id,
      {
        sourceUrl: { field: "items.source_url", readable: link ? row.source_url : null, sealed: link ? row.source_url_sealed : null },
        finalUrl: { field: "items.final_url", readable: link ? row.final_url : null, sealed: link ? row.final_url_sealed : null },
        note: { field: "items.user_note", readable: row.user_note, sealed: row.user_note_sealed },
        ownerTitle: { field: "item_content.owner_title", readable: content?.owner_title, sealed: content?.owner_title_sealed },
        ownerTagsAdded: { field: "item_content.owner_tags_added", readable: content?.owner_tags_added, sealed: content?.owner_tags_added_sealed },
        ownerTagsRemoved: { field: "item_content.owner_tags_removed", readable: content?.owner_tags_removed, sealed: content?.owner_tags_removed_sealed },
        title: { field: "item_content.title", readable: described ? content?.title : null, sealed: described ? content?.title_sealed : null },
        summary: { field: "item_content.summary", readable: described ? content?.summary : null, sealed: described ? content?.summary_sealed : null },
        tags: { field: "item_content.tags", readable: described ? content?.tags : null, sealed: described ? content?.tags_sealed : null },
        text: { field: "item_content.extracted_text", readable: described ? content?.extracted_text : null, sealed: described ? content?.extracted_text_sealed : null },
      },
      key,
      writeLine,
    );
  } catch (error) {
    if (error instanceof KeyStoreError) throw new ItemsBackendError();
    throw error;
  }
  if (isUnreadable(opened)) return opened;
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    source_url: opened.sourceUrl,
    final_url: opened.finalUrl,
    user_note: opened.note,
    skip_ai: row.skip_ai,
    created_at: row.created_at,
    file_path: row.file_path,
    item_content:
      content === null
        ? null
        : {
            title: opened.title,
            summary: opened.summary,
            tags: opened.tags,
            extracted_text: opened.text,
            owner_title: opened.ownerTitle,
            owner_tags_added: opened.ownerTagsAdded,
            owner_tags_removed: opened.ownerTagsRemoved,
          },
    capture_tokens: row.capture_tokens,
  };
}

const tokenLabelOf = (row: Pick<ReadableItem, "capture_tokens">) => filled((Array.isArray(row.capture_tokens) ? row.capture_tokens[0] : row.capture_tokens)?.label?.trim());

/**
 * What the browser is sent for an item whose content can't be read
 * (USE-136): what is not content, and nothing else. The label of the token
 * that added it stays behind too: it is not content, but the fixed state
 * does not show it.
 */
export function unreadableItemDetail(row: StoredItem): ItemDetail {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    createdAt: toCursorTime(row.created_at) ?? "",
    skipAi: row.skip_ai,
    title: null,
    titleChanged: false,
    tagsChanged: false,
    url: null,
    finalUrl: null,
    note: null,
    summary: null,
    tags: [],
    text: null,
    tokenLabel: null,
    image: null,
    unreadable: true,
  };
}

/** The whole read text of an item, or null when it has none (or is marked "don't analyze"). */
export function readTextOf(row: ReadableItem): string | null {
  return filled(contentOf(row)?.extracted_text);
}

/**
 * What the browser is sent for one item. Never the file path, the owner's
 * id, the model, or more of the read text than its start. `userId` is the
 * signed-in caller's, which decides whether the item's file is one the image
 * route serves; without it an image item's `url` is null.
 */
export function toItemDetail(row: ReadableItem, userId: string | null = null): ItemDetail {
  const content = contentOf(row);
  const owner = rowContent(row);
  const text = readTextOf(row);
  // The owner's title over the AI's. The AI's tags without those the owner
  // removed, then those the owner added; for "don't analyze", only the
  // owner's added tags. The removed list itself never leaves the server.
  const tags = effectiveTags(content?.tags ?? [], owner?.owner_tags_added ?? null, owner?.owner_tags_removed ?? null);
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    createdAt: toCursorTime(row.created_at) ?? "",
    skipAi: row.skip_ai,
    title: filled(owner?.owner_title) ?? filled(content?.title),
    titleChanged: owner?.owner_title != null,
    tagsChanged: owner?.owner_tags_added != null || owner?.owner_tags_removed != null,
    url: row.kind === "link" ? filled(row.source_url) : null,
    // Not a description: shown whatever "don't analyze" says.
    finalUrl: row.kind === "link" ? finalAddress(row.source_url, row.final_url) : null,
    note: filled(row.user_note),
    summary: filled(content?.summary),
    tags: tags.filter((tag) => tag !== ""),
    text: text === null ? null : takeCodePoints(text, TEXT_START_CODE_POINTS),
    tokenLabel: tokenLabelOf(row),
    image: row.kind === "image" ? { url: userId === null ? null : imageUrlOf(userId, row) } : null,
    unreadable: false,
  };
}
