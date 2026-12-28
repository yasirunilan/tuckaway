import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { isSessionRefused } from "@/lib/auth/session-ended";
import { SMALL_IMAGE_STORED_MAX_BYTES, SMALL_IMAGE_STORED_MIN_BYTES } from "@/lib/images/small-size";

import { dataBudgetResponse } from "./data-budget";

// Each account's requests per minute and per UTC day, of six kinds (USE-116,
// USE-130 and USE-336, threats 94 and 207): search, export, the item page's
// data, capture with upload, images, and home's asks about its waiting rows. They guard the hosting plan's monthly
// function allowance and transfer, which every account shares, and the
// database behind it. The count is kept in the database (`take_request`,
// `take_image_units`, `take_image_file`, `take_small_image_file`,
// `verify_capture_token`), so it holds across function instances and
// regions, and requests sent at the same moment are counted one after the
// other.
//
// Images are counted in units of 256 KiB (`IMAGE_UNIT_BYTES`), not in
// requests, so their limit also caps the bytes the app sends: each image
// request is one unit, and a file larger than a unit one more for each unit
// it has started, counted from storage's own record of the file before it is
// read (USE-183). A small copy is one unit at most, and its stored length is
// what it counts as sent (USE-115).
//
// The numbers are deployment settings, because only the app's own server
// spends the allowance: a person who calls `take_request` with larger numbers
// changes only that answer to themselves. The clients' side, and the words,
// are in ./slow-down.ts.

export const REQUEST_KINDS = ["search", "export", "item", "capture", "image", "status"] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];
/** The kinds counted one request at a time, through `take_request`. Images are counted in units, through `take_image_units`. */
export type CountedKind = Exclude<RequestKind, "image">;

export type RequestLimit = { perMinute: number; perDay: number };

/**
 * The owner's numbers of 9 December 2026 (USE-100, question 3), except
 * search a minute, and images (USE-130). One account at the first four
 * limits makes at most about 54,000 requests a month, about 5% of the Hobby
 * plan's million: the days bind, not the minutes. Images add at most 12,000,
 * and home's asks about its waiting rows (USE-336) at most 18,000.
 */
export const DEFAULT_REQUEST_LIMITS: Readonly<Record<RequestKind, RequestLimit>> = {
  // 30 a minute, not the owner's 20: a slow typist's search runs after each
  // key, and the design review measured natural typing at 16 searches in 49
  // seconds (fix round 1 of PR #120). Recommended to the owner on 10 December
  // 2026 and standing, since the owner did not object (USE-116); to go back,
  // set 20 here and in the docs that name it.
  search: { perMinute: 30, perDay: 300 },
  export: { perMinute: 30, perDay: 200 },
  item: { perMinute: 60, perDay: 1000 },
  capture: { perMinute: 60, perDay: 300 },
  // In units of 256 KiB, not requests (USE-130): a cold home page of 30
  // screenshots is about 60 units, and the day's 400 are at most about 100 MB
  // a day for one account. The owner's decision of 10 December 2026 (USE-130),
  // which also has the export's downloads share it; to change it, set it here
  // and in the docs that name it.
  image: { perMinute: 200, perDay: 400 },
  // Home's asks about its waiting rows (USE-336), and since USE-172 the item
  // page's about its waiting item, a kind of their own so they never use up
  // the item page's requests. 6 a minute is the issue's
  // line 5; the day covers 50 saves that each wait up to 2 minutes, or one
  // row that never finishes, on screen all day (at most about 163 asks).
  // Recommended to the owner on 25 December 2026 (USE-336, question 5); to
  // change it, set it here and in the docs that name it.
  status: { perMinute: 6, perDay: 600 },
};

export const REQUEST_LIMIT_SETTINGS: Readonly<Record<RequestKind, string>> = {
  search: "REQUEST_LIMIT_SEARCH",
  export: "REQUEST_LIMIT_EXPORT",
  item: "REQUEST_LIMIT_ITEM",
  capture: "REQUEST_LIMIT_CAPTURE",
  image: "REQUEST_LIMIT_IMAGE",
  status: "REQUEST_LIMIT_STATUS",
};

