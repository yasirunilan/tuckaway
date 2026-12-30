import { SEALED_FILE_LABEL, sealFile, sealText, type AccountKey } from "@/lib/crypto";
import { fitsInSpace } from "@/lib/limits/limits";
import { cleanSharedTitle } from "@/lib/items/shared-title";
import { ownWords } from "@/lib/search/fingerprints";
import { TOKENIZER_VERSION } from "@/lib/search/words";

import { CaptureBackendError, type CaptureContext, type LimitReached, type NewItem } from "./context";
import { SEALED_FILE_OVERHEAD } from "./file-size";
import { IMAGE_TYPES, MAX_FILE_BYTES, type CaptureInput, type ImageType, type UploadInput } from "./schema";

export type CaptureResult =
  /** `skipAi`: what the database stored, or null when the caller is not told. */
  | { outcome: "created" | "duplicate"; id: string; skipAi: boolean | null }
  | { outcome: "conflict" | "upload_missing" | "upload_invalid" | "unknown_import" | "import_full" | "upload_expired" }
  /** The account's large writes are over their pace (USE-398). */
  | { outcome: "slow_down" }
  | LimitReached;

export type StoreResult =
  | { outcome: "stored"; id: string }
  | { outcome: "upload_exists" }
  | { outcome: "conflict" }
  /** The image would take the account past its space (USE-101). `limitBytes`: that space. */
  | { outcome: "storage_full"; limitBytes: number }
  /** The account's large writes are over their pace (USE-398). Nothing was stored. */
  | { outcome: "slow_down" };

/**
 * Where an image lives. Every part comes from the server: the folder is the
 * caller's own id, the name is a validated uuid and the extension follows from
 * the accepted type. A client never sends a path, so it cannot name another
 * user's folder. The storage policies and the database check
 * `items_file_in_own_folder` refuse such a path as well.
 */
export function imagePath(userId: string, id: string, contentType: ImageType): string {
  return `${userId}/${id}.${IMAGE_TYPES[contentType]}`;
}

/**
 * Every path an item's image can have, one for each accepted type. An id
 * holds one file whichever type it was sent as (USE-217): storage's trigger
 * refuses a second of these names while one is stored.
 */
export function uploadPaths(userId: string, id: string): string[] {
  return (Object.keys(IMAGE_TYPES) as ImageType[]).map((contentType) => imagePath(userId, id, contentType));
}

/**
 * Save one item. This is a single insert: the database chooses the status,
 * queues the job and counts the capture in the same transaction. Nothing here
 * fetches the link or calls a model.
 *
 * The link and the note are stored sealed with the account's own key, bound
 * to this item, and the words that find them as fingerprints (USE-137), so
 * every way of saving stores them so. `parseCapture` is the only check on
 * what they say: the database can't read them.
 *
 * A link shared from another app may come with the title that app sent
 * (USE-209). It is cleaned here again, whatever the page did, because any
 * signed-in client can send one: what is kept is a plain title, and a title
 * that cleans to nothing, or to the address, is dropped and the link saved
 * without it.
 */
export async function captureItem(
  ctx: CaptureContext,
  key: AccountKey,
  input: CaptureInput,
  newId: () => string = () => crypto.randomUUID(),
): Promise<CaptureResult> {
  const id = input.id ?? newId();
  const note = input.note ?? null;
  const sourceUrl = input.kind === "link" ? input.url : null;
  const sharedTitle = input.kind === "link" && input.sharedTitle !== undefined ? cleanSharedTitle(input.sharedTitle, input.url) : null;
  const row: NewItem = {
    id,
    kind: input.kind,
    // An image with no note has no words of its own, which is a list of none.
    own_words: ownWords(key, { note, sourceUrl, finalUrl: null, sharedTitle }),
    words_version: TOKENIZER_VERSION,
  };
  // Left out when the request leaves it out, so that the database follows the
  // owner's "Don't analyze new items" setting. Never defaulted here.
  if (input.skipAi !== undefined) row.skip_ai = input.skipAi;
  if (note !== null) row.user_note_sealed = sealText(key, "items.user_note", id, note);
  if (sourceUrl !== null) row.source_url_sealed = sealText(key, "items.source_url", id, sourceUrl);
  if (sharedTitle !== null) row.shared_title_sealed = sealText(key, "items.shared_title", id, sharedTitle);

  if (input.kind === "image") {
    // The file must already be in storage, at the one path this caller and
    // this id can have, and be what the upload route stores: a sealed image
    // (USE-140), with the fixed label, holding at least one byte and at most
    // MAX_FILE_BYTES. Its type was checked before it was sealed, and is
    // named by the path's extension.
    const path = imagePath(ctx.userId, id, input.contentType);
    const file = await ctx.fileInfo(path);
    if (!file) return { outcome: "upload_missing" };
    if (file.size <= SEALED_FILE_OVERHEAD || file.size > MAX_FILE_BYTES + SEALED_FILE_OVERHEAD || file.contentType !== SEALED_FILE_LABEL) {
      return { outcome: "upload_invalid" };
    }
    row.file_path = path;
    if (input.importId !== undefined) row.import_id = input.importId;
  }

  const inserted = await ctx.insertItem(row);
  if (inserted.outcome === "daily_limit" || inserted.outcome === "item_limit" || inserted.outcome === "import_cap") return inserted;
  if (!("skipAi" in inserted)) return { outcome: inserted.outcome };
  return { outcome: inserted.outcome, id, skipAi: inserted.skipAi };
}

