import type { SupabaseClient } from "@supabase/supabase-js";

import { accountChanged } from "@/lib/auth/page-account";
import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { signedOutIfEnded } from "@/lib/auth/session-ended";
import type { BudgetStatus, PaceRequest } from "@/lib/budget/status";
import type { ImportBacklog } from "@/lib/import/backlog";
import type { DataBudget } from "@/lib/limits/data-budget";
import { refusedRequest, type TakeRequest } from "@/lib/limits/requests";

import { decodeCursor } from "./cursor";
import { ItemsCursorError, listItems, PAGE_SIZE } from "./list";

export type ItemsDeps = {
  /** Who is asking, or null. This is the gate: the proxy's check is not relied on. */
  authenticate(): Promise<{ userId: string; supabase: SupabaseClient } | null>;
  /**
   * Count this request against the account's limits for the item page's
   * data (USE-116), with the caller's own client: "Show more", home shown
   * again (USE-154), the item, its whole text. Pictures are counted on their own, in units (USE-130).
   * Edits and deletes are not counted.
   */
  takeRequest: TakeRequest;
  log(line: string): void;
  /** The caller's daily AI ceiling, read with their own client (USE-38), with the import pace when `pace` asks for it. Null when it could not be read. Never throws. */
  budget(supabase: SupabaseClient, pace?: PaceRequest): Promise<BudgetStatus | null>;
  /**
   * The caller's image allowance (USE-166), read with their own client
   * (`data_budget_for_me`), for home's notice and thumbnails. Null when it
   * could not be read. Never throws.
   */
  dataBudget(supabase: SupabaseClient): Promise<DataBudget | null>;
  /** The caller's imported images waiting to be read, for home's one import row (USE-24). Null when none wait, undefined when it could not be read. Never throws. */
  importBacklog(supabase: SupabaseClient): Promise<ImportBacklog | null | undefined>;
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
  invalid_cursor: "The cursor is not valid. Load the list again.",
  server_error: "The items could not be loaded. Try again.",
} as const;

function refuse(status: number, code: keyof typeof MESSAGES): Response {
  return Response.json({ error: code, message: MESSAGES[code] }, { status, headers: NO_STORE });
}

/**
 * `GET /api/items`: the next page of the signed-in user's items, for "Show
 * more". With no cursor, the first page and what home loads beside it, for
 * home shown again (USE-154). The only parameter is `cursor`. There is deliberately none that
 * names a user or an item, and an unknown one refuses the request instead of
 * being ignored, so a later mistake cannot turn one into a filter.
 */
export async function handleList(request: Request, deps: ItemsDeps): Promise<Response> {
  return signedOutIfEnded(await list(request, deps), deps.sessionEnded);
}

async function list(request: Request, deps: ItemsDeps): Promise<Response> {
  try {
    const who = await deps.authenticate();
    if (!who) return Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE });

    // Another site cannot read this reply, but it has no reason to ask either.
    const site = request.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin") return refuse(403, "forbidden_origin");

    // The page says which account it was drawn for. If the session is now
    // another account's, it gets no rows at all: they would be drawn under
    // the first account's (see page-account.ts).
    const changed = accountChanged(request, who.userId);
    if (changed) return changed;

    // The first database call: over the account's limits, nothing is read (USE-116).
    const verdict = await deps.takeRequest(who.supabase, "item");
    const turnedAway = refusedRequest(verdict);
    if (turnedAway) {
      deps.log(JSON.stringify({ source: "items", event: "list", outcome: verdict.outcome }));
      return turnedAway;
    }

    const params = new URL(request.url).searchParams;
    for (const name of params.keys()) {
      if (name !== "cursor") return refuse(400, "unknown_parameter");
    }
    const given = params.getAll("cursor");
    if (given.length > 1) return refuse(400, "invalid_cursor");
    const cursor = given.length === 1 ? decodeCursor(given[0]) : null;
    if (given.length === 1 && !cursor) return refuse(400, "invalid_cursor");

    if (!cursor) {
      // What home loads with, as `loadFirstPage` reads it: the rows, the
      // imported images folded into one row, and the ceiling. The images
      // that wait are read before the rows, never beside them (decision
      // 214): Back compares them with the ones its rows were read under, and
      // a count newer than the rows would hide an image read in between.
      const backlog = deps.importBacklog(who.supabase);
      const [page, importBacklog, budget, dataBudget] = await Promise.all([
        backlog.then(() => listItems(who.supabase, who.userId, null, PAGE_SIZE, deps.log)),
        backlog,
        deps.budget(who.supabase, { userId: who.userId, when: backlog.then((found) => found !== null) }),
        deps.dataBudget(who.supabase),
      ]);
      // Left out of the reply then, so that home keeps the row it has.
      if (importBacklog === undefined) deps.log(JSON.stringify({ source: "items", event: "list", outcome: "import_backlog_unread" }));
      return Response.json({ ...page, importBacklog, budget, dataBudget, owner: who.userId }, { status: 200, headers: NO_STORE });
    }

    // A row that can't be read is written to the log on a line of its own.
    // The image allowance is read beside it: the rows' pictures are asked
    // for next, so every reply says whether they will load (USE-166).
    const [page, dataBudget] = await Promise.all([listItems(who.supabase, who.userId, cursor, PAGE_SIZE, deps.log), deps.dataBudget(who.supabase)]);
    // Whether reading is paused matters only while something waits, so the
    // ceiling is read only then. The caller's own figure and nothing else.
    const budget = page.items.some((item) => item.status === "pending") ? await deps.budget(who.supabase) : null;
    // `owner` lets the page check, once more, that these rows are for the
    // account it is showing. It is the caller's own id and nothing else.
    return Response.json({ ...page, budget, dataBudget, owner: who.userId }, { status: 200, headers: NO_STORE });
  } catch (error) {
    // The database would not read the cursor as a date and an id. That is
    // the request's fault, like any other cursor that is not valid.
    if (error instanceof ItemsCursorError) {
      // This should not happen: it means `decodeCursor` let through a value
      // the database will not read. The line holds nothing from the request.
      deps.log(JSON.stringify({ source: "items", event: "list", outcome: "cursor_refused_by_database" }));
      return refuse(400, "invalid_cursor");
    }
    // The error is not logged: a database error can quote a row.
    deps.log(JSON.stringify({ source: "items", event: "list", outcome: "server_error" }));
    return refuse(500, "server_error");
  }
}
