import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { isInOwnFolder } from "@/lib/storage-path";

import { effectiveTags } from "./corrections";
import { isUuid, toCursorTime } from "./cursor";
import { BACKEND_TIMEOUT_MS, ItemsBackendError } from "./list";
import type { ItemKind } from "./summary";
import { finalAddress, safeStorageUrl } from "./url";

// One saved item, read for its owner. `loadItem` decides whether the item
// exists for the caller, and `toItemDetail` decides what leaves the server;
// the page and the three item endpoints all go through the two, so there is
// one answer to "not found" and one list of fields that are sent.

/** How long a signed link to a stored picture works. Used for the page's first link and for every later one. */
export const IMAGE_LINK_SECONDS = 300;
/** The page arrives with this much of the read text; the rest is fetched when "Show all" is pressed. */
export const TEXT_START_CODE_POINTS = 1200;

const BUCKET = "items";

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

// Named columns only. Of the capture token that added an item, the label and
// nothing else: its hash is not granted to a signed-in user, and its id, its
// times and whether it is revoked are not the item page's to show. The token
// row is read through the caller's own session like the item, so row-level
// security decides that it exists; the item can only name its owner's token.
const COLUMNS = "id, kind, status, source_url, final_url, user_note, skip_ai, created_at, file_path, item_content(title, summary, tags, extracted_text, owner_title, owner_tags_added, owner_tags_removed), capture_tokens(label)";

const tokenSchema = z.object({ label: z.string().nullable() });

const rowSchema = z.object({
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

/** The item as stored. It holds the file path and the whole read text, so it never leaves the server as it is. */
export type StoredItem = z.infer<typeof rowSchema>;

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
  /** The label of the capture token that added the item, revoked or not. Null when a session added it or the token is deleted. Untrusted text. */
  tokenLabel: string | null;
  /** Image items only. `url` is a signed link, or null when one could not be made. */
  image: { url: string | null } | null;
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

function rowContent(row: StoredItem) {
  return (Array.isArray(row.item_content) ? row.item_content[0] : row.item_content) ?? null;
}

function contentOf(row: StoredItem) {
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

/** The whole read text of an item, or null when it has none (or is marked "don't analyze"). */
export function readTextOf(row: StoredItem): string | null {
  return filled(contentOf(row)?.extracted_text);
}

/**
 * What the browser is sent for one item. Never the file path, the owner's
 * id, the model, or more of the read text than its start. `imageUrl` is the
 * signed link for an image item, already checked by `signImageLink`.
 */
export function toItemDetail(row: StoredItem, imageUrl: string | null = null): ItemDetail {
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
    tokenLabel: filled((Array.isArray(row.capture_tokens) ? row.capture_tokens[0] : row.capture_tokens)?.label?.trim()),
    image: row.kind === "image" ? { url: imageUrl } : null,
  };
}

/**
 * A short-lived link to the item's own stored picture, or null. It signs the
 * path recorded on the item and nothing else: there is no parameter for a
 * path, a size or a download name. The path must lie in the caller's own
 * folder (`isInOwnFolder`), storage applies its folder rule again because the
 * call is made with the caller's rights, and the link is handed on only if it
 * points at the configured storage service. Never throws, and logs nothing: a
 * storage error can name a path.
 */
export async function signImageLink(
  supabase: SupabaseClient,
  userId: string,
  row: Pick<StoredItem, "kind" | "file_path">,
  storageBase: string,
  seconds: number = IMAGE_LINK_SECONDS,
): Promise<string | null> {
  const signed = await signImage(supabase, userId, row, storageBase, seconds);
  return typeof signed === "string" ? null : signed.url;
}

/**
 * Why no link was made.
 * - `refused`: the item is not an image, or its path is not in the caller's folder. Storage was not asked.
 * - `missing`: storage has no such file for this caller. That lasts: asking again gives the same.
 * - `failed`: storage did not answer, or answered with something unusable. Another try can work.
 */
export type NoImageLink = "refused" | "missing" | "failed";

/** Storage's own way of saying there is no such object: read from its status, never from its message. */
function isMissingObject(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const { status, statusCode } = error as { status?: unknown; statusCode?: unknown };
  return status === 404 || statusCode === 404 || statusCode === "404";
}

/** `signImageLink`, saying why when there is no link. Never throws and logs nothing. */
export async function signImage(
  supabase: SupabaseClient,
  userId: string,
  row: Pick<StoredItem, "kind" | "file_path">,
  storageBase: string,
  seconds: number = IMAGE_LINK_SECONDS,
): Promise<{ url: string } | NoImageLink> {
  if (row.kind !== "image" || !row.file_path || !isInOwnFolder(userId, row.file_path)) return "refused";
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The storage client takes no cancel signal, so the wait is bounded here.
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), BACKEND_TIMEOUT_MS);
    });
    const signed = await Promise.race([supabase.storage.from(BUCKET).createSignedUrl(row.file_path, seconds), timeout]);
    clearTimeout(timer);
    if (!signed) return "failed";
    if (signed.error) return isMissingObject(signed.error) ? "missing" : "failed";
    const url = safeStorageUrl(signed.data?.signedUrl, storageBase);
    return url ? { url } : "failed";
  } catch {
    return "failed";
  }
}
