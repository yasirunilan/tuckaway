import { accountChanged } from "@/lib/auth/page-account";
import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { signedOutIfEnded } from "@/lib/auth/session-ended";
import { openFile, openSmallFile, SealedValueError } from "@/lib/crypto";
import { sniffImage } from "@/lib/images/sniff";
import { refusalResponse, refusedRequest, type TakeImageFile, type TakeImageRequest, type TakeSmallImageFile } from "@/lib/limits/requests";
import { IMAGE_REPLY_HEADERS } from "@/lib/security/headers";
import { isOwnImagePath, smallImageExtensionOf } from "@/lib/storage-path";
import { checkedEtag, type OwnImage } from "@/lib/storage/read-own-image";
import { namesBearerScheme } from "@/lib/tokens/format";

import { loadItemRef } from "./detail";
import type { Who } from "./detail-handlers";
import type { ItemsDeps } from "./handlers";
import { itemLogLine, type ItemLogFields } from "./log";
import type { KeyAnswer } from "./sealed-read";
import { unreadableLine } from "./unreadable";

// `GET /api/items/[id]/image`: one of the signed-in account's own pictures,
// the only way a stored picture reaches a browser (USE-130, decision 118).
// No link to storage is made, so none can be reused (threat 206).
//
// Since USE-133 (decision 144, threat 239) storage sends no session a file,
// so the file is read with the service key, in `read-own-image.ts` alone
// (CLAUDE.md rule 2). The order below is what ties that read to one account,
// and must not change:
//   1. the request is counted with the caller's own client first
//      (`takeImage({ rate: 1, sent: 0 })`), so an account over its limits or
//      at its image allowance reads nothing (USE-116, USE-166); the item is
//      then read with the same client, so row-level security decides whether
//      it exists for them; and only a path that item records, in the
//      caller's own folder, is read;
//   2. the file is counted before storage is asked for it (`takeImageFile`,
//      USE-183, decision 173), from the size and ETag storage itself recorded
//      for the item's file. A revalidation of the stored file is answered
//      304 there, with nothing more counted and storage not asked: it sends
//      no file, so it costs nothing against the allowance (the owner's
//      decision of 17 December 2026, USE-166). Otherwise the rest of the
//      file's rate units and all of its units as sent are counted, and a
//      refusal for the rate or at the allowance reads nothing;
//   3. storage is asked for no more than the bytes counted, and only a whole
//      file of at most that size is taken (threat 258). A read that fails
//      after its count stays counted (threat 259).
//
// Since USE-140 the file is sealed with the account's own key, bound to the
// item (decision 134). It is read whole, opened, and only then looked at: a
// sealed value is checked only at its end, so not one byte is sent before
// the whole file has opened. A file that won't open (another account's or
// item's, changed, or saved before USE-140) is answered 404 `unreadable`,
// and the item page then shows "This item can't be read" (USE-136).
//
// The bytes are served from the app's own origin, so they must never be
// taken for a page or a script there (threat 208): the type is read from the
// opened bytes, anything but a JPEG, PNG or WebP is never sent, and it must
// be the type the path's extension names, which the server chose from the
// image's own bytes at upload. The reply carries nosniff, a sandboxing
// policy and same-origin CORP. An error is JSON, never `text/*`, and never
// cached.
//
// A picture is cached privately by the browser for a day, then revalidated
// with its ETag: a 304 carries no bytes, so a library view does not download
// every thumbnail again, and the database answers it, so storage is not asked.
//
// `?size=small` (USE-115, decisions 165 and 166, threats 250 and 251): the
// item's small copy, the only picture the home list and search ask for. The
// same order, with three differences:
//   * only the one name derived for the item that the item records as its
//     small copy is counted and read (`smallImageExtensionOf`); an item with
//     none answers 404 `not_found`, and nothing more is counted or read.
//     Never the original instead: the list then shows its placeholder;
//   * its count is `takeSmallImageFile` (`take_small_image_file`), from the
//     size and ETag storage recorded for that name: no more rate units, as a
//     small copy is at most 61,469 bytes, one unit, which the first count
//     took, and its stored length, not 256 KiB, in the allowance and the
//     estimate. A revalidation is answered 304 there too;
//   * it is opened for its own field, `storage.items.small`, so an original's
//     sealed bytes, another item's or another account's copy won't open.
// Any other parameter is refused. Next.js tidies the address before this
// sees it, so `?size=small&` and `?size=%73mall` arrive as `?size=small`:
// the same request, for the same session's own copy (QA, PR #161;
// tests/built/small-image.test.ts).

