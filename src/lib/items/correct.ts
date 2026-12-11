import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { signedOutIfEnded } from "@/lib/auth/session-ended";
import { namesBearerScheme } from "@/lib/tokens/format";

import { parseCorrection, type Correction } from "./corrections";
import { isUuid } from "./cursor";
import { holdsSealedValue, loadItem, openItem, toItemDetail, unreadableItemDetail, type ItemDetail } from "./detail";
import { check, MESSAGES as ITEM_MESSAGES, NO_STORE, type ItemEditDeps, type Who } from "./detail-handlers";
import { BACKEND_TIMEOUT_MS } from "./list";
import { itemLogLine } from "./log";
import { isUnreadable, readKeyOnce } from "./sealed-read";

// `PATCH /api/items/[id]`, body `{ title?, tagsAdded?, tagsRemoved? }`: the
// signed-in owner corrects one item's title and tags (USE-50). The decision
// is the database's: `correct_item` runs with the caller's own session, takes
// the item id and the change and nothing else, and answers with one of three
// fixed words. The service key is not used on this path, and nothing here is
// ever sent to an AI provider.
//
// Nothing the owner wrote is logged or quoted back: the log line holds the
// event, the outcome, the item's id and kind when it is the caller's, and the
// time (threat 164).

/**
 * The route's three database calls (the item read, the function, and the
 * read after it) share this budget, each still at most `BACKEND_TIMEOUT_MS`,
 * so the route's own work ends before the page stops waiting at 15 seconds.
 */
export const CORRECT_BUDGET_MS = 10_000;

const MESSAGES = {
  ...ITEM_MESSAGES,
  no_change: "The request changes nothing.",
  invalid_title: "The title can't be saved.",
  invalid_tags: "The tags can't be saved.",
  invalid_correction: "These changes can't be saved.",
  server_error: "Your changes could not be saved. Try again.",
} as const;

type Code = keyof typeof MESSAGES;

function refuse(status: number, code: Code): Response {
  return Response.json({ error: code, message: MESSAGES[code] }, { status, headers: NO_STORE });
}

/** The function's answer, or null when there was none that can be used. Never throws. */
async function askDatabase(supabase: Who["supabase"], id: string, change: Correction, timeoutMs: number): Promise<string | null> {
  try {
    const { data, error } = await supabase
      .rpc("correct_item", {
        p_item_id: id,
        p_title: change.title ?? null,
        p_tags_added: change.tagsAdded ?? null,
        p_tags_removed: change.tagsRemoved ?? null,
      })
      .abortSignal(AbortSignal.timeout(timeoutMs));
    // The error is dropped, not passed on: it can quote a value.
    if (error || typeof data !== "string") return null;
    return data;
  } catch {
    return null;
  }
}

export async function handleCorrect(request: Request, id: unknown, deps: ItemEditDeps): Promise<Response> {
  return signedOutIfEnded(await correct(request, id, deps), deps.sessionEnded);
}

async function correct(request: Request, id: unknown, deps: ItemEditDeps): Promise<Response> {
  const started = deps.now();
  const log = (outcome: string, itemId?: string, kind?: string) => deps.log(itemLogLine({ event: "correct", itemId, kind, outcome, ms: Math.max(0, deps.now() - started) }));
  /** What is left of the budget for the next call, or 0 when it is spent. */
  const left = () => Math.max(0, Math.min(BACKEND_TIMEOUT_MS, started + CORRECT_BUDGET_MS - deps.now()));
  try {
    // A capture token can never correct, not even beside a session cookie:
    // a request that names the Bearer scheme gets the signed-out reply, and
    // the session is not even read.
    if (namesBearerScheme(request.headers.get("authorization"))) {
      log("bearer_refused");
      return Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE });
    }
    // Session, origin, account, no query parameter, JSON, size, a JSON object: in that order.
    const checked = await check(request, deps, "PATCH");
    if ("response" in checked) {
      log(checked.outcome);
      return checked.response;
    }
    if ("code" in checked) {
      log(checked.code);
      return refuse(checked.status, checked.code);
    }
    const { who } = checked;
    // Only the three fields, of their types. The rules come after the item is found.
    const parsed = parseCorrection(checked.body);
    if ("code" in parsed && (parsed.code === "invalid_json" || parsed.code === "unknown_field")) {
      log(parsed.code);
      return refuse(400, parsed.code);
    }
    // An id that is not a lower-case UUID is not found without asking the
    // database. Nothing from the request is logged: the id is the caller's own text.
    if (!isUuid(id)) {
      log("not_found");
      return refuse(404, "not_found");
    }
    const item = await loadItem(who.supabase, who.userId, id, left());
    if (!item) {
      log("not_found");
      return refuse(404, "not_found");
    }
    if ("code" in parsed) {
      log(parsed.code, item.id, item.kind);
      return refuse(400, parsed.code);
    }
    // correct_item writes the owner's values readable. Beside a sealed value
    // that would leave readable text next to sealed text (threat 217 in
    // USE-137's plan), so an item holding one is refused, before any key is
    // read or anything is opened, until USE-137 brings sealed corrections.
    // The page offers no edit on an item that can't be read.
    if (holdsSealedValue(item)) {
      log("sealed", item.id, item.kind);
      return refuse(500, "server_error");
    }

    const budget = left();
    const answer = budget > 0 ? await askDatabase(who.supabase, item.id, parsed.correction, budget) : null;
    if (answer === "not_found") {
      // Deleted by another request between the read and now: the same
      // answer as for any item that is not there.
      log("not_found");
      return refuse(404, "not_found");
    }
    if (answer === "invalid") {
      // The app and the database disagree about a rule: a bug, not the owner's doing.
      log("invalid_in_database", item.id, item.kind);
      return refuse(400, "invalid_correction");
    }
    if (answer !== "saved") {
      // Any word the function is not known to say is a fault, not an answer.
      log("server_error", item.id, item.kind);
      return refuse(500, "server_error");
    }

    // The item exactly as the page shows it, so the page draws what is
    // stored, opened as the page opens it.
    let shown: ItemDetail | null = null;
    try {
      const after = left();
      const stored = after > 0 ? await loadItem(who.supabase, who.userId, item.id, after) : null;
      if (stored) {
        const opened = await openItem(stored, readKeyOnce(who.supabase, who.userId), deps.log);
        shown = isUnreadable(opened) ? unreadableItemDetail(stored) : toItemDetail(opened, who.userId);
      }
    } catch {
      shown = null;
    }
    if (!shown) {
      // Saved, but not read back. The page reads the item itself and finds the change.
      log("saved_unread", item.id, item.kind);
      return refuse(500, "server_error");
    }
    log("saved", item.id, item.kind);
    // The picture's address is its image route, the same as before the change.
    // `owner` lets the page check, once more, that the reply is for the
    // account it is showing. It is the caller's own id and nothing else.
    return Response.json({ result: "saved", item: shown, owner: who.userId }, { status: 200, headers: NO_STORE });
  } catch {
    // The error is not logged: a database error can quote a row.
    log("server_error");
    return refuse(500, "server_error");
  }
}
