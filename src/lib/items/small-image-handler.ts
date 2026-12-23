import type { SupabaseClient } from "@supabase/supabase-js";

import { isSameOrigin } from "@/lib/auth/origin";
import { accountChanged } from "@/lib/auth/page-account";
import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { signedOutIfEnded } from "@/lib/auth/session-ended";
import { SEALED_FILE_LABEL, sealSmallFile, type SealedSmallFile } from "@/lib/crypto";
import { checkImage, cleanStoredImage } from "@/lib/images/image-bytes";
import { SMALL_IMAGE_MAX_BYTES, SMALL_IMAGE_MAX_SIDE } from "@/lib/images/small-size";
import { sniffImage } from "@/lib/images/sniff";
import { refusedRequest } from "@/lib/limits/requests";
import { smallImagePath, type SmallImageExtension } from "@/lib/storage-path";
import { namesBearerScheme } from "@/lib/tokens/format";

import { loadItemRef } from "./detail";
import type { Who } from "./detail-handlers";
import type { ItemsDeps } from "./handlers";
import { BACKEND_TIMEOUT_MS } from "./list";
import { itemLogLine, type ItemLogFields } from "./log";
import type { KeyAnswer } from "./sealed-read";

// `POST /api/items/[id]/small-image`: store the small copy of one of the
// signed-in account's pictures, for the home list and search (USE-115,
// decisions 164 and 165, threats 250 to 252). The body is the copy itself,
// at most 400 pixels on its longest side and 60 KiB, drawn by the browser
// from the picture it already has: at save time (src/lib/save/client.ts) or
// on the item page. The browser ignores every answer: a row without a small
// copy shows its placeholder.
//
// Session only, and every step with the caller's own session; the service
// key is not used on this path. In this order, which must not change:
//   1. a capture token's Bearer header is refused, even beside a cookie;
//   2. a session;
//   3. the request came from the app's own pages (Sec-Fetch-Site, Origin);
//   4. the page was drawn for this account;
//   5. no parameter;
//   6. the type is exactly image/webp or image/jpeg, the two a canvas writes;
//   7. one `item` request is counted (USE-116), so an account over its
//      limits reads nothing more;
//   8. the item, read with the session: the caller's own image item, with
//      an original and no small copy yet;
//   9. the body, read to its end but never past 61,440 bytes;
//  10. its bytes are the type it was sent as;
//  11. a whole picture, at most 400 pixels on its longest side;
//  12. the clean copy (`cleanStoredImage`): only the parts on the stored
//      copy's list, so no location, time or device is kept (threat 252);
//      that copy is what is stored;
//  13. the account's key, read and never made;
//  14. sealed for its own field, `storage.items.small`, and the item;
//  15. stored at "<user id>/<item id>.small.<jpg|webp>" with `upsert` off.
//      A file already there (an earlier try whose attach was lost) goes on;
//  16. `attach_small_image`, which checks the stored file and records it.
// One log line, with the item's id only once it was read and fixed codes.

export type SmallImageDeps = Pick<ItemsDeps, "authenticate" | "takeRequest" | "log" | "sessionEnded"> & {
  /**
   * The caller's own account key, read with their session and never made
   * (`readKeyOnce`), or why there is none. Throws when it could not be read.
   */
  accountKey(who: Who): Promise<KeyAnswer>;
  /** Store a sealed small copy with the caller's own session, never over a file already there. */
  storeSmall(who: Who, path: string, sealed: SealedSmallFile): Promise<StoreAnswer>;
  /** `attach_small_image` with the caller's own session. */
  attachSmall(who: Who, itemId: string, extension: SmallImageExtension): Promise<AttachAnswer>;
  now(): number;
};

/** `full`: the account's 25 MB of images is reached (USE-101). */
export type StoreAnswer = "stored" | "exists" | "full";

/** What `attach_small_image` answers. */
export const ATTACH_ANSWERS = ["attached", "not_found", "not_image", "exists", "missing", "invalid", "expired"] as const;
export type AttachAnswer = (typeof ATTACH_ANSWERS)[number];

const NO_STORE = { "cache-control": "private, no-store" };