export type ImageDeps = Pick<ItemsDeps, "authenticate" | "log" | "sessionEnded"> & {
  /** Count image units with the caller's own client (`take_image_units`): the request's first count. */
  takeImage: TakeImageRequest;
  /** Count the item's file with the caller's own client, before it is read (`take_image_file`, USE-183). */
  takeImageFile: TakeImageFile;
  /** Count the item's small copy the same way, by its stored length (`take_small_image_file`, USE-115). */
  takeSmallImageFile: TakeSmallImageFile;
  /**
   * Read one of the caller's own files (with the service key in the app), at
   * most `bytes` of it. Called only after `takeImage` has let the request in,
   * the caller's own item, read with their session, has given `path`, which
   * has passed `isOwnImagePath`, or for `?size=small` is the item's own small
   * copy, and `takeImageFile` or `takeSmallImageFile` has counted those
   * `bytes` for it.
   */
  readImage(who: Who, path: string, bytes: number): Promise<OwnImage>;
  /**
   * The caller's own account key, read with their session and never made
   * (`readKeyOnce`), or why there is none. Asked only once a file has come
   * to be opened, never for a 304. Throws when the key could not be read.
   */
  accountKey(who: Who): Promise<KeyAnswer>;
  now(): number;
};

/** The one parameter accepted: the small copy's (USE-115). */
export const SMALL_QUERY = "?size=small";
/** How long the browser keeps a picture before it asks again. A picture's file never changes but for the worker's clean copy, which changes its ETag. */
export const IMAGE_MAX_AGE_SECONDS = 86_400;

/** On a picture and on a 304: kept privately by the browser, and never taken for a page (IMAGE_REPLY_HEADERS). */
export const IMAGE_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": `private, max-age=${IMAGE_MAX_AGE_SECONDS}`,
  ...IMAGE_REPLY_HEADERS,
};

const NO_STORE = { "cache-control": "private, no-store" };

const MESSAGES = {
  forbidden_origin: "This request did not come from the app.",
  unknown_parameter: "The request has a parameter that is not accepted.",
  // The item page's words for "not found": one reply for an id that is not
  // well formed, one that never existed, another account's, a note, a
  // missing file and a file that is not a picture.
  not_found: "There is nothing at this address.",
  // The item is the caller's, and its file won't open (USE-140). Said only
  // after the item was found with the caller's own session, so it tells
  // nothing about anyone else's.
  unreadable: "This image can't be read.",
  server_error: "The image could not be loaded. Try again.",
} as const;

type Code = keyof typeof MESSAGES;

function refuse(status: number, code: Code): Response {
  return Response.json({ error: code, message: MESSAGES[code] }, { status, headers: NO_STORE });
}

// What may ask for a picture: the page's own <img>, or its own fetch (the
// item page asks once after a picture fails, to learn why). Never a
// document, a frame, a script, a style or a worker.
const DESTINATIONS = new Set(["image", "empty"]);

/**
 * The whole of `reader`, which must be exactly `length` bytes: a body that
 * ends short or runs long is an error, so no cut file is ever opened, and
 * never more than `length` bytes are held.
 */
async function readWhole(reader: ReadableStreamDefaultReader<Uint8Array>, length: number): Promise<Buffer> {
  const whole = Buffer.alloc(length);
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > length) throw new Error("image body ran long");
    whole.set(value, size);
    size += value.byteLength;
  }
  if (size !== length) throw new Error("image body ended early");
  return whole;
}

/** `GET /api/items/[id]/image`. `id` is the text from the address, as it came. */
export async function handleItemImage(request: Request, id: unknown, deps: ImageDeps): Promise<Response> {
  return signedOutIfEnded(await serve(request, id, deps), deps.sessionEnded);
}

