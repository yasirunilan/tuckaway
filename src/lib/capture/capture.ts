import { fitsInSpace } from "@/lib/limits/limits";

import { CaptureBackendError, type CaptureContext, type LimitReached, type NewItem } from "./context";
import { IMAGE_TYPES, MAX_FILE_BYTES, type CaptureInput, type ImageType, type UploadInput } from "./schema";

export type CaptureResult =
  /** `skipAi`: what the database stored, or null when the caller is not told. */
  | { outcome: "created" | "duplicate"; id: string; skipAi: boolean | null }
  | { outcome: "conflict" | "upload_missing" | "upload_invalid" | "unknown_import" | "import_full" | "upload_expired" }
  | LimitReached;

export type ReserveResult =
  | { outcome: "reserved"; id: string; upload: { url: string; method: "PUT"; contentType: ImageType } }
  | { outcome: "upload_exists" }
  | { outcome: "conflict" }
  /** The image would take the account past its space (USE-101). `limitBytes`: that space. */
  | { outcome: "storage_full"; limitBytes: number };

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
 * Save one item. This is a single insert: the database chooses the status,
 * queues the job and counts the capture in the same transaction. Nothing here
 * fetches the link or calls a model.
 */
export async function captureItem(
  ctx: CaptureContext,
  input: CaptureInput,
  newId: () => string = () => crypto.randomUUID(),
): Promise<CaptureResult> {
  const id = input.id ?? newId();
  const row: NewItem = { id, kind: input.kind };
  // Left out when the request leaves it out, so that the database follows the
  // owner's "Don't analyze new items" setting. Never defaulted here.
  if (input.skipAi !== undefined) row.skip_ai = input.skipAi;
  if (input.note !== undefined) row.user_note = input.note;

  if (input.kind === "link") {
    row.source_url = input.url;
  } else if (input.kind === "image") {
    // The file must already be in storage, at the one path this caller and
    // this id can have, and be what the request says it is.
    const path = imagePath(ctx.userId, id, input.contentType);
    const file = await ctx.fileInfo(path);
    if (!file) return { outcome: "upload_missing" };
    if (file.size <= 0 || file.size > MAX_FILE_BYTES || file.contentType !== input.contentType) {
      return { outcome: "upload_invalid" };
    }
    row.file_path = path;
    if (input.importId !== undefined) row.import_id = input.importId;
  }

  const inserted = await ctx.insertItem(row);
  if (inserted.outcome === "daily_limit" || inserted.outcome === "item_limit") return inserted;
  if (!("skipAi" in inserted)) return { outcome: inserted.outcome };
  return { outcome: inserted.outcome, id, skipAi: inserted.skipAi };
}

/**
 * First step of saving an image: hand out a link for one upload. Nothing is
 * saved. The declared size is only a courtesy check; storage enforces the real
 * limits when the bytes arrive (the bucket's file size, and the account's
 * space through the trigger on storage.objects), and `captureItem` checks
 * what was stored.
 */
export async function reserveUpload(
  ctx: CaptureContext,
  input: UploadInput,
  newId: () => string = () => crypto.randomUUID(),
): Promise<ReserveResult> {
  const id = input.id ?? newId();
  // A deleted item's id gets no link: the save would be refused, and the file
  // would be left in storage with no item (threats 46 and 115). Only an id
  // the client chose can be one.
  if (input.id !== undefined && (await ctx.idDeleted(id))) return { outcome: "conflict" };

  const full = async (): Promise<ReserveResult | null> => {
    const space = await ctx.fileSpace();
    return space !== null && !fitsInSpace(space, input.size) ? { outcome: "storage_full", limitBytes: space.max } : null;
  };

  let signed: Awaited<ReturnType<CaptureContext["createUploadUrl"]>>;
  try {
    signed = await ctx.createUploadUrl(imagePath(ctx.userId, id, input.contentType));
  } catch (error) {
    // Storage tests its rules when it signs, and its trigger refuses an
    // account already at its limit. Read again, that is space, not a fault.
    if (error instanceof CaptureBackendError) {
      const refused = await full();
      if (refused) return refused;
    }
    throw error;
  }
  // Before the space is looked at: a file already uploaded for this id is
  // counted in the space used, and its confirm must still go through.
  if (signed === "exists") return { outcome: "upload_exists" };
  // An image that cannot fit gets no link. The link signed above is dropped
  // unused: a link stores nothing.
  const refused = await full();
  if (refused) return refused;
  return { outcome: "reserved", id, upload: { url: signed.url, method: "PUT", contentType: input.contentType } };
}
