import { isSameOrigin } from "@/lib/auth/origin";
import { accountChanged } from "@/lib/auth/page-account";
import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { signedOutIfEnded } from "@/lib/auth/session-ended";
import { AccountKeyError, ContentKeyError } from "@/lib/crypto";
import { sniffImage } from "@/lib/images/sniff";
import { nextUtcMidnight, secondsUntil } from "@/lib/limits/limits";
import { slowDownResponse } from "@/lib/limits/requests";
import { WRITE_PACE_WAIT_SECONDS } from "@/lib/limits/write-pace";

import { captureItem, storeUpload } from "./capture";
import { CaptureRefused, type CaptureContext, type LimitReached } from "./context";
import { isImportRequest } from "./import-request";
import type { CaptureLogger } from "./log";
import { MAX_FILE_BYTES, parseCapture, parseUploadTarget, VALIDATION_MESSAGES, type CaptureInput, type Parsed } from "./schema";

/**
 * The largest valid request, written the longest way JSON allows, with room
 * to spare. JSON may write any character as a `\uXXXX` escape of six bytes,
 * and a character outside the basic plane as two of them:
 *
 *   note:         10,000 characters x 12 bytes = 120,000
 *   link:          2,048 characters x  6 bytes =  12,288
 *   shared title:  1,000 characters x  6 bytes =   6,000 (USE-209; UTF-16
 *                  units, so a pair is two of them)
 *   id, kind, skipAi, field names, punctuation: under 250
 *
 * That is about 138,500 bytes for a shared link saved with a note and a
 * title. 150,000 is the next round figure and leaves about 8% of headroom.
 * Sent as plain UTF-8 the same request is about 45,000 bytes.
 */
export const MAX_BODY_BYTES = 150_000;

export type CaptureDeps = {
  /** Who is asking, or null. This is the only gate: the proxy lets every request to these endpoints through. */
  authenticate(request: Request): Promise<CaptureContext | null>;
  log: CaptureLogger;
  now(): number;
  /**
   * Whether the request's session cookie belongs to an ended session, asked
   * only before a server error is sent to a request that was signed in with
   * one: it is then answered as signed out (src/lib/auth/session-ended.ts).
   * Never asked for a token's request.
   */
  sessionEnded?(): Promise<boolean>;
};

const HTTP_MESSAGES = {
  // The same body the proxy sends, so a signed-out caller sees one reply
  // whichever of the two turned it away.
  unauthorized: UNAUTHORIZED_BODY.message,
  forbidden_origin: "This request did not come from the app.",
  unsupported_media_type: "Send the request as application/json.",
  body_too_large: "The request is too large.",
  id_conflict: "This id cannot be used. Send the request again with a new id.",
  upload_missing: "No uploaded file was found for this id. Upload the image first.",
  upload_invalid: "The uploaded file is not the image that was announced. Start again with a new id.",
  upload_exists: "A file is already uploaded for this id. Save it, or start again with a new id.",
  // The same id keeps its old file until the sweep removes it (USE-28), so a
  // new id is what works at once. The app's own pages show their own words.
  upload_expired: "This upload is too old to save. Start again with a new id.",
  // Not "tomorrow": east of UTC the day can start again later today.
  over_limit: "This account has reached today's limit for saving with a token. Try again after the time in resetsAt.",
  import_full: "This import already holds 1,000 images. Start a new import for the rest.",
  // USE-102. The app's own pages show their own words, with the numbers from
  // the reply's `limit` and `resetsAt` (docs/DESIGN.md, "Limits").
  daily_limit: "This account has reached its daily limit of new items. Try again after the time in resetsAt.",
  item_limit: "This account has reached its limit of items. Delete items in Tuckaway to save more.",
  // USE-189. Only an import's save gets it; the import page shows its own words.
  import_cap: "This import has reached the part of today's new items that imports can use. The rest of the day is kept for other saves. Try again after the time in resetsAt.",
  // USE-101. The app's own pages show their own words, with the space from `limitBytes`.
  storage_full: "There isn't enough space left in this account for this image. Delete images in Tuckaway to make room. Links and notes can still be saved.",
  server_error: "The item could not be saved. Try again.",
} as const;

