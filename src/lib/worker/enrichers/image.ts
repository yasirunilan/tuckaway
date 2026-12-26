import { isInOwnFolder } from "@/lib/storage-path";
import { cutText } from "@/lib/text";

import { EnrichError } from "../errors";
import type { FileRead } from "../queue";
import { checkImage } from "@/lib/images/image-bytes";
import { FALLBACK_TITLE_CHARS } from "./note";
import type { Enricher, FileEnrichContext } from "./types";

/** The largest file the worker loads. The same as the bucket's own limit. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** An image job held at its owner's image allowance (USE-166). */
export const dataBudgetHeld = () => new EnrichError("data_budget", true, { giveBackAttempt: true, notBeforeSeconds: 0, nextUtcDay: true });

/** The title of an image when the model gave none and the owner wrote no note. */
export const FALLBACK_IMAGE_TITLE = "Saved image";

/**
 * Reads a saved image and hands it to the describe step.
 *
 * The file is untrusted: storage keeps whatever was uploaded under the type
 * it was labelled with. Nothing reaches a model unless the bytes are a whole
 * JPEG, PNG or WebP of a bounded size in pixels, and what is sent is a copy
 * built from the parts a decoder needs (see image-bytes.ts). Every
 * refusal is a fixed code; the path, the bytes and anything read from them
 * never go into an error or a log.
 */
export const enrichImage: Enricher<FileEnrichContext> = async (item, { readFile }) => {
  const path = item.filePath;
  // The database requires an image to have a file, so this is a row that was
  // changed behind the app's back. Trying again would not help.
  if (!path) throw new EnrichError("missing_file", false);
  // The first of two checks before a read with the service key; the reader
  // makes the second against the job's user. A path that fails it was not
  // written by capture, and no retry will move it.
  if (!isInOwnFolder(item.userId, path)) throw new EnrichError("file_outside_folder", false);

  let file: FileRead;
  try {
    file = await readFile(path, MAX_IMAGE_BYTES);
  } catch {
    // Storage did not answer or failed. That can pass, so it is tried again.
    throw new EnrichError("file_unreadable", true);
  }
  if (file.status === "refused") throw new EnrichError("file_outside_folder", false);
  // Capture saves an item only after its file exists, and a file is replaced
  // only by its own clean copy (USE-58). That copy is no longer than the file
  // but for the one padding byte a WebP may gain, and is never written over
  // the 10 MB limit, so a file that is gone or too large will stay that way.
  // Whether this read the original or the clean copy, the model is sent the
  // same bytes.
  if (file.status === "missing") throw new EnrichError("file_missing", false);
  if (file.status === "too_large") throw new EnrichError("file_too_large", false);
  // The file won't open with the account's key (USE-140): the same code and
  // permanence as a link or a note that won't open. No model is asked.
  if (file.status === "unreadable") throw new EnrichError("unreadable", false);
  // The owner is at their image allowance (USE-166): nothing was read and no
  // model is asked. The job goes back with its attempt and waits for the
  // next UTC day, so a raised allowance reaches it then; until the cycle
  // turns it is checked once a day.
  if (file.status === "over_budget") throw dataBudgetHeld();

  const image = checkImage(file.data);
  if (image.status === "not_an_image") throw new EnrichError("not_an_image", false);
  // A whole image that declares more pixels than is sent to any model. The
  // file will not shrink, so this is not tried again.
  if (image.status === "too_many_pixels") throw new EnrichError("too_many_pixels", false);

  const note = item.userNote?.trim() ?? "";
  const firstLine = cutText(note.split("\n", 1)[0].trim(), FALLBACK_TITLE_CHARS);
  return {
    // The type found in the bytes, not the one the file was labelled with.
    input: { kind: "image", data: image.data, mediaType: image.mediaType },
    // No extractedText: the words in an image are known only from the reply.
    embedText: note,
    fallback: { title: firstLine || FALLBACK_IMAGE_TITLE, itemType: "image" },
  };
};
