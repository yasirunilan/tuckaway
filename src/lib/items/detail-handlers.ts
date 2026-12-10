import { isSameOrigin } from "@/lib/auth/origin";
import { accountChanged } from "@/lib/auth/page-account";
import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { signedOutIfEnded } from "@/lib/auth/session-ended";
import { refusedRequest } from "@/lib/limits/requests";
import { isInOwnFolder } from "@/lib/storage-path";

import { IMAGE_LINK_SECONDS, loadItem, readTextOf, signImage, signImageLink, toItemDetail, type StoredItem } from "./detail";
import type { ItemsDeps } from "./handlers";
import { itemLogLine, type ItemLogFields } from "./log";

// The three endpoints behind the item page. Each reads with the caller's own
// session, so row-level security decides whether the item exists for them.
// None takes a parameter that names a user, a path or a size.

export type ItemDetailDeps = Omit<ItemsDeps, "budget"> & { now(): number };

/**
 * What the item's edits and actions run with: retry, analyze, correct and
 * delete. They are not counted as the item page's data (USE-116); each has
 * its own limits, or is the person's own change.
 */
export type ItemEditDeps = Omit<ItemDetailDeps, "takeRequest">;

/** `{}` is two bytes. Anything much longer is not the request this endpoint takes. */
export const MAX_BODY_BYTES = 64;

export const NO_STORE = { "cache-control": "private, no-store" };

export const MESSAGES = {
  forbidden_origin: "This request did not come from the app.",
  unknown_parameter: "The request has a parameter that is not accepted.",
  unsupported_media_type: "Send the request as application/json.",
  body_too_large: "The request is too large.",
  invalid_json: "The request body is not valid JSON.",
  unknown_field: "The request has a field that is not accepted.",
  // The words of the not-found page. One reply for an id that is not well
  // formed, one that never existed, a deleted item and another account's.
  not_found: "There is nothing at this address.",
  server_error: "The item could not be loaded. Try again.",
} as const;

type Code = keyof typeof MESSAGES;
/** `outcome` is what the log says when it should say more than the reply does. */
type Refused ={ status: number; code: Code; outcome?: string };

function refuse(status: number, code: Code): Response {
  return Response.json({ error: code, message: MESSAGES[code] }, { status, headers: NO_STORE });
}

export type Who = NonNullable<Awaited<ReturnType<ItemsDeps["authenticate"]>>>;

function isJson(request: Request): boolean {
  const type = request.headers.get("content-type") ?? "";
  return type.split(";")[0].trim().toLowerCase() === "application/json";
}

/**
 * The largest body a correction may have (USE-50). The largest valid one, a
 * 200-character title and 20 added and 40 removed tags of 40 characters with
 * every character written as a JSON escape, is about 17,100 bytes.
 */
export const MAX_CORRECTION_BYTES = 20_480;

/** The body as a JSON object of at most `max` bytes. The size is counted while reading: Content-Length is only the sender's claim. */
async function readJsonObject(request: Request, max: number): Promise<{ object: Record<string, unknown> } | Code> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return "body_too_large";
  if (!request.body) return "invalid_json";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return "body_too_large";
    }
    chunks.push(value);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    return "invalid_json";
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return "invalid_json";
  return { object: parsed as Record<string, unknown> };
}

/** The body must be an empty JSON object. */
async function checkEmptyBody(request: Request): Promise<Code | null> {
  const read = await readJsonObject(request, MAX_BODY_BYTES);
  if (typeof read === "string") return read;
  return Object.keys(read.object).length === 0 ? null : "unknown_field";
}

/**
 * The checks every item endpoint makes before it reads anything, in order:
 * who is asking, where the request came from, whether the page that sent it
 * was drawn for this account, and that it carries nothing it should not.
 */
export async function check(
  request: Request,
  deps: ItemEditDeps,
  method: "GET" | "POST" | "DELETE" | "PATCH",
): Promise<{ who: Who; body?: Record<string, unknown> } | Refused | { response: Response; outcome: string }> {
  const who = await deps.authenticate();
  // The same body the proxy sends, so a signed-out caller sees one reply
  // whichever of the two turned it away.
  if (!who) return { response: Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE }), outcome: "unauthorized" };

  if (method === "GET") {
    // Another site cannot read this reply, but it has no reason to ask either.
    const site = request.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin") return { status: 403, code: "forbidden_origin" };
  } else if (!isSameOrigin(request)) {
    // A POST, a PATCH or a DELETE with the session cookie must prove it came from the app's own pages.
    return { status: 403, code: "forbidden_origin" };
  }

  // The page says which account it was drawn for. If the session is now
  // another account's, nothing is read (see page-account.ts).
  const changed = accountChanged(request, who.userId);
  if (changed) return { response: changed, outcome: "account_changed" };

  // No parameter is accepted, so none can come to name a user, a path or a size.
  if (new URL(request.url).search !== "") return { status: 400, code: "unknown_parameter" };

  if (method === "PATCH") {
    // A JSON object; which fields it may hold is the handler's to check.
    if (!isJson(request)) return { status: 415, code: "unsupported_media_type" };
    const read = await readJsonObject(request, MAX_CORRECTION_BYTES);
    if (typeof read === "string") return { status: read === "body_too_large" ? 413 : 400, code: read };
    return { who, body: read.object };
  }
  if (method !== "GET") {
    if (!isJson(request)) return { status: 415, code: "unsupported_media_type" };
    const problem = await checkEmptyBody(request);
    if (problem) return { status: problem === "body_too_large" ? 413 : 400, code: problem };
  }
  return { who };
}