// Two whole numbers from 1 to 9,999,999, per minute then per day, with a
// slash between. No sign, no decimal point and no leading zero: `030` is
// more likely a slip than thirty.
const FORM = /^([1-9]\d{0,6})\s*\/\s*([1-9]\d{0,6})$/;

/** The fixed words of a wrong setting. They name the setting, never its value. */
export function badSettingMessage(kind: RequestKind): string {
  return `${REQUEST_LIMIT_SETTINGS[kind]} is not two whole numbers from 1 to 9999999 written as <per minute>/<per day>. These requests are refused until it is corrected.`;
}

/**
 * The limit for `kind`. Blank uses the default. A value in any other form is
 * a fault, not a reason to drop the limit, so it throws: those requests fail
 * until it is fixed.
 */
export function readRequestLimit(kind: RequestKind, env: Record<string, string | undefined> = process.env): RequestLimit {
  const raw = env[REQUEST_LIMIT_SETTINGS[kind]]?.trim();
  if (!raw) return DEFAULT_REQUEST_LIMITS[kind];
  const parts = FORM.exec(raw);
  if (!parts) throw new Error(badSettingMessage(kind));
  return { perMinute: Number(parts[1]), perDay: Number(parts[2]) };
}

const reported = new Set<RequestKind>();

/**
 * The limit for this request. A wrong setting still throws, and is named in
 * the log once per process and kind: anyone can make these requests, and the
 * line carries nothing from them.
 */
export function requestLimitOrReport(kind: RequestKind, env: Record<string, string | undefined> = process.env): RequestLimit {
  try {
    return readRequestLimit(kind, env);
  } catch (error) {
    if (!reported.has(kind)) {
      reported.add(kind);
      console.error(badSettingMessage(kind));
    }
    throw error;
  }
}

/**
 * The part of each minute's capture requests that an import's requests may
 * use (USE-194, decision 203): four fifths, so 48 of the default 60. It is
 * the share imports already have of the AI money (USE-56) and of the day's
 * new items (USE-189). The owner's number (morning item 20 of 22 December
 * 2026): another part is a change to this one line, such as 5/6 for 50 of
 * 60 or 2/3 for 40 of 60, and to the tests and docs that quote 48.
 */
export const IMPORT_MINUTE_SHARE = { numerator: 4, denominator: 5 } as const;

/**
 * The limit an import's capture request is counted with: the minute's
 * `IMPORT_MINUTE_SHARE`, rounded down and at least 1 (48 of 60, 24 of 30),
 * and the same day, which is not shared out. Never above the whole minute,
 * so the import's mark can only refuse a request, never let one in.
 */
export function importCaptureLimit(limit: RequestLimit): RequestLimit {
  const share = Math.floor((limit.perMinute * IMPORT_MINUTE_SHARE.numerator) / IMPORT_MINUTE_SHARE.denominator);
  return { perMinute: Math.min(limit.perMinute, Math.max(1, share)), perDay: limit.perDay };
}

/**
 * Whether the request may go on.
 * - `allowed`: it was counted and is within both limits.
 * - `slow_down`: it is over a limit. `retryAfter` is the whole seconds until
 *   it would be let in: at most 60 for the minute's limit, until the next UTC
 *   midnight for the day's.
 * - `signed_out`: the database refused the session (ended, or not past the
 *   authenticator app) before counting anything. A stopped account's
 *   sessions are gone, so it gets this.
 * - `data_budget`: images only. The account is at its image allowance for
 *   the billing cycle (USE-166) until `resetsAt`, an ISO time; `retryAfter`
 *   is the whole seconds until then. The rate was still counted.
 */
export type RequestVerdict =
  | { outcome: "allowed" }
  | { outcome: "slow_down"; retryAfter: number }
  | { outcome: "signed_out" }
  | { outcome: "data_budget"; retryAfter: number; resetsAt: string };