const MESSAGES = {
  forbidden_origin: "This request did not come from the app.",
  unknown_parameter: "The request has a parameter that is not accepted.",
  unsupported_media_type: "Send the small copy as image/webp or image/jpeg.",
  body_too_large: "The small copy is larger than 60 KB.",
  empty_request: "The request has no picture.",
  incomplete_body: "The picture did not arrive whole.",
  // The item page's words for "not found": one reply for an id that is not
  // well formed, one that never existed, another account's and a note.
  not_found: "There is nothing at this address.",
  exists: "This picture has a small copy already.",
  not_a_small_image: "The small copy must be a whole picture of at most 400 pixels on its longest side.",
  expired: "This small copy can't be recorded now.",
  storage_full: "There isn't enough space left in this account for the small copy.",
  server_error: "The small copy could not be stored.",
} as const;

type Code = keyof typeof MESSAGES;

const TYPES = { "image/webp": "webp", "image/jpeg": "jpg" } as const satisfies Record<string, SmallImageExtension>;
type SmallType = keyof typeof TYPES;

function refuse(status: number, code: Code): Response {
  return Response.json({ error: code, message: MESSAGES[code] }, { status, headers: NO_STORE });
}

type Body = { ok: true; bytes: Uint8Array } | { ok: false; code: "body_too_large" | "empty_request" | "incomplete_body" };

/**
 * The body, at most SMALL_IMAGE_MAX_BYTES, counted while reading:
 * Content-Length is only the sender's claim, and a body that differs from
 * what it declared is refused as cut short.
 */
async function readBody(request: Request): Promise<Body> {
  const header = request.headers.get("content-length");
  const declared = header === null ? null : Number(header);
  if (declared !== null && Number.isFinite(declared) && declared > SMALL_IMAGE_MAX_BYTES) return { ok: false, code: "body_too_large" };
  if (!request.body) return { ok: false, code: "empty_request" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > SMALL_IMAGE_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return { ok: false, code: "body_too_large" };
    }
    chunks.push(value);
  }
  if (size === 0) return { ok: false, code: "empty_request" };
  if (declared !== null && declared !== size) return { ok: false, code: "incomplete_body" };
  return { ok: true, bytes: new Uint8Array(Buffer.concat(chunks)) };
}

/** `POST /api/items/[id]/small-image`. `id` is the text from the address, as it came. */
export async function handleSmallImage(request: Request, id: unknown, deps: SmallImageDeps): Promise<Response> {
  return signedOutIfEnded(await storeSmallImage(request, id, deps), deps.sessionEnded);
}

