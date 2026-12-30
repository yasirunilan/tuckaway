import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { KeyStoreError } from "@/lib/keys/session";

import { effectiveTags } from "./corrections";
import { isUuid, toCursorTime } from "./cursor";
import { imageUrlOf } from "./image-url";
import { BACKEND_TIMEOUT_MS, ItemsBackendError } from "./list";
import { toReadFailure, type ReadFailure } from "./read-failure";
import { isUnreadable, openFields, type ReadKey, type Unreadable } from "./sealed-read";
import { showsSharedTitle } from "./shared-title";
import { pageTitle, type ItemKind } from "./summary";
import { finalAddress } from "./url";

// One saved item, read for its owner. `loadItem` decides whether the item
// exists for the caller, `openItem` opens what of it is sealed (USE-136),
// and `toItemDetail` decides what leaves the server; the page and the item
// endpoints all go through the three, so there is one answer to "not found",
// one rule for content that can't be read, and one list of fields that are
// sent.

/** The page arrives with this much of the read text; the rest is fetched when "Show all" is pressed. */
export const TEXT_START_CODE_POINTS = 1200;

// What the item's content row holds, all of it sealed (USE-143), and when
// the row was last written (`contentStamps`). Absent only in rows made up by
// unit tests.
const contentSchema = z.object({
  title_sealed: z.string().nullish(),
  summary_sealed: z.string().nullish(),
  tags_sealed: z.string().nullish(),
  extracted_text_sealed: z.string().nullish(),
  owner_title_sealed: z.string().nullish(),
  owner_tags_added_sealed: z.string().nullish(),
  owner_tags_removed_sealed: z.string().nullish(),
  updated_at: z.string().nullish(),
  owner_changed_at: z.string().nullish(),
});

// Named columns only. Of the capture token that added an item, the label and
// nothing else: its hash is not granted to a signed-in user, and its id, its
// times and whether it is revoked are not the item page's to show. The token
// row is read through the caller's own session like the item, so row-level
// security decides that it exists; the item can only name its owner's token.
const COLUMNS =
  "id, kind, status, read_failure, source_url_sealed, final_url_sealed, user_note_sealed, shared_title_sealed, skip_ai, created_at, file_path, small_file_path, " +
  "item_content(title_sealed, summary_sealed, tags_sealed, extracted_text_sealed, owner_title_sealed, owner_tags_added_sealed, owner_tags_removed_sealed, updated_at, owner_changed_at), " +
  "capture_tokens(label)";

const tokenSchema = z.object({ label: z.string().nullable() });

// No readable column is named: zod drops keys it does not know, so a row that
// still carries one is read as if it did not (USE-143).
const rowSchema = z.object({
  id: z.string().refine(isUuid),
  kind: z.enum(["link", "image", "note"]),
  status: z.enum(["pending", "ready", "failed"]),
  // Why a failed item couldn't be read (USE-207). Any text is taken here and
  // only a known value is sent (`toReadFailure`), so a value a later
  // migration adds never stops the page. Absent only in rows made up by unit
  // tests.
  read_failure: z.string().nullish(),
  source_url_sealed: z.string().nullish(),
  // Where the link led when it was last read (USE-57).
  final_url_sealed: z.string().nullish(),
  user_note_sealed: z.string().nullish(),
  // The title a sharing app sent with a link (USE-209), opened only while the page shows it.
  shared_title_sealed: z.string().nullish(),
  skip_ai: z.boolean(),
  created_at: z.string().refine((value) => toCursorTime(value) !== null),
  file_path: z.string().nullable(),
  // The picture's small copy (USE-115). Absent only in rows made up by unit tests.
  small_file_path: z.string().nullish(),
  // One object or a list of at most one, depending on how the database API reads the relationship.
  item_content: z.union([contentSchema, z.array(contentSchema)]).nullable(),
  // Null when a session saved the item, or when the token has been deleted.
  capture_tokens: z.union([tokenSchema, z.array(tokenSchema)]).nullable().optional(),
});

/**
 * The item as stored, its content sealed. It holds the file path and sealed
 * values, so it never leaves the server as it is, and it is opened
 * (`openItem`) before anything of its content is shown.
 */
export type StoredItem = z.infer<typeof rowSchema>;