/** The count could not be taken. Carries nothing from the database's answer. */
export class RequestCountError extends Error {
  constructor() {
    super("request count failed");
    this.name = "RequestCountError";
  }
}

/**
 * The database does not know the kind (22023): its migration is not applied
 * yet. Only `status` (USE-336) can meet this, on a database the app was
 * pushed ahead of; its endpoint then answers 503 `not_ready`. Every other
 * caller treats it as the `RequestCountError` it is. The database's message
 * is not read.
 */
export class RequestKindUnknownError extends RequestCountError {
  constructor() {
    super();
    this.name = "RequestKindUnknownError";
  }
}

/** The database's code for an argument it refuses: from `take_request`, a kind it does not know, since the limits are checked here first. */
const UNKNOWN_KIND = "22023";

/** The count is one small write. One that has not answered by now will not in time. */
export const REQUEST_COUNT_TIMEOUT_MS = 5000;

const wait = z.number().int().nonnegative().max(2_000_000_000);
const takeRow = z.object({ allowed: z.boolean(), retry_after_seconds: wait });
const imageRow = takeRow.extend({ budget_resets_at: z.string().refine((value) => Number.isFinite(Date.parse(value))).nullable() });

/** The verdict for a wait in seconds, as the database gives it: 0 is let in. */
export function verdictOfWait(seconds: number): RequestVerdict {
  return seconds === 0 ? { outcome: "allowed" } : { outcome: "slow_down", retryAfter: Math.max(1, seconds) };
}

/**
 * Count one request of `kind` for the signed-in account, with its own client:
 * `take_request` answers for `auth.uid()` only. Throws `RequestCountError`
 * when the database gives no usable answer; the endpoint then fails rather
 * than going on uncounted. It is a `RequestKindUnknownError` when the
 * database doesn't know the kind yet.
 */
export async function takeRequest(supabase: SupabaseClient, kind: CountedKind, limit: RequestLimit, timeoutMs: number = REQUEST_COUNT_TIMEOUT_MS): Promise<RequestVerdict> {
  return verdictOf(() => supabase.rpc("take_request", { p_kind: kind, p_per_minute: limit.perMinute, p_per_day: limit.perDay }).abortSignal(AbortSignal.timeout(timeoutMs)), true);
}

const SIGNED_OUT: { outcome: "signed_out" } = { outcome: "signed_out" };

/**
 * The answer's one row, or `SIGNED_OUT` itself. Throws `RequestCountError`
 * when there is no usable answer, and `RequestKindUnknownError` when
 * `kindCounted` (`take_request`, which takes a kind) and the database does
 * not know it.
 */
async function answerOf(ask: () => PromiseLike<{ data: unknown; error: unknown }>, kindCounted = false): Promise<unknown> {
  let answer: { data: unknown; error: unknown };
  try {
    answer = await ask();
  } catch {
    throw new RequestCountError();
  }
  if (answer.error) {
    if (isSessionRefused(answer.error)) return SIGNED_OUT;
    if (kindCounted && (answer.error as { code?: unknown }).code === UNKNOWN_KIND) throw new RequestKindUnknownError();
    throw new RequestCountError();
  }
  return Array.isArray(answer.data) ? answer.data[0] : answer.data;
}

/** The verdict in a count's answer. Throws `RequestCountError` when there is no usable one. */
async function verdictOf(ask: () => PromiseLike<{ data: unknown; error: unknown }>, kindCounted = false): Promise<RequestVerdict> {
  const answer = await answerOf(ask, kindCounted);
  if (answer === SIGNED_OUT) return SIGNED_OUT;
  const row = takeRow.safeParse(answer);
  if (!row.success || row.data.allowed !== (row.data.retry_after_seconds === 0)) throw new RequestCountError();
  return verdictOfWait(row.data.retry_after_seconds);
}

/** What a session endpoint is given: count one request of its kind with the caller's own client. */
export type TakeRequest = (supabase: SupabaseClient, kind: CountedKind) => Promise<RequestVerdict>;

