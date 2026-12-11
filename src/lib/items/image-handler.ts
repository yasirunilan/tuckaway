import { accountChanged } from "@/lib/auth/page-account";
import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { signedOutIfEnded } from "@/lib/auth/session-ended";
import { sniffImage, SNIFF_BYTES } from "@/lib/images/sniff";
import { imageUnits, refusedRequest, type TakeImageRequest } from "@/lib/limits/requests";
import { IMAGE_REPLY_HEADERS } from "@/lib/security/headers";
import { isOwnImagePath } from "@/lib/storage-path";
import type { OwnImage } from "@/lib/storage/read-own-image";
import { namesBearerScheme } from "@/lib/tokens/format";

import { loadItemRef } from "./detail";
import type { Who } from "./detail-handlers";
import type { ItemsDeps } from "./handlers";
import { itemLogLine, type ItemLogFields } from "./log";

// `GET /api/items/[id]/image`: one of the signed-in account's own pictures,
// the only way a stored picture reaches a browser (USE-130, decision 118).
// The file is read with the caller's own session, so row-level security
// decides whether the item exists for them and storage's folder rule applies
// as well. No link to storage is made, so none can be reused (threat 206).
//
// The bytes are served from the app's own origin, so they must never be
// taken for a page or a script there (threat 208): the type is read from the
// file's first bytes and anything but a JPEG, PNG or WebP is never sent, and
// the reply carries nosniff, a sandboxing policy and same-origin CORP. An
// error is JSON, never `text/*`, and never cached.
//
// A picture is cached privately by the browser for a day, then revalidated
// with its ETag: a 304 carries no bytes, so a library view does not download
// every thumbnail again.

export type ImageDeps = Pick<ItemsDeps, "authenticate" | "log" | "sessionEnded"> & {
  /** Count image units with the caller's own client (`take_image_request`). */
  takeImage: TakeImageRequest;
  /** Read one of the caller's own files with their session. `path` has passed `isOwnImagePath`. */
  readImage(who: Who, path: string, ifNoneMatch: string | null): Promise<OwnImage>;
  now(): number;
};

/** The largest file served: the bucket's own limit, 40 image units. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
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

/** Read from `reader` until at least `need` bytes have come or the body ends. */
async function readHead(reader: ReadableStreamDefaultReader<Uint8Array>, need: number): Promise<{ head: Uint8Array; done: boolean }> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < need) {
    const { done, value } = await reader.read();
    if (done) return { head: Buffer.concat(chunks, size), done: true };
    chunks.push(value);
    size += value.byteLength;
  }
  return { head: chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size), done: false };
}

/**
 * `head` and then the rest of `reader`, never more than `length` bytes in
 * all. A body that ends short is an error, so the browser never keeps a cut
 * picture as whole.
 */
function boundedBody(head: Uint8Array, headDone: boolean, reader: ReadableStreamDefaultReader<Uint8Array>, length: number): ReadableStream<Uint8Array> {
  let sent = 0;
  const finish = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    controller.close();
    void reader.cancel().catch(() => {});
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const first = head.subarray(0, length);
      if (first.byteLength > 0) controller.enqueue(first);
      sent = first.byteLength;
      if (sent >= length) finish(controller);
      else if (headDone) controller.error(new Error("image body ended early"));
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.error(new Error("image body ended early"));
          return;
        }
        const part = value.subarray(0, length - sent);
        sent += part.byteLength;
        controller.enqueue(part);
        if (sent >= length) finish(controller);
      } catch {
        controller.error(new Error("image body failed"));
      }
    },
    cancel() {
      return reader.cancel().catch(() => {});
    },
  });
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
    // No parameter is accepted, so none can come to name a user, a path or a size.
    if (new URL(request.url).search !== "") return refused(400, "unknown_parameter");

    // The first database call: over the account's limits, nothing is read (USE-116).
    const verdict = await deps.takeImage(who.supabase, 1);
    const turnedAway = refusedRequest(verdict);
    if (turnedAway) {
      log({ outcome: verdict.outcome });
      return turnedAway;
    }

    // Its id, kind and file only: a picture opens no content (USE-136).
    const item = await loadItemRef(who.supabase, who.userId, id);
    if (!item) return refused(404, "not_found");
    const found = { id: item.id, kind: item.kind };
    if (item.kind !== "image") return refused(404, "not_found", "not_an_image_item", found);
    if (!item.file_path || !isOwnImagePath(who.userId, item.file_path)) return refused(404, "not_found", "path_refused", found);

    const read = await deps.readImage(who, item.file_path, request.headers.get("if-none-match"));
    if (read === "missing" || read === "refused") return refused(404, "not_found", read === "missing" ? "file_missing" : "path_refused", found);
    if (read === "failed") return refused(500, "server_error", "read_failed", found);

    const cacheHeaders: Record<string, string> = { ...IMAGE_HEADERS, ...(read.etag ? { etag: read.etag } : {}) };
    if (read.status === 304) return new Response(null, { status: 304, headers: cacheHeaders });

    body = read.body.getReader();
    if (read.length > MAX_IMAGE_BYTES) return refused(500, "server_error", "too_large", found);
    // A larger file counts one more unit for each 256 KiB it has started, so
    // the limit caps bytes as well as requests.
    const extra = imageUnits(read.length) - 1;
    if (extra > 0) {
      const more = await deps.takeImage(who.supabase, extra);
      const stopped = refusedRequest(more);
      if (stopped) {
        log({ itemId: item.id, kind: item.kind, outcome: more.outcome });
        return stopped;
      }
    }

    const { head, done } = await readHead(body, Math.min(SNIFF_BYTES, read.length));
    const sniffed = sniffImage(head.subarray(0, Math.min(head.byteLength, read.length)));
    // Never sent as anything but what its bytes are: storage's label and the
    // file's extension are not read.
    if (sniffed.extension === "bin") return refused(404, "not_found", "not_an_image", found);

    const reader = body;
    body = null;
    return new Response(boundedBody(head, done, reader, read.length), {
      status: 200,
      headers: { ...cacheHeaders, "content-type": sniffed.type, "content-length": String(read.length) },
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