type ErrorCode = keyof typeof HTTP_MESSAGES | keyof typeof VALIDATION_MESSAGES;

const NO_STORE = { "cache-control": "no-store" };

function reply(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status, headers: NO_STORE });
}

// Every refusal has a fixed code and a fixed message. Nothing from the
// request, the database or storage is ever put into a reply.
function refuse(status: number, code: ErrorCode): Response {
  const message = code in HTTP_MESSAGES ? HTTP_MESSAGES[code as keyof typeof HTTP_MESSAGES] : VALIDATION_MESSAGES[code as keyof typeof VALIDATION_MESSAGES];
  return reply(status, { error: code, message });
}

/**
 * A save refused by one of the account's limits (USE-102): 429, with the
 * number that was passed when it is known. Today's limit also says when
 * saving opens again, the next UTC midnight, as `resetsAt` and as
 * `Retry-After`, and so does the part of the day imports may use (USE-189).
 * The item limit has no time: only deleting makes room. A client never
 * retries any of them by itself. A token's own daily ceiling (`over_limit`,
 * lower than the account's limit) is answered as today's limit is, with the
 * ceiling as `limit`.
 */
function limitReached(result: LimitReached | { outcome: "over_limit"; limit: number | null }, now: number): Response {
  const body: Record<string, unknown> = { error: result.outcome, message: HTTP_MESSAGES[result.outcome] };
  if (result.limit !== null) body.limit = result.limit;
  if (result.outcome === "item_limit") return reply(429, body);
  const resets = nextUtcMidnight(now);
  body.resetsAt = resets.toISOString();
  return Response.json(body, { status: 429, headers: { ...NO_STORE, "retry-after": String(secondsUntil(resets, now)) } });
}

function isJson(request: Request): boolean {
  const type = request.headers.get("content-type") ?? "";
  return type.split(";")[0].trim().toLowerCase() === "application/json";
}

type Body = { ok: true; value: unknown } | { ok: false; code: "body_too_large" | "invalid_json" | "empty_request" };

/**
 * Read at most MAX_BODY_BYTES. The size is counted while reading, because the
 * Content-Length header is the sender's claim and may be missing or wrong.
 */
async function readJsonBody(request: Request): Promise<Body> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return { ok: false, code: "body_too_large" };
  if (!request.body) return { ok: false, code: "empty_request" };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return { ok: false, code: "body_too_large" };
    }
    chunks.push(value);
  }
  if (size === 0) return { ok: false, code: "empty_request" };

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    return { ok: false, code: "invalid_json" };
  }
  if (text.trim() === "") return { ok: false, code: "empty_request" };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, code: "invalid_json" };
  }
}

type Checked<T> = { ok: true; ctx: CaptureContext; input: T } | { ok: false; response: Response; outcome: string; auth?: string };

/**
 * The checks both endpoints start with, in order: who, from where, for which
 * account, and how many (USE-116). Over the account's capture limits, nothing
 * is read, stored or saved. A session's request marked as the import's is
 * counted against the import's part of the minute (USE-194). Its refusal is
 * logged as `import_slow_down`, whatever turned it away: the import's part,
 * the whole minute or the day.
 */
async function checkCaller(request: Request, deps: CaptureDeps): Promise<Checked<null>> {
  const ctx = await deps.authenticate(request);
  if (!ctx) return { ok: false, response: refuse(401, "unauthorized"), outcome: "unauthorized" };
  const auth = ctx.auth;

  // A cookie is attached by the browser to requests from any site, so a
  // session request must prove it came from the app's own pages. A token is
  // sent on purpose by its holder and needs no such proof.
  if (auth === "session" && !isSameOrigin(request)) {
    return { ok: false, response: refuse(403, "forbidden_origin"), outcome: "forbidden_origin", auth };
  }
  // A page of the app says which account it was drawn for. If the session is
  // now another account's, nothing is read or written (see page-account.ts).
  // Session requests only: a token names its own account.
  const changed = auth === "session" ? accountChanged(request, ctx.userId) : null;
  if (changed) return { ok: false, response: changed, outcome: "account_changed", auth };
  // Read with the other checks that need no database. A token's request was
  // counted at its lookup with the whole minute, whatever it carries.
  const forImport = auth === "session" && isImportRequest(request);
  const verdict = await ctx.takeRequest(forImport ? "import" : undefined);
  if (verdict.outcome === "slow_down") return { ok: false, response: slowDownResponse(verdict.retryAfter), outcome: forImport ? "import_slow_down" : "slow_down", auth };
  // The database refused the session before counting: it has ended.
  if (verdict.outcome === "signed_out") return { ok: false, response: refuse(401, "unauthorized"), outcome: "unauthorized", auth };
  return { ok: true, ctx, input: null };
}