/** The app's: the deployment's limit for the kind, read for each request, then the count. */
export const takeSessionRequest: TakeRequest = async (supabase, kind) => takeRequest(supabase, kind, requestLimitOrReport(kind));

/** One image unit: 256 KiB. */
export const IMAGE_UNIT_BYTES = 256 * 1024;
/** The most units one count may take: 10 MiB, the bucket's largest file. The database refuses more. */
export const MAX_IMAGE_UNITS = 40;

/** The units a file of `bytes` counts in all: one for each 256 KiB it has started, and at least one. */
export function imageUnits(bytes: number): number {
  return Math.max(1, Math.ceil(bytes / IMAGE_UNIT_BYTES));
}

/**
 * Units for `take_image_units` (USE-166). `rate`: units against the image
 * limit, which a 304 or a refusal also uses. `sent`: units of a reply that
 * carries a file, which count against the account's image allowance. Each 0
 * to 40, and not both 0. Since USE-183 the image route makes only its first
 * count here, `{ rate: 1, sent: 0 }`; a file's own units are counted by
 * `takeImageFile`, before the file is read.
 */
export type ImageUnits = { rate: number; sent: number };

const unitCount = (units: number) => Number.isInteger(units) && units >= 0 && units <= MAX_IMAGE_UNITS;

/**
 * Count image units for the signed-in account, with its own client:
 * `take_image_units` answers for `auth.uid()` only and counts the `image`
 * kind only. A call with no sent units is refused at the allowance
 * (`data_budget`); one with sent units never is, because its file has
 * already left storage. Throws `RequestCountError` as `takeRequest` does.
 */
export async function takeImageRequest(supabase: SupabaseClient, units: ImageUnits, limit: RequestLimit, timeoutMs: number = REQUEST_COUNT_TIMEOUT_MS): Promise<RequestVerdict> {
  if (!unitCount(units.rate) || !unitCount(units.sent) || units.rate + units.sent === 0) throw new RequestCountError();
  const answer = await answerOf(() =>
    supabase
      .rpc("take_image_units", { p_units: units.rate, p_sent_units: units.sent, p_per_minute: limit.perMinute, p_per_day: limit.perDay })
      .abortSignal(AbortSignal.timeout(timeoutMs)),
  );
  if (answer === SIGNED_OUT) return SIGNED_OUT;
  const row = imageRow.safeParse(answer);
  if (!row.success || row.data.allowed !== (row.data.retry_after_seconds === 0)) throw new RequestCountError();
  const resetsAt = row.data.budget_resets_at;
  if (resetsAt !== null) {
    // Only a refusal carries the time, and only one with nothing sent.
    if (row.data.allowed || units.sent > 0) throw new RequestCountError();
    return { outcome: "data_budget", retryAfter: Math.max(1, row.data.retry_after_seconds), resetsAt: new Date(Date.parse(resetsAt)).toISOString() };
  }
  return verdictOfWait(row.data.retry_after_seconds);
}

/** What the image route is given: count image units with the caller's own client. */
export type TakeImageRequest = (supabase: SupabaseClient, units: ImageUnits) => Promise<RequestVerdict>;

/** The app's: the deployment's image limit, read for each request, then the count. */
export const takeSessionImageRequest: TakeImageRequest = async (supabase, units) => takeImageRequest(supabase, units, requestLimitOrReport("image"));

/** A verdict that ends the request. */
export type RequestRefusal = Exclude<RequestVerdict, { outcome: "allowed" }>;

/** The largest file one count covers: the bucket's limit, 40 units. */
export const MAX_IMAGE_FILE_BYTES = MAX_IMAGE_UNITS * IMAGE_UNIT_BYTES;