type Found = { who: Who; item: StoredItem };
type Answer = { body: Record<string, unknown> } | Refused;

/** The shared shape of the three handlers: check, count, read the one item, answer, and write one log line. */
async function handle(
  request: Request,
  id: unknown,
  deps: ItemDetailDeps,
  method: "GET" | "POST",
  event: ItemLogFields["event"],
  answer: (found: Found) => Promise<Answer> | Answer,
): Promise<Response> {
  return signedOutIfEnded(await handleOnce(request, id, deps, method, event, answer), deps.sessionEnded);
}

async function handleOnce(
  request: Request,
  id: unknown,
  deps: ItemDetailDeps,
  method: "GET" | "POST",
  event: ItemLogFields["event"],
  answer: (found: Found) => Promise<Answer> | Answer,
): Promise<Response> {
  const started = deps.now();
  const log = (fields: Omit<ItemLogFields, "event" | "ms">) => deps.log(itemLogLine({ event, ...fields, ms: Math.max(0, deps.now() - started) }));
  try {
    const checked = await check(request, deps, method);
    if ("response" in checked) {
      log({ outcome: checked.outcome });
      return checked.response;
    }
    if ("code" in checked) {
      log({ outcome: checked.code });
      return refuse(checked.status, checked.code);
    }
    // The first database call: over the account's limits, the item is not
    // read and no link is signed (USE-116).
    const verdict = await deps.takeRequest(checked.who.supabase, "item");
    const turnedAway = refusedRequest(verdict);
    if (turnedAway) {
      log({ outcome: verdict.outcome });
      return turnedAway;
    }
    const item = await loadItem(checked.who.supabase, checked.who.userId, id);
    if (!item) {
      // Nothing from the request is logged: the id is the caller's own text.
      log({ outcome: "not_found" });
      return refuse(404, "not_found");
    }
    const result = await answer({ who: checked.who, item });
    if ("code" in result) {
      log({ itemId: item.id, kind: item.kind, outcome: result.outcome ?? result.code });
      return refuse(result.status, result.code);
    }
    log({ itemId: item.id, kind: item.kind, outcome: "ok" });
    // `owner` lets the page check, once more, that the reply is for the
    // account it is showing. It is the caller's own id and nothing else.
    return Response.json({ ...result.body, owner: checked.who.userId }, { status: 200, headers: NO_STORE });
  } catch {
    // The error is not logged: a database error can quote a row.
    log({ outcome: "server_error" });
    return refuse(500, "server_error");
  }
}

/** `GET /api/items/[id]`: one item of the signed-in user's, as the item page shows it. */
export function handleItemDetail(request: Request, id: unknown, deps: ItemDetailDeps): Promise<Response> {
  return handle(request, id, deps, "GET", "detail", async ({ who, item }) => {
    // A page without its picture is still a page: a link that could not be
    // made is sent as null, and the page asks again.
    const imageUrl = await signImageLink(who.supabase, who.userId, item, deps.storageBase());
    return { body: { item: toItemDetail(item, imageUrl) } };
  });
}

/** `GET /api/items/[id]/text`: the whole read text of one item, for "Show all". Null when it has none. */
export function handleItemText(request: Request, id: unknown, deps: ItemDetailDeps): Promise<Response> {
  return handle(request, id, deps, "GET", "text", ({ item }) => ({ body: { text: readTextOf(item) } }));
}

/**
 * `POST /api/items/[id]/image-link`, body `{}`: a new short-lived link to the
 * item's own picture. A POST with the origin check, not a GET: it hands out a
 * credential, so only the app's own script may ask and nothing can prefetch
 * it. An item with no picture this route may sign (not an image, or a
 * recorded path outside the caller's folder) is not found here, like any
 * other id with no picture behind it, and storage is not asked. So is an
 * item whose file storage does not have.
 */
export function handleImageLink(request: Request, id: unknown, deps: ItemDetailDeps): Promise<Response> {
  return handle(request, id, deps, "POST", "image_link", async ({ who, item }) => {
    if (item.kind !== "image") return { status: 404, code: "not_found", outcome: "not_an_image" };
    if (!item.file_path || !isInOwnFolder(who.userId, item.file_path)) return { status: 404, code: "not_found", outcome: "path_refused" };
    const signed = await signImage(who.supabase, who.userId, item, deps.storageBase(), IMAGE_LINK_SECONDS);
    if (typeof signed !== "string") return { body: { url: signed.url } };
    // A file that is not in storage stays that way: there is no picture
    // behind this id, which is what 404 says. Only a failure to ask is a 500.
    if (signed === "missing") return { status: 404, code: "not_found", outcome: "file_missing" };
    return { status: 500, code: "server_error", outcome: "sign_failed" };
  });
}