async function storeSmallImage(request: Request, id: unknown, deps: SmallImageDeps): Promise<Response> {
  const started = deps.now();
  const log = (fields: Omit<ItemLogFields, "event" | "ms">) => deps.log(itemLogLine({ event: "small_image", ...fields, ms: Math.max(0, deps.now() - started) }));
  let found: { itemId: string; kind: string } | undefined;
  const refused = (status: number, code: Code, outcome: string = code) => {
    log({ ...found, outcome });
    return refuse(status, code);
  };
  try {
    // 1, 2. A capture token never writes here, even beside a session cookie.
    if (namesBearerScheme(request.headers.get("authorization"))) {
      log({ outcome: "bearer_refused" });
      return Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE });
    }
    const who = await deps.authenticate();
    if (!who) {
      log({ outcome: "unauthorized" });
      return Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE });
    }
    // 3. A POST with the session cookie must prove it came from the app's own pages.
    if (!isSameOrigin(request)) return refused(403, "forbidden_origin");
    // 4.
    const changed = accountChanged(request, who.userId);
    if (changed) {
      log({ outcome: "account_changed" });
      return changed;
    }
    // 5. Nothing can come to name a user, a path or a size.
    if (new URL(request.url).search !== "") return refused(400, "unknown_parameter");
    // 6. Exactly one of the two types, before anything is counted or read.
    const type = request.headers.get("content-type");
    if (type !== "image/webp" && type !== "image/jpeg") return refused(415, "unsupported_media_type");
    const extension = TYPES[type as SmallType];

    // 7. The first database call.
    const verdict = await deps.takeRequest(who.supabase, "item");
    const turnedAway = refusedRequest(verdict);
    if (turnedAway) {
      log({ outcome: verdict.outcome });
      return turnedAway;
    }

    // 8. Its id, kind and files only: a small copy opens no content.
    const item = await loadItemRef(who.supabase, who.userId, id);
    if (!item) return refused(404, "not_found");
    found = { itemId: item.id, kind: item.kind };
    if (item.kind !== "image" || !item.file_path) return refused(404, "not_found", "not_an_image_item");
    if (item.small_file_path) return refused(409, "exists");

    // 9.
    const body = await readBody(request);
    if (!body.ok) return refused(body.code === "body_too_large" ? 413 : 400, body.code);
    // 10. Its bytes are the type it was sent as.
    if (sniffImage(body.bytes).type !== type) return refused(415, "unsupported_media_type", "type_mismatch");
    // 11. A whole picture, of the size a small copy is.
    const checked = checkImage(body.bytes);
    if (checked.status !== "ok" || checked.mediaType !== type) return refused(422, "not_a_small_image", "not_an_image");
    if (Math.max(checked.width, checked.height) > SMALL_IMAGE_MAX_SIDE) return refused(422, "not_a_small_image", "too_many_pixels");
    // 12. The clean copy is what is stored. A WebP's may gain one padding byte.
    const clean = cleanStoredImage(body.bytes);
    if (clean.status !== "ok" || clean.mediaType !== type) return refused(422, "not_a_small_image", clean.status === "unverified" ? "unverified" : "not_an_image");
    if (clean.data.byteLength > SMALL_IMAGE_MAX_BYTES) return refused(413, "body_too_large");

    // 13. Never made here: an account with pictures has its key already.
    const key = await deps.accountKey(who);
    if (typeof key === "string") return refused(500, "server_error", key);
    // 14, 15.
    const stored = await deps.storeSmall(who, smallImagePath(who.userId, item.id, extension), sealSmallFile(key, item.id, clean.data));
    if (stored === "full") {
      log({ ...found, outcome: "storage_full" });
      return Response.json({ error: "storage_full", message: MESSAGES.storage_full }, { status: 429, headers: NO_STORE });
    }

    // 16. The database checks the stored file before it records the name.
    const attached = await deps.attachSmall(who, item.id, extension);
    switch (attached) {
      case "attached":
        log({ ...found, outcome: stored === "exists" ? "attached_existing" : "attached" });
        return Response.json({ result: "attached" }, { status: 201, headers: NO_STORE });
      case "exists":
        return refused(409, "exists");
      case "expired":
        return refused(409, "expired");
      case "invalid":
        return refused(422, "not_a_small_image", "invalid");
      case "not_found":
      case "not_image":
        // Deleted, or never this account's, between the read and now.
        return refused(404, "not_found", attached);
      case "missing":
        return refused(500, "server_error", "missing");
    }
  } catch {
    // The error is not logged: a database or storage error can name a row or a path.
    log({ ...found, outcome: "server_error" });
    return refuse(500, "server_error");
  }
}

// Storage reports its own status as a string inside the error body.
function storageStatus(error: unknown): string {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === "string" || typeof status === "number" ? String(status) : "";
}

/** A promise that settles with null after `ms`: the storage client takes no abort signal. */
async function within<T>(work: PromiseLike<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Store a sealed small copy with the caller's own session, so storage's
 * folder and name rules apply. `upsert` is never set, so nothing is ever
 * written over. Storage refuses a file past the account's 25 MB with an
 * error of its own; `spaceLeft` is then asked whether that was the space.
 * Throws on any other failure.
 */
export async function storeSmallWithSession(
  supabase: SupabaseClient,
  path: string,
  sealed: SealedSmallFile,
  spaceLeft: () => Promise<number | null>,
  timeoutMs: number = BACKEND_TIMEOUT_MS,
): Promise<StoreAnswer> {
  const answer = await within(supabase.storage.from("items").upload(path, sealed, { contentType: SEALED_FILE_LABEL, upsert: false }), timeoutMs);
  if (answer === null) throw new Error("small copy store timed out");
  if (!answer.error) return "stored";
  if (storageStatus(answer.error) === "409") return "exists";
  const left = await spaceLeft();
  if (left !== null && left < sealed.byteLength) return "full";
  throw new Error("small copy store failed");
}

/** `attach_small_image` with the caller's own session. Throws on an answer it does not know. */
export async function attachSmallWithSession(supabase: SupabaseClient, itemId: string, extension: SmallImageExtension, timeoutMs: number = BACKEND_TIMEOUT_MS): Promise<AttachAnswer> {
  const { data, error } = await supabase.rpc("attach_small_image", { p_item_id: itemId, p_extension: extension }).abortSignal(AbortSignal.timeout(timeoutMs));
  // The error is dropped, not passed on: it can quote a row.
  if (error) throw new Error("attach_small_image failed");
  if (typeof data !== "string" || !(ATTACH_ANSWERS as readonly string[]).includes(data)) throw new Error("attach_small_image answered something else");
  return data as AttachAnswer;
}