/**
 * The count of one of the caller's own files, made before storage is asked
 * for it (USE-183, decision 173), from the size and ETag storage recorded:
 * - `allowed`: all of the file's units were counted as sent, so the read
 *   may take up to `bytes`, and no more;
 * - `not_modified`: the browser's copy is the stored file, and nothing more
 *   was counted; `etag` is the stored file's own tag, the one a 200 carries;
 * - `missing`: the caller has no such picture, or storage no file for it;
 * - `unusable`: storage records a size outside 1 byte to 10 MiB;
 * - or a refusal, as the first count gives it: `slow_down` for the rest of
 *   the file's rate units (no sent units counted), `data_budget` at the
 *   image allowance, `signed_out`.
 */
export type ImageFileVerdict =
  | { outcome: "allowed"; bytes: number }
  | { outcome: "not_modified"; etag: string }
  | { outcome: "missing" }
  | { outcome: "unusable" }
  | RequestRefusal;

const ITEM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fileRow = z.object({
  outcome: z.enum(["allowed", "not_modified", "missing", "unusable", "slow_down", "data_budget"]),
  retry_after_seconds: wait.nullable(),
  budget_resets_at: z
    .string()
    .refine((value) => Number.isFinite(Date.parse(value)))
    .nullable(),
  file_bytes: z.number().int().nullable(),
  etag: z.string().nullable(),
});

/**
 * Count one of the signed-in account's own files with its own client:
 * `take_image_file` answers for `auth.uid()` only, and only for the caller's
 * own image item. `ifNoneMatch` is the browser's one checked ETag, or null.
 * Throws `RequestCountError` as `takeRequest` does, also for an answer whose
 * parts do not hang together.
 */
export async function takeImageFile(
  supabase: SupabaseClient,
  itemId: string,
  ifNoneMatch: string | null,
  limit: RequestLimit,
  timeoutMs: number = REQUEST_COUNT_TIMEOUT_MS,
): Promise<ImageFileVerdict> {
  if (!ITEM_ID.test(itemId)) throw new RequestCountError();
  const answer = await answerOf(() =>
    supabase
      .rpc("take_image_file", { p_item_id: itemId, p_if_none_match: ifNoneMatch, p_per_minute: limit.perMinute, p_per_day: limit.perDay })
      .abortSignal(AbortSignal.timeout(timeoutMs)),
  );
  if (answer === SIGNED_OUT) return SIGNED_OUT;
  const row = fileRow.safeParse(answer);
  if (!row.success) throw new RequestCountError();
  const { outcome, retry_after_seconds: seconds, budget_resets_at: resetsAt, file_bytes: bytes, etag } = row.data;
  if (outcome === "allowed") {
    if (seconds !== 0 || resetsAt !== null || bytes === null || bytes < 1 || bytes > MAX_IMAGE_FILE_BYTES) throw new RequestCountError();
    return { outcome, bytes };
  }
  if (bytes !== null) throw new RequestCountError();
  if (outcome === "slow_down") {
    if (seconds === null || seconds < 1 || resetsAt !== null) throw new RequestCountError();
    return { outcome, retryAfter: seconds };
  }
  if (outcome === "data_budget") {
    if (seconds === null || seconds < 1 || resetsAt === null) throw new RequestCountError();
    return { outcome, retryAfter: seconds, resetsAt: new Date(Date.parse(resetsAt)).toISOString() };
  }
  if (seconds !== null || resetsAt !== null) throw new RequestCountError();
  if (outcome === "not_modified") {
    if (etag === null) throw new RequestCountError();
    return { outcome, etag };
  }
  return { outcome };
}

/** What the image route is given: count one of the caller's own files, with the caller's own client. */
export type TakeImageFile = (supabase: SupabaseClient, itemId: string, ifNoneMatch: string | null) => Promise<ImageFileVerdict>;

/** The app's: the deployment's image limit, read for each request, then the file's count. */
export const takeSessionImageFile: TakeImageFile = async (supabase, itemId, ifNoneMatch) => takeImageFile(supabase, itemId, ifNoneMatch, requestLimitOrReport("image"));

/**
 * The count of one of the caller's own small copies (USE-115, decision 166),
 * made as `takeImageFile` makes an original's, before storage is asked for
 * it. There is no `slow_down`: a small copy is one unit at most, which the
 * route's first count took, and `allowed` counts its stored length, 30 to
 * 61,469 bytes, as sent; `unusable` is a stored size outside those.
 */