/**
 * The capture's checks, in order: who, from where, what format, what
 * content. What content is allowed depends on who: only a session may send a
 * link's shared title (USE-209).
 */
async function check<T>(request: Request, deps: CaptureDeps, parse: (body: unknown, auth: CaptureContext["auth"]) => Parsed<T>): Promise<Checked<T>> {
  const caller = await checkCaller(request, deps);
  if (!caller.ok) return caller;
  const { ctx } = caller;
  const auth = ctx.auth;
  // JSON only: a plain HTML form cannot send this content type, which is the
  // second half of the cross-site defence.
  if (!isJson(request)) {
    return { ok: false, response: refuse(415, "unsupported_media_type"), outcome: "unsupported_media_type", auth };
  }

  const body = await readJsonBody(request);
  if (!body.ok) {
    return { ok: false, response: refuse(body.code === "body_too_large" ? 413 : 400, body.code), outcome: body.code, auth };
  }
  const parsed = parse(body.value, auth);
  if (!parsed.ok) return { ok: false, response: refuse(400, parsed.code), outcome: parsed.code, auth };

  return { ok: true, ctx, input: parsed.value };
}

/**
 * The reply to a save. A session is told whether the item was stored as
 * "don't analyze", so the page draws it as it is. A token's reply never says:
 * it would tell the holder the owner's setting (threat 101).
 *
 * A session that saved an image to be read, while its image allowance is
 * reached, is also told when it will be read (`imageWaitsUntil`, USE-166),
 * for the share page's line. Not for an imported image: its import says so,
 * and hundreds of confirms would read it hundreds of times. A token's reply
 * never says, and a token's request never reads the allowance: that would
 * be a new use of the service key (CLAUDE.md rule 2).
 */
async function savedBody(ctx: CaptureContext, input: CaptureInput, result: { id: string; skipAi: boolean | null }): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = { id: result.id, status: "saved" };
  if (ctx.auth !== "session") return body;
  if (result.skipAi !== null) body.skipAi = result.skipAi;
  if (input.kind === "image" && input.importId === undefined && result.skipAi === false && ctx.dataBudget) {
    const allowance = await ctx.dataBudget();
    if (allowance?.reached) body.imageWaitsUntil = allowance.resetsAt;
  }
  return body;
}

/**
 * The reply to a capture, and whether it saved a new item that should be
 * picked up at once. An imported image does not: its import's own check
 * starts runs (USE-24, threat 104), so hundreds of confirms do not start
 * hundreds of runs. The route reads this instead of parsing the body again.
 */
export type CaptureReply = { response: Response; startsRun: boolean };

/**
 * The server error, or the signed-out reply when the request came with a
 * session that has since ended. A token's request is never asked about.
 */
function failed(auth: CaptureContext["auth"] | undefined, deps: CaptureDeps): Promise<Response> {
  return signedOutIfEnded(refuse(500, "server_error"), auth === "session" ? deps.sessionEnded : undefined);
}

/**
 * The log's outcome for a save that failed (USE-134): the main key cannot be
 * used (`content_key`; its own fixed line names the fault once), or the
 * account's stored key does not open (`account_key`). The reply is the same
 * server error either way.
 */
