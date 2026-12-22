import "server-only";

import { SMALL_IMAGE_STORED_MAX_BYTES } from "@/lib/images/small-size";
import { isOwnImagePath, isOwnSmallImagePath } from "@/lib/storage-path";
import { serviceStorageHeaders } from "@/lib/supabase/service";

// The only module that reads a stored picture's bytes for a browser (USE-130,
// decision 118). Since USE-133 (decision 144, threat 239) it reads with the
// service key, and CLAUDE.md rule 2 names it: anything the route did with the
// session's own token, the person could do with the same token, so storage
// now refuses every session a download, and only a holder of the service key
// can read a file. The read is tied to one account by three things:
//
//   - the image route has counted the file's units, from storage's own record
//     of the file (`take_image_file`, USE-183, or for a small copy
//     `take_small_image_file`, USE-115), and read the item with the caller's
//     own session, under row-level security, and the path is that item's
//     recorded file;
//   - `isOwnImagePath` or `isOwnSmallImagePath` here, before the key is read
//     or storage is asked: an app-made picture, or its small copy (USE-115),
//     directly in the signed-in caller's own folder;
//   - the file is sealed with the caller's account key for that item and
//     its own field (USE-140, USE-115), so another account's or item's file,
//     or an original read as a small copy, won't open.
//
// With no service key (a preview deployment), the read fails: it never falls
// back to the session.
//
// It asks for the one object, for no more than the bytes the route counted
// (`Range`, USE-183, decision 173, threat 258), and follows no redirect: for
// a small copy never more than 61,469 bytes, the largest one stored. Only
// a whole file of at most those bytes is taken: anything larger changed after
// its count, and is let go before a byte of its body is read. A raw request
// and not supabase-js's `download()`, which cannot send a range. It sends no
// `If-None-Match`, because the route answers a revalidation from storage's
// own record before it asks storage anything, and no `If-Match`, because a
// stale copy on a CDN in front of storage would then fail every read.
//
// Nothing is logged here, and nothing from storage's answer is passed on but
// a checked ETag, the length and the body: an error can name a path. No error
// made here carries a header or the key.

const BUCKET = "items";
/** Storage's answer to the request must start within this. The body then runs within the route's own time. */
export const READ_TIMEOUT_MS = 5000;
/** The most one read asks for: the bucket's largest file, 10 MiB. */
export const MAX_READ_BYTES = 10 * 1024 * 1024;

// A single strong or weak entity tag, as storage writes them. Anything else
// is not passed on.
const ETAG = /^(?:W\/)?"[^"\r\n]{1,200}"$/;

/** An ETag in the one shape this module passes on, or null. */
export function checkedEtag(value: string | null | undefined): string | null {
  return typeof value === "string" && ETAG.test(value) ? value : null;
}

export type OwnImage =
  /**
   * The whole file. `length` is its size, at most the bytes asked for, which
   * a caller must not let the body pass. `rangeIgnored`: storage sent the
   * whole file (200), not the range asked for (206).
   */
  | { etag: string | null; length: number; body: ReadableStream<Uint8Array>; rangeIgnored: boolean }
  /** Storage has no such file. */
  | "missing"
  /** The path is not one this module reads. Storage was not asked. */
  | "refused"
  /** Storage holds a larger file than the bytes asked for: it changed after its count. None of its body was read. */
  | "changed"
  /** The service key is not set, `bytes` is not a size this module reads for the path, or storage did not answer in time, or answered with something unusable. */
  | "failed";

export type ReadOwnImageInput = {
  /** The deployment's Supabase address (NEXT_PUBLIC_SUPABASE_URL). */
  storageUrl: string;
  /** The signed-in caller, after the route has read the item with their session. */
  userId: string;
  path: string;
  /** The bytes the route counted for this file (`take_image_file` or `take_small_image_file`): the most this read asks for and takes, 1 to 10 MiB, or for a small copy at most 61,469. */
  bytes: number;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  /** Where the service key is read from. The process's own settings unless a test gives others. */
  env?: Record<string, string | undefined>;
};

