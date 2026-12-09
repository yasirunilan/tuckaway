import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { isSecondFactorRequired, isSessionEnded } from "@/lib/auth/session-ended";

// Each account's requests per minute and per UTC day, of four kinds (USE-116,
// threats 94 and 207): search, export, the item page's data, and capture with
// upload. They guard the hosting plan's monthly function allowance, which
// every account shares, and the database behind it. The count is kept in the
// database (`take_request`, `verify_capture_token`), so it holds across
// function instances and regions, and requests sent at the same moment are
// counted one after the other.
//
// The numbers are deployment settings, because only the app's own server
// spends the allowance: a person who calls `take_request` with larger numbers
// changes only that answer to themselves. The clients' side, and the words,
// are in ./slow-down.ts.

export const REQUEST_KINDS = ["search", "export", "item", "capture"] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

export type RequestLimit = { perMinute: number; perDay: number };

/**
 * The owner's numbers of 9 December 2026 (USE-100, question 3), except
 * search a minute. One account at all four limits makes at most about 54,000
 * requests a month, about 5% of the Hobby plan's million: the days bind, not
 * the minutes.
 */
export const DEFAULT_REQUEST_LIMITS: Readonly<Record<RequestKind, RequestLimit>> = {
  // 30 a minute, not the owner's 20: a slow typist's search runs after each
  // key, and the design review measured natural typing at 16 searches in 49
  // seconds (fix round 1 of PR #120). Awaiting the owner's confirmation; to go
  // back, set 20 here and in the docs that name it.
  search: { perMinute: 30, perDay: 300 },
  export: { perMinute: 30, perDay: 200 },
  item: { perMinute: 60, perDay: 1000 },
  capture: { perMinute: 60, perDay: 300 },
};

export const REQUEST_LIMIT_SETTINGS: Readonly<Record<RequestKind, string>> = {
  search: "REQUEST_LIMIT_SEARCH",
  export: "REQUEST_LIMIT_EXPORT",
  item: "REQUEST_LIMIT_ITEM",
  capture: "REQUEST_LIMIT_CAPTURE",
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
 * Whether the request may go on.
 * - `allowed`: it was counted and is within both limits.
 * - `slow_down`: it is over a limit. `retryAfter` is the whole seconds until
 *   it would be let in: at most 60 for the minute's limit, until the next UTC
 *   midnight for the day's.
 * - `signed_out`: the database refused the session (ended, or not past the
 *   authenticator app) before counting anything. A stopped account's
 *   sessions are gone, so it gets this.
 */
export type RequestVerdict = { outcome: "allowed" } | { outcome: "slow_down"; retryAfter: number } | { outcome: "signed_out" };

/** The count could not be taken. Carries nothing from the database's answer. */
export class RequestCountError extends Error {
  constructor() {
    super("request count failed");
    this.name = "RequestCountError";
  }
}

/** The count is one small write. One that has not answered by now will not in time. */
export const REQUEST_COUNT_TIMEOUT_MS = 5000;

const wait = z.number().int().nonnegative().max(2_000_000_000);
const takeRow = z.object({ allowed: z.boolean(), retry_after_seconds: wait });

/** The verdict for a wait in seconds, as the database gives it: 0 is let in. */
export function verdictOfWait(seconds: number): RequestVerdict {
  return seconds === 0 ? { outcome: "allowed" } : { outcome: "slow_down", retryAfter: Math.max(1, seconds) };
}

/**
 * Count one request of `kind` for the signed-in account, with its own client:
 * `take_request` answers for `auth.uid()` only. Throws `RequestCountError`
 * when the database gives no usable answer; the endpoint then fails rather
 * than going on uncounted.
 */
export async function takeRequest(supabase: SupabaseClient, kind: RequestKind, limit: RequestLimit, timeoutMs: number = REQUEST_COUNT_TIMEOUT_MS): Promise<RequestVerdict> {
  let answer: { data: unknown; error: unknown };
  try {
    answer = await supabase.rpc("take_request", { p_kind: kind, p_per_minute: limit.perMinute, p_per_day: limit.perDay }).abortSignal(AbortSignal.timeout(timeoutMs));
  } catch {
    throw new RequestCountError();
  }
  if (answer.error) {
    if (isSessionEnded(answer.error) || isSecondFactorRequired(answer.error)) return { outcome: "signed_out" };
    throw new RequestCountError();
  }
  const row = takeRow.safeParse(Array.isArray(answer.data) ? answer.data[0] : answer.data);
  if (!row.success || row.data.allowed !== (row.data.retry_after_seconds === 0)) throw new RequestCountError();
  return verdictOfWait(row.data.retry_after_seconds);
}

/** What a session endpoint is given: count one request of its kind with the caller's own client. */
export type TakeRequest = (supabase: SupabaseClient, kind: RequestKind) => Promise<RequestVerdict>;

/** The app's: the deployment's limit for the kind, read for each request, then the count. */
export const takeSessionRequest: TakeRequest = async (supabase, kind) => takeRequest(supabase, kind, requestLimitOrReport(kind));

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
 * one over a limit, and the signed-out reply every endpoint gives for a
 * session the database refused.
 */
export function refusedRequest(verdict: RequestVerdict): Response | null {
  if (verdict.outcome === "allowed") return null;
  if (verdict.outcome === "slow_down") return slowDownResponse(verdict.retryAfter);
  return Response.json(UNAUTHORIZED_BODY, { status: 401, headers: { "cache-control": "private, no-store" } });
}