async function serve(request: Request, id: unknown, deps: ImageDeps): Promise<Response> {
  const started = deps.now();
  // Only what went wrong is logged: a picture shown is not worth a line.
  const log = (fields: Omit<ItemLogFields, "event" | "ms">) => deps.log(itemLogLine({ event: "image", ...fields, ms: Math.max(0, deps.now() - started) }));
  const unauthorized = (outcome: string) => {
    log({ outcome });
    return Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE });
  };
  const refused = (status: number, code: Code, outcome: string = code, item?: { id: string; kind: string }) => {
    log({ ...(item ? { itemId: item.id, kind: item.kind } : {}), outcome });
    return refuse(status, code);
  };
  let body: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    // A capture token never reads a picture, even beside a session cookie.
    if (namesBearerScheme(request.headers.get("authorization"))) return unauthorized("bearer_refused");
    const who = await deps.authenticate();
    if (!who) return unauthorized("unauthorized");

    const site = request.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin") return refused(403, "forbidden_origin");
    const destination = request.headers.get("sec-fetch-dest");
    if (destination !== null && !DESTINATIONS.has(destination)) return refused(403, "forbidden_origin", "forbidden_destination");

    // An <img> names no account; the page's own fetch does, and is refused
    // when the session is now another account's.
    const changed = accountChanged(request, who.userId);
    if (changed) {
      log({ outcome: "account_changed" });
      return changed;
    }
    // Only the small copy's one parameter is accepted (USE-115), so none can
    // come to name a user, a path or another size.
    const query = new URL(request.url).search;
    if (query !== "" && query !== SMALL_QUERY) return refused(400, "unknown_parameter");
    const small = query === SMALL_QUERY;

    // The first database call: over the account's limits or at its image
    // allowance, nothing is read (USE-116, USE-166).
    const verdict = await deps.takeImage(who.supabase, { rate: 1, sent: 0 });
    const turnedAway = refusedRequest(verdict);
    if (turnedAway) {
      log({ outcome: verdict.outcome });
      return turnedAway;
    }

    // Its id, kind and files only: a picture opens no content (USE-136).
    const item = await loadItemRef(who.supabase, who.userId, id);
    if (!item) return refused(404, "not_found");
    const found = { id: item.id, kind: item.kind };
    if (item.kind !== "image") return refused(404, "not_found", "not_an_image_item", found);
    let path: string;
    if (small) {
      // The small copy the item records, under the one name derived for it,
      // or nothing: never the original instead (threat 250).
      const small_file_path = item.small_file_path ?? null;
      if (small_file_path === null || smallImageExtensionOf(who.userId, item.id, small_file_path) === null) return refused(404, "not_found", "no_small_copy", found);
      path = small_file_path;
    } else {
      if (!item.file_path || !isOwnImagePath(who.userId, item.file_path)) return refused(404, "not_found", "path_refused", found);
      path = item.file_path;
    }

    // The file's count, before storage is asked for it (USE-183): a larger
    // file counts one more rate unit for each 256 KiB it has started, so the
    // limit caps bytes as well as requests, and all of its units count
    // against the allowance. A small copy counts its stored length in the
    // allowance and the estimate, and the one rate unit the first count took
    // (decision 166). Only one checked ETag is passed on.
    const copy = checkedEtag(request.headers.get("if-none-match"));
    const file = small ? await deps.takeSmallImageFile(who.supabase, item.id, copy) : await deps.takeImageFile(who.supabase, item.id, copy);
    if (file.outcome === "not_modified") {
      // The tag a 200 carries, the stored file's, not the form the browser
      // sent (RFC 9110, 15.4.5); checked as storage's reply tag is.
      const stored = checkedEtag(file.etag);
      return new Response(null, { status: 304, headers: { ...IMAGE_HEADERS, ...(stored ? { etag: stored } : {}) } });
    }
    if (file.outcome === "missing") return refused(404, "not_found", "file_missing", found);
    if (file.outcome === "unusable") return refused(500, "server_error", "too_large", found);
    if (file.outcome !== "allowed") {
      log({ itemId: item.id, kind: item.kind, outcome: file.outcome });
      return refusalResponse(file);
    }

    const read = await deps.readImage(who, path, file.bytes);
    if (read === "missing" || read === "refused") return refused(404, "not_found", read === "missing" ? "file_missing" : "path_refused", found);
    // Codes only: these say how storage answered, not which picture.
    if (read === "changed") return refused(500, "server_error", "file_changed");
    if (read === "failed") return refused(500, "server_error", "read_failed", found);
    body = read.body.getReader();
    // Never more than was counted (threat 258), whatever the read said.
    if (read.length > file.bytes) return refused(500, "server_error", "file_changed");
    if (read.rangeIgnored) log({ outcome: "range_ignored" });
    const cacheHeaders: Record<string, string> = { ...IMAGE_HEADERS, ...(read.etag ? { etag: read.etag } : {}) };

    // The whole file before anything is sent: it is checked only at its end.
    const sealed = await readWhole(body, read.length);
    body = null;
    const unreadable = (code: Parameters<typeof unreadableLine>[1]) => {
      deps.log(unreadableLine(item.id, code));
      log({ itemId: item.id, kind: item.kind, outcome: "unreadable" });
      return refuse(404, "unreadable");
    };
    const key = await deps.accountKey(who);
    if (typeof key === "string") return unreadable(key);
    let opened: Buffer;
    try {
      opened = small ? openSmallFile(key, item.id, sealed) : openFile(key, item.id, sealed);
    } catch (error) {
      if (error instanceof SealedValueError) return unreadable("unreadable");
      throw error;
    }

    const sniffed = sniffImage(opened);
    // Never sent as anything but what its bytes are, and only when they are
    // what the path's extension says: storage's label is not read. A small
    // copy's name ends in .jpg or .webp, so a PNG is never sent as one.
    if (sniffed.extension === "bin" || !path.endsWith(`.${sniffed.extension}`)) return refused(404, "not_found", "not_an_image", found);

    return new Response(new Uint8Array(opened), {
      status: 200,
      headers: { ...cacheHeaders, "content-type": sniffed.type, "content-length": String(opened.byteLength) },
    });
  } catch {
    // The error is not logged: a database or storage error can name a row or a path.
    return refused(500, "server_error");
  } finally {
    // Storage's body is let go on every reply that does not carry it.
    if (body) await body.cancel().catch(() => {});
  }
}

/** `HEAD`: not served. It would read a file to send none of it. */
export function handleItemImageHead(): Response {
  return new Response(null, { status: 405, headers: { allow: "GET", ...NO_STORE } });
}