/** Read one of the signed-in caller's own pictures, with the service key. Never throws. */
export async function readOwnImage(input: ReadOwnImageInput): Promise<OwnImage> {
  const small = isOwnSmallImagePath(input.userId, input.path);
  if (!small && !isOwnImagePath(input.userId, input.path)) return "refused";
  const { bytes } = input;
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > (small ? SMALL_IMAGE_STORED_MAX_BYTES : MAX_READ_BYTES)) return "failed";
  let base: URL;
  try {
    base = new URL(input.storageUrl);
  } catch {
    return "failed";
  }
  if (base.protocol !== "https:" && base.protocol !== "http:") return "failed";
  // Every segment encoded on its own: the checks above leave none that needs
  // it, and this keeps it so if they change.
  const address = new URL(`/storage/v1/object/authenticated/${BUCKET}/${input.path.split("/").map(encodeURIComponent).join("/")}`, base.origin);

  // Read only once the path and the size have passed: a refused path never reaches the key.
  let headers: Record<string, string>;
  try {
    headers = { ...serviceStorageHeaders(input.env), range: `bytes=0-${bytes - 1}` };
  } catch {
    return "failed";
  }

  // Bounds the wait for storage's answer, not the body: a large picture to a
  // slow phone is still read within the route's own maxDuration.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? READ_TIMEOUT_MS);
  let response: Response;
  try {
    response = await (input.fetcher ?? fetch)(address, { method: "GET", headers, redirect: "error", cache: "no-store", signal: controller.signal });
  } catch {
    clearTimeout(timer);
    return "failed";
  }
  clearTimeout(timer);

  const answer = await fileOf(response, bytes);
  // Storage's body is let go on every answer that does not carry it on.
  if (typeof answer === "string") await response.body?.cancel().catch(() => {});
  return answer;
}

// A satisfied range from the first byte, as RFC 9110 writes it: `bytes 0-<last>/<size>`.
const CONTENT_RANGE = /^bytes 0-(\d{1,10})\/(\d{1,10})$/;

/** Storage's Content-Length: null when it sent none, NaN when it is not a whole number. */
function declaredLength(response: Response): number | null {
  const declared = response.headers.get("content-length");
  if (declared === null) return null;
  return /^\d{1,10}$/.test(declared.trim()) ? Number(declared.trim()) : Number.NaN;
}

/** What storage's answer to a read of at most `bytes` holds. Reads no byte of a file's body. */
async function fileOf(response: Response, bytes: number): Promise<OwnImage> {
  const etag = checkedEtag(response.headers.get("etag"));
  const length = declaredLength(response);
  if (response.status === 206) {
    const range = CONTENT_RANGE.exec(response.headers.get("content-range")?.trim() ?? "");
    if (!range || !response.body) return "failed";
    const last = Number(range[1]);
    const size = Number(range[2]);
    // The whole file, no larger than counted.
    if (last + 1 === size && size <= bytes && (length === null || length === size)) return { etag, length: size, body: response.body, rangeIgnored: false };
    // The first `bytes` of a larger file: it grew after its count.
    if (last + 1 === bytes && size > bytes) return "changed";
    return "failed";
  }
  if (response.status === 200) {
    if (!response.body || length === null || Number.isNaN(length)) return "failed";
    if (length > bytes) return "changed";
    return { etag, length, body: response.body, rangeIgnored: true };
  }
  // Nothing at all from the first byte: the file is now empty.
  if (response.status === 416) return "changed";
  // Storage says "not found" as a 400 whose body names 404 (v1.48), or as a 404.
  const missing = response.status === 404 || (response.status === 400 && (await notFoundBody(response)));
  return missing ? "missing" : "failed";
}

/** The most of an error body that is read: storage's own are under 100 bytes. */
const ERROR_BODY_BYTES = 1024;

/** Whether an error body is storage's "not found". Reads at most ERROR_BODY_BYTES of it. */
async function notFoundBody(response: Response): Promise<boolean> {
  if (!response.body) return false;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > ERROR_BODY_BYTES) return false;
      chunks.push(value);
    }
    const body = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))) as { statusCode?: unknown; error?: unknown } | null;
    return body?.statusCode === "404" || body?.statusCode === 404 || body?.error === "not_found";
  } catch {
    return false;
  } finally {
    await reader.cancel().catch(() => {});
  }
}