type Token = z.infer<typeof tokenSchema>;

/** An item's content, opened. Null: none (for the owner's fields, not changed by the owner, USE-50). */
export type OpenedContent = {
  title: string | null;
  summary: string | null;
  tags: string[] | null;
  extracted_text: string | null;
  owner_title?: string | null;
  owner_tags_added?: string[] | null;
  owner_tags_removed?: string[] | null;
};

/**
 * The item with every field the page shows opened: what `openItem` gives.
 * It has no sealed field, so a stored item that was not opened is not one of
 * these. The names are the opened fields', not columns: none of them is
 * stored readable.
 */
export type ReadableItem = {
  id: string;
  kind: ItemKind;
  status: "pending" | "ready" | "failed";
  /** As stored, not yet checked (USE-207). Absent only in items made up by unit tests. */
  read_failure?: string | null;
  source_url: string | null;
  /** Where the link led when it was last read (USE-57). Absent only in items made up by unit tests. */
  final_url?: string | null;
  user_note: string | null;
  /**
   * A link's title as its sharing app sent it (USE-209), opened only while
   * the page shows it (`showsSharedTitle`), and null at any other time.
   * Absent only in items made up by unit tests.
   */
  shared_title?: string | null;
  skip_ai: boolean;
  created_at: string;
  file_path: string | null;
  /** The picture's small copy (USE-115). Absent only in items made up by unit tests. */
  small_file_path?: string | null;
  item_content: OpenedContent | OpenedContent[] | null;
  capture_tokens?: Token | Token[] | null;
  source_url_sealed?: never;
  final_url_sealed?: never;
  user_note_sealed?: never;
  shared_title_sealed?: never;
};