export type SmallImageFileVerdict = Exclude<ImageFileVerdict, { outcome: "slow_down" }>;

/**
 * Count the signed-in account's own small copy of an item with its own
 * client: `take_small_image_file` answers for `auth.uid()` only, and only
 * for the one name derived for the caller's own image item that the item
 * records. It takes no limits. `ifNoneMatch` is the browser's one checked
 * ETag, or null. Throws `RequestCountError` as `takeImageFile` does.
 */
export async function takeSmallImageFile(
  supabase: SupabaseClient,
  itemId: string,
  ifNoneMatch: string | null,
  timeoutMs: number = REQUEST_COUNT_TIMEOUT_MS,
): Promise<SmallImageFileVerdict> {
  if (!ITEM_ID.test(itemId)) throw new RequestCountError();
  const answer = await answerOf(() => supabase.rpc("take_small_image_file", { p_item_id: itemId, p_if_none_match: ifNoneMatch }).abortSignal(AbortSignal.timeout(timeoutMs)));
  if (answer === SIGNED_OUT) return SIGNED_OUT;
  const row = fileRow.safeParse(answer);
  if (!row.success) throw new RequestCountError();
  const { outcome, retry_after_seconds: seconds, budget_resets_at: resetsAt, file_bytes: bytes, etag } = row.data;
  if (outcome === "allowed") {
    if (seconds !== 0 || resetsAt !== null || bytes === null || bytes < SMALL_IMAGE_STORED_MIN_BYTES || bytes > SMALL_IMAGE_STORED_MAX_BYTES) throw new RequestCountError();
    return { outcome, bytes };
  }
  if (bytes !== null || outcome === "slow_down") throw new RequestCountError();
  if (outcome === "data_budget") {
    if (seconds === null || seconds < 1 || resetsAt === null) throw new RequestCountError();
    return { outcome, retryAfter: seconds, resetsAt: new Date(Date.parse(resetsAt)).toISOString() };
  }
  if (seconds !== null || resetsAt !== null) throw new RequestCountError();
  if (outcome === "not_modified") {
    if (etag === null) throw new RequestCountError();
    return { outcome, etag };
  }
  return { outcome };
}

/** What the image route is given for `?size=small`: count the caller's own small copy, with the caller's own client. */
export type TakeSmallImageFile = (supabase: SupabaseClient, itemId: string, ifNoneMatch: string | null) => Promise<SmallImageFileVerdict>;

/** Fixed words, for every caller: the app's own pages show their own. */
export const SLOW_DOWN_MESSAGE = "Too many requests. Try again after the number of seconds in Retry-After.";

/**
 * The reply to a request over a limit: 429 `slow_down`, with the wait as
 * `Retry-After` and in the body. Nothing else was done for the request.
 */
export function slowDownResponse(retryAfter: number): Response {
  return Response.json(
    { error: "slow_down", message: SLOW_DOWN_MESSAGE, retryAfter },
    { status: 429, headers: { "cache-control": "private, no-store", "retry-after": String(retryAfter) } },
  );
}

/**
 * The reply for a request that may not go on, or null when it may: 429 for
 * one over a limit or at the image allowance, and the signed-out reply every
 * endpoint gives for a session the database refused.
 */
export function refusedRequest(verdict: RequestVerdict): Response | null {
  return verdict.outcome === "allowed" ? null : refusalResponse(verdict);
}

/** The reply for a refusal, as `refusedRequest` gives it. */
export function refusalResponse(verdict: RequestRefusal): Response {
  if (verdict.outcome === "slow_down") return slowDownResponse(verdict.retryAfter);
  if (verdict.outcome === "data_budget") return dataBudgetResponse(verdict.retryAfter, verdict.resetsAt);
  return Response.json(UNAUTHORIZED_BODY, { status: 401, headers: { "cache-control": "private, no-store" } });
}
