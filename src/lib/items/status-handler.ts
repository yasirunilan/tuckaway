import type { SupabaseClient } from "@supabase/supabase-js";

import { accountChanged } from "@/lib/auth/page-account";
import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { signedOutIfEnded } from "@/lib/auth/session-ended";
import type { BudgetStatus } from "@/lib/budget/status";
import { refusedRequest, RequestKindUnknownError, type TakeRequest } from "@/lib/limits/requests";

import { isUuid } from "./cursor";
import { MOST_STATUS_IDS, type ItemStatusRow } from "./list";
import { itemLogLine } from "./log";

// `GET /api/items/status` (USE-336, decision 237): what home asks while it is
// on screen and a row waits, so a row turns into its finished row by itself.
// The answer holds each asked row's state and save time. A finished row also
// carries what its row on home shows (title, where it came from, host, "not
// analyzed", "can't be shown"), made by the list's own read and mapping, and
// never the address, the note, the summary, the tags, the read text or a
// picture link. A waiting row carries nothing of its content.

export type StatusDeps = {
  /** Who is asking, or null. This is the gate: the proxy's check is not relied on. */
  authenticate(): Promise<{ userId: string; supabase: SupabaseClient } | null>;
  /** Count this ask against the account's `status` limit (REQUEST_LIMIT_STATUS), with the caller's own client, before anything is read. */
  takeRequest: TakeRequest;
  /** The asked rows that are the caller's, read with their own client as the list reads them (`readRows`). */
  rows(supabase: SupabaseClient, userId: string, ids: readonly string[]): Promise<ItemStatusRow[]>;
  /** The caller's daily AI ceiling, read with their own client (USE-38). Null when it could not be read. Never throws. */
  budget(supabase: SupabaseClient): Promise<BudgetStatus | null>;
  log(line: string): void;
  now(): number;
  /**
   * Whether the session has ended, asked only before a server error is sent:
   * an ended session is answered as signed out (src/lib/auth/session-ended.ts).
   */
  sessionEnded?(): Promise<boolean>;
};

const NO_STORE = { "cache-control": "private, no-store" };

const MESSAGES = {
  forbidden_origin: "This request did not come from the app.",
  unknown_parameter: "The request has a parameter that is not accepted.",
  invalid_ids: "Name 1 to 25 different items, each once, by id.",
  not_ready: "This isn't available yet. Load the page again later.",
  server_error: "The items' states could not be read. Try again.",
} as const;

function refuse(status: number, code: keyof typeof MESSAGES): Response {
  return Response.json({ error: code, message: MESSAGES[code] }, { status, headers: NO_STORE });
}

/** The ids asked about: `id`, 1 to 25 times, each a lower-case UUID and each once. Null for anything else. */
function askedIds(params: URLSearchParams): string[] | null {
  const ids = params.getAll("id");
  if (ids.length === 0 || ids.length > MOST_STATUS_IDS || !ids.every(isUuid) || new Set(ids).size !== ids.length) return null;
  return ids;
}

/**
 * `GET /api/items/status?id=<uuid>`, with `id` repeated 1 to 25 times. The
 * gate is the list's, in the list's order: the session, a same-origin
 * request, the account the page was drawn for, then the count, before the
 * parameters are read. There is deliberately no parameter that names a user,
 * and an unknown one refuses the request.
 */
export async function handleStatus(request: Request, deps: StatusDeps): Promise<Response> {
  return signedOutIfEnded(await status(request, deps), deps.sessionEnded);
}

async function status(request: Request, deps: StatusDeps): Promise<Response> {
  const started = deps.now();
  // Counts and the outcome only: never an id, asked or answered (threat 24).
  const log = (outcome: string, counts: { asked?: number; waiting?: number } = {}) =>
    deps.log(itemLogLine({ event: "status", outcome, ...counts, ms: Math.max(0, deps.now() - started) }));
  try {
    const who = await deps.authenticate();
    if (!who) return Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE });

    // Another site cannot read this reply, but it has no reason to ask either.
    const site = request.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin") return refuse(403, "forbidden_origin");

    // A page drawn for another account gets nothing: it would draw this one's states as its own (threat 53).
    const changed = accountChanged(request, who.userId);
    if (changed) return changed;

    // The first database call, counted as its own kind so the asks never use
    // up the item page's requests (USE-336). Over the limit, nothing is read.
    let verdict;
    try {
      verdict = await deps.takeRequest(who.supabase, "status");
    } catch (error) {
      // A database without this kind's migration: home then just doesn't update by itself.
      if (error instanceof RequestKindUnknownError) {
        log("not_ready");
        return refuse(503, "not_ready");
      }
      throw error;
    }
    const turnedAway = refusedRequest(verdict);
    if (turnedAway) {
      log(verdict.outcome);
      return turnedAway;
    }

    const params = new URL(request.url).searchParams;
    for (const name of params.keys()) {
      if (name !== "id") {
        log("unknown_parameter");
        return refuse(400, "unknown_parameter");
      }
    }
    const ids = askedIds(params);
    if (!ids) {
      log("invalid_ids");
      return refuse(400, "invalid_ids");
    }

    const items = await deps.rows(who.supabase, who.userId, ids);
    const waiting = items.filter((item) => item.status === "pending").length;
    // Whether reading is paused matters only while something waits, as on
    // "Show more": the caller's own figure and nothing else.
    const budget = waiting > 0 ? { budget: await deps.budget(who.supabase) } : {};
    log("ok", { asked: ids.length, waiting });
    // `now` is the server's clock, so the browser can tell a row's age from
    // server times alone. `owner` is the caller's own id, for the page to
    // check once more that these are its account's rows.
    return Response.json({ items, now: new Date(deps.now()).toISOString(), ...budget, owner: who.userId }, { status: 200, headers: NO_STORE });
  } catch {
    // The error is not logged: a database error can quote a row.
    log("server_error");
    return refuse(500, "server_error");
  }
}