export type ItemDetail = {
  id: string;
  kind: ItemKind;
  status: "pending" | "ready" | "failed";
  /**
   * Why a failed item couldn't be read, as one of the fixed values, or null:
   * not failed, or a reason the page shows the general words for (USE-207).
   * Decides the words and whether Try again is offered; `retry_item` decides
   * whether a try is queued.
   */
  readFailure: ReadFailure | null;
  /** In the one form `toCursorTime` writes: UTC with six digits of fraction. */
  createdAt: string;
  skipAi: boolean;
  /** The owner's title, else the description's, or null. The page picks what to show when there is none. */
  title: string | null;
  /**
   * Link items only: the title the sharing app sent (USE-209), while the page
   * shows it in place of the address: the page couldn't be read, or isn't to
   * be (USE-261), and there is no title of the owner's or the description's.
   * Otherwise null. Plain text, and never the description's: a correction's
   * words are made from `title` alone.
   */
  sharedTitle: string | null;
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
   * `small` (USE-115): whether the item has a small copy for the home list.
   * When it is false the page makes one from the picture it shows; left out
   * (an older reply, or one made up by a unit test), the page makes none.
   */
  image: { url: string | null; small?: boolean } | null;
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

/** The item's opened content, or null when it has none. */
export function rowContent(row: ReadableItem): OpenedContent | null {
  return (Array.isArray(row.item_content) ? row.item_content[0] : row.item_content) ?? null;
}

function storedContent(row: StoredItem): z.infer<typeof contentSchema> | null {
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

const refSchema = z.object({
  id: z.string().refine(isUuid),
  kind: z.enum(["link", "image", "note"]),
  file_path: z.string().nullable(),
  // The picture's small copy (USE-115). Absent only in rows made up by unit tests.
  small_file_path: z.string().nullish(),
});

/** What delete, the image route and the small copy's endpoint need of an item, and nothing of its content. */
export type ItemRef = z.infer<typeof refSchema>;

/**
 * The item with `id`, if the caller owns it, as `loadItem` finds it, but
 * only its id, kind and two file paths: delete, the image route and the
 * small copy's endpoint never open content, so they work on an item that
 * can't be read (USE-136), and a thumbnail does not read the whole page text.
 */
export async function loadItemRef(supabase: SupabaseClient, userId: string, id: unknown, timeoutMs: number = BACKEND_TIMEOUT_MS): Promise<ItemRef | null> {
  if (!isUuid(id)) return null;
  const { data, error } = await supabase
    .from("items")
    .select("id, kind, file_path, small_file_path")
    .eq("id", id)
    .eq("user_id", userId)
    .limit(1)
    .abortSignal(AbortSignal.timeout(timeoutMs));
  // The error is dropped, not passed on: it can quote a row.
  if (error) throw new ItemsBackendError();
  const parsed = z.array(refSchema).max(1).safeParse(data);
  if (!parsed.success) throw new ItemsBackendError();
  const row = parsed.data[0];
  if (row && row.id !== id) throw new ItemsBackendError();
  return row ?? null;
}

/**
 * When an item's content was last written, by the AI and by its owner: both
 * null when it has none. As the exact text the database sent, for a
 * correction to send back (USE-137): a Date would drop the microseconds.
 */
export function contentStamps(row: StoredItem): { updatedAt: string | null; ownerChangedAt: string | null } {
  const content = storedContent(row);
  return { updatedAt: content?.updated_at ?? null, ownerChangedAt: content?.owner_changed_at ?? null };
}

/**
 * The item with every field the page, its endpoints and a correction's reply
 * show opened (src/lib/items/sealed-read.ts), or `{ unreadable }`.
 * The fields: a link's address and final address, the note, the owner's
 * title and tags, and, unless the item is marked "don't analyze", the AI's
 * title, summary, tags and read text. A link's shared title is opened only
 * while the page shows it (USE-209). The type is not shown, and is not
 * read. A key that can't be read throws `ItemsBackendError`, like any
 * failed read.
 */
export async function openItem(row: StoredItem, key: ReadKey, writeLine: (line: string) => void): Promise<ReadableItem | Unreadable> {
  const content = storedContent(row);
  const link = row.kind === "link";
  const described = !row.skip_ai;
  // From what is stored, whatever "don't analyze" hides, as search decides.
  const sharedTitleShown = showsSharedTitle({
    kind: row.kind,
    status: row.status,
    skipAi: row.skip_ai,
    readFailure: row.read_failure,
    titleSealed: content?.title_sealed,
    ownerTitleSealed: content?.owner_title_sealed,
  });
  let opened;
  try {
    opened = await openFields(
      row.id,
      {
        sourceUrl: { field: "items.source_url", sealed: link ? row.source_url_sealed : null },
        finalUrl: { field: "items.final_url", sealed: link ? row.final_url_sealed : null },
        note: { field: "items.user_note", sealed: row.user_note_sealed },
        sharedTitle: { field: "items.shared_title", sealed: sharedTitleShown ? row.shared_title_sealed : null },
        ownerTitle: { field: "item_content.owner_title", sealed: content?.owner_title_sealed },
        ownerTagsAdded: { field: "item_content.owner_tags_added", sealed: content?.owner_tags_added_sealed },
        ownerTagsRemoved: { field: "item_content.owner_tags_removed", sealed: content?.owner_tags_removed_sealed },
        title: { field: "item_content.title", sealed: described ? content?.title_sealed : null },
        summary: { field: "item_content.summary", sealed: described ? content?.summary_sealed : null },
        tags: { field: "item_content.tags", sealed: described ? content?.tags_sealed : null },
        text: { field: "item_content.extracted_text", sealed: described ? content?.extracted_text_sealed : null },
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
    read_failure: row.read_failure ?? null,
    source_url: opened.sourceUrl,
    final_url: opened.finalUrl,
    user_note: opened.note,
    shared_title: opened.sharedTitle,
    skip_ai: row.skip_ai,
    created_at: row.created_at,
    file_path: row.file_path,
    small_file_path: row.small_file_path ?? null,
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
    readFailure: toReadFailure(row.read_failure),
    createdAt: toCursorTime(row.created_at) ?? "",
    skipAi: row.skip_ai,
    title: null,
    sharedTitle: null,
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
    readFailure: toReadFailure(row.read_failure),
    createdAt: toCursorTime(row.created_at) ?? "",
    skipAi: row.skip_ai,
    title: pageTitle(owner?.owner_title, owner?.title, row.skip_ai),
    sharedTitle: row.kind === "link" ? filled(row.shared_title) : null,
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
    // `small` says only whether a small copy is recorded, never its name.
    image: row.kind === "image" ? { url: userId === null ? null : imageUrlOf(userId, row), small: typeof row.small_file_path === "string" } : null,
    unreadable: false,
  };
}