function failureOutcome(error: unknown): "content_key" | "account_key" | "server_error" {
  if (error instanceof ContentKeyError) return "content_key";
  if (error instanceof AccountKeyError) return "account_key";
  return "server_error";
}

/** `POST /api/capture`: save a link or a note, or confirm an uploaded image. */
export async function handleCapture(request: Request, deps: CaptureDeps): Promise<Response> {
  return (await handleCaptureRequest(request, deps)).response;
}

/** `handleCapture`, also telling the route whether to start a worker run. */
export async function handleCaptureRequest(request: Request, deps: CaptureDeps): Promise<CaptureReply> {
  const answer = (response: Response, startsRun = false): CaptureReply => ({ response, startsRun });
  const started = deps.now();
  const ms = () => Math.max(0, deps.now() - started);
  let auth: CaptureContext["auth"] | undefined;
  try {
    const checked = await check(request, deps, parseCapture);
    if (!checked.ok) {
      deps.log({ event: "capture", auth: checked.auth, outcome: checked.outcome, ms: ms() });
      return answer(checked.response);
    }
    const { ctx, input } = checked;
    auth = ctx.auth;
    const imported = input.kind === "image" && input.importId !== undefined;
    // An import belongs to a session. A token can add items and nothing else,
    // so it cannot name one (threat 107). Refused before the database is asked.
    if (imported && ctx.auth === "token") {
      deps.log({ event: "capture", kind: input.kind, auth: ctx.auth, outcome: "invalid_import", ms: ms() });
      return answer(refuse(400, "invalid_import"));
    }
    // Before anything is stored: the first save makes the account's key, and
    // with a wrong main key nothing is made or saved (USE-134).
    const key = await ctx.accountKey();
    const result = await captureItem(ctx, key, input);
    const itemId = "id" in result ? result.id : undefined;
    deps.log({ event: "capture", itemId, kind: input.kind, auth: ctx.auth, outcome: result.outcome, ms: ms() });

    switch (result.outcome) {
      case "created":
        return answer(reply(201, await savedBody(ctx, input, result)), !imported);
      case "duplicate":
        // A repeat of a request that was already saved. The first one stands.
        return answer(reply(200, await savedBody(ctx, input, result)));
      case "conflict":
        return answer(refuse(409, "id_conflict"));
      case "unknown_import":
        return answer(refuse(400, "invalid_import"));
      case "import_full":
        return answer(refuse(400, "import_full"));
      case "upload_expired":
        // A 409, which the app's pages treat as "try again": after the sweep
        // has removed the old file, the same id uploads and saves.
        return answer(refuse(409, "upload_expired"));
      case "daily_limit":
      case "item_limit":
      case "import_cap":
        return answer(limitReached(result, deps.now()));
      case "slow_down":
        return answer(slowDownResponse(WRITE_PACE_WAIT_SECONDS));
      default:
        return answer(refuse(400, result.outcome));
    }
  } catch (error) {
    if (error instanceof CaptureRefused) {
      deps.log({ event: "capture", auth, outcome: error.reason, ms: ms() });
      // A token revoked while its request was on the way gets the reply every
      // other refused token gets.
      // The token's own daily ceiling says when it opens again, as the account's daily limit does.
      return answer(error.reason === "over_limit" ? limitReached({ outcome: "over_limit", limit: error.limit }, deps.now()) : refuse(401, "unauthorized"));
    }
    // The error is not logged: a database error can quote the row it refused.
    deps.log({ event: "capture", outcome: failureOutcome(error), ms: ms() });
    return answer(await failed(auth, deps));
  }
}

type ImageBody = { ok: true; bytes: Uint8Array } | { ok: false; code: "file_too_large" | "empty_request" | "incomplete_body" };

/**
 * Read an image's bytes, at most MAX_FILE_BYTES, counted while reading: the
 * Content-Length header is the sender's claim. With the proxy in front, a
 * body over the proxy's own buffer (10 MB) reaches the route cut short
 * rather than refused, so a body whose length differs from what the header
 * declared is refused as incomplete.
 */