/**
 * First step of saving an image: store its bytes at the one path this caller
 * and this id can have. No item is saved; `captureItem` confirms the file.
 *
 * The bytes come to the app in one request and go to storage in one request
 * (USE-101): no upload link is signed, because any upload link also opens
 * storage's resumable route, whose unfinished parts no limit can count. The
 * size was capped while the body was read (MAX_FILE_BYTES), and its type
 * checked against its bytes. The space check here is a courtesy that gives
 * the person a clear answer; the trigger on storage.objects holds the limit,
 * races included.
 *
 * The image is stored sealed with the account's own key, bound to this item
 * (USE-140), so storage holds it 29 bytes longer than it is, and the space
 * it is checked against is that size.
 */
export async function storeUpload(
  ctx: CaptureContext,
  key: AccountKey,
  input: UploadInput,
  newId: () => string = () => crypto.randomUUID(),
): Promise<StoreResult> {
  const id = input.id ?? newId();
  // A deleted item's id gets no file: the save would be refused, and the file
  // would be left in storage with no item (threats 46 and 115). Only an id
  // the client chose can be one.
  if (input.id !== undefined && (await ctx.idDeleted(id))) return { outcome: "conflict" };

  const path = imagePath(ctx.userId, id, input.contentType);
  // A file already stored for this id: an earlier try whose confirm was lost,
  // or another upload of the id. Looked for under all three names, since one
  // sent as another type holds the id too (USE-217). Only an id the client
  // chose can have one.
  const found = async () =>
    input.id !== undefined && (await Promise.all(uploadPaths(ctx.userId, id).map((at) => ctx.fileInfo(at)))).some((file) => file !== null);
  // Before the space is looked at: such a file is counted in the space used,
  // and its confirm must still go through.
  if (await found()) return { outcome: "upload_exists" };

  // What storage will hold, and count against the account's space.
  const storedBytes = input.bytes.byteLength + SEALED_FILE_OVERHEAD;
  const full = async (): Promise<StoreResult | null> => {
    const space = await ctx.fileSpace();
    if (space === null || fitsInSpace(space, storedBytes)) return null;
    // The space may be full just because another upload of this id stored
    // its file after the look above, as when a retry is sent while the first
    // try is still being stored (USE-131). This upload would add nothing to
    // that file, so it gets the look's answer, and the client confirms the
    // item: the client takes storage_full as final.
    return (await found()) ? { outcome: "upload_exists" } : { outcome: "storage_full", limitBytes: space.max };
  };
  // An image that cannot fit is not sent to storage at all.
  const refused = await full();
  if (refused) return refused;

  let stored: Awaited<ReturnType<CaptureContext["storeFile"]>>;
  try {
    stored = await ctx.storeFile(path, sealFile(key, id, input.bytes));
  } catch (error) {
    // Another upload of the account's can take the room between the look
    // above and the bytes, and storage's trigger then refuses them. Read
    // again, that is space, or this id's own file, not a fault.
    if (error instanceof CaptureBackendError) {
      const late = await full();
      if (late) return late;
      // The trigger also refuses a second file for this id (USE-217), which
      // storage answers 409 as for the same name. Looked for here too, so
      // the answer doesn't rest on how storage words that refusal.
      if (await found()) return { outcome: "upload_exists" };
      // Asked last: room and a file already there are answers that last,
      // and the pace passes by itself.
      if (await ctx.overWritePace?.()) return { outcome: "slow_down" };
    }
    throw error;
  }
  // Another upload of this id, sent at the same moment, stored its file
  // first: under this name, or under another, which storage's trigger then
  // refuses this one for (USE-217).
  if (stored === "exists") return { outcome: "upload_exists" };
  return { outcome: "stored", id };
}