async function readImageBody(request: Request): Promise<ImageBody> {
  const header = request.headers.get("content-length");
  const declared = header === null ? null : Number(header);
  if (declared !== null && Number.isFinite(declared) && declared > MAX_FILE_BYTES) return { ok: false, code: "file_too_large" };
  if (!request.body) return { ok: false, code: "empty_request" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_FILE_BYTES) {
      await reader.cancel().catch(() => {});
      return { ok: false, code: "file_too_large" };
    }
    chunks.push(value);
  }
  if (size === 0) return { ok: false, code: "empty_request" };
  if (declared !== null && declared !== size) return { ok: false, code: "incomplete_body" };
  return { ok: true, bytes: new Uint8Array(Buffer.concat(chunks)) };
}

/**
 * `POST /api/capture/upload?id=<uuid>`: store one image, sent as the body
 * with its own type as `Content-Type`, at the path its id gives (USE-101).
 * Saves no item: `POST /api/capture` confirms it. The app signs no upload
 * links: every image's bytes come here, in one request.
 */
export async function handleUpload(request: Request, deps: CaptureDeps): Promise<Response> {
  const started = deps.now();
  const ms = () => Math.max(0, deps.now() - started);
  const log = (fields: Omit<Parameters<CaptureLogger>[0], "event" | "ms">) => deps.log({ event: "upload_store", ...fields, ms: ms() });
  let auth: CaptureContext["auth"] | undefined;
  try {
    const caller = await checkCaller(request, deps);
    if (!caller.ok) {
      log({ auth: caller.auth, outcome: caller.outcome });
      return caller.response;
    }
    const { ctx } = caller;
    auth = ctx.auth;
    // The type and the id before the body: a refusal reads nothing more.
    const target = parseUploadTarget(new URL(request.url), request.headers.get("content-type"));
    if (!target.ok) {
      log({ auth, outcome: target.code });
      return refuse(target.code === "unsupported_file_type" ? 415 : 400, target.code);
    }
    const body = await readImageBody(request);
    if (!body.ok) {
      log({ auth, outcome: body.code });
      return refuse(body.code === "file_too_large" ? 413 : 400, body.code);
    }
    // The image itself must be the type it was sent as (USE-131's second
    // point, USE-140): once sealed, storage can't tell, and its label is
    // fixed. Before the key is read, so a refused upload makes no key.
    if (sniffImage(body.bytes).type !== target.value.contentType) {
      log({ auth, outcome: "unsupported_file_type" });
      return refuse(415, "unsupported_file_type");
    }
    // Before the file is stored, as for a save (USE-134): the image is
    // sealed with it.
    const key = await ctx.accountKey();
    const result = await storeUpload(ctx, key, { ...target.value, bytes: body.bytes });
    if (result.outcome === "upload_exists") {
      log({ kind: "image", auth, outcome: result.outcome });
      return refuse(409, "upload_exists");
    }
    if (result.outcome === "conflict") {
      // The same reply as the save gives for this id, so it says nothing new.
      log({ kind: "image", auth, outcome: result.outcome });
      return refuse(409, "id_conflict");
    }
    if (result.outcome === "storage_full") {
      // 429 with the account's own space, so a page can name it (USE-101).
      // No Retry-After: only deleting makes room, and no client retries it.
      log({ kind: "image", auth, outcome: result.outcome });
      return reply(429, { error: "storage_full", message: HTTP_MESSAGES.storage_full, limitBytes: result.limitBytes });
    }
    if (result.outcome === "slow_down") {
      log({ kind: "image", auth, outcome: result.outcome });
      return slowDownResponse(WRITE_PACE_WAIT_SECONDS);
    }
    log({ itemId: result.id, kind: "image", auth, outcome: result.outcome });
    return reply(201, { id: result.id, status: "uploaded" });
  } catch (error) {
    // A token revoked while its request was on the way, found when its key
    // was asked for: the reply every other refused token gets.
    if (error instanceof CaptureRefused && error.reason === "unauthorized") {
      log({ auth, outcome: error.reason });
      return refuse(401, "unauthorized");
    }
    log({ outcome: failureOutcome(error) });
    return failed(auth, deps);
  }
}
