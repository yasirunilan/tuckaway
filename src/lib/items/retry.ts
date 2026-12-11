import { signedOutIfEnded } from "@/lib/auth/session-ended";
import { ContentKeyError, requireMainKey } from "@/lib/crypto";

import { isUuid } from "./cursor";
import { check, MESSAGES as ITEM_MESSAGES, NO_STORE, type ItemEditDeps, type Who } from "./detail-handlers";
import { BACKEND_TIMEOUT_MS } from "./list";
import { itemLogLine } from "./log";

// `POST /api/items/[id]/retry`, body `{}`: ask for one failed item of the
// signed-in user's to be read again. The decision is the database's: the
// function `retry_item` runs with the caller's own session, takes the item id
// and nothing else, and answers with one of seven fixed words. The service key
// is not used on this path.

/** What the page may be told. `queued` and `already_pending` both mean "it is waiting now". */
export type RetryResult = "queued" | "already_pending" | "ready";

const STARTED: readonly string[] = ["queued", "already_pending", "ready"] satisfies RetryResult[];

const MESSAGES = {
  ...ITEM_MESSAGES,
  // Fixed sentences that quote nothing. Never why an item failed (threat 30).
  not_retryable: "This item cannot be read again.",
  retry_limit: "This item has been tried as often as allowed for now.",
  // "Don't analyze new items" is on: nothing may be sent (USE-54). The page uses its own words.
  setting_on: "Trying again is paused while “Don't analyze new items” is on.",
  server_error: "The retry could not be started. Try again.",
} as const;

type Code = keyof typeof MESSAGES;

function refuse(status: number, code: Code): Response {
  return Response.json({ error: code, message: MESSAGES[code] }, { status, headers: NO_STORE });
}

/** The function's answer, or null when there was none that can be used. Never throws. */
async function askDatabase(supabase: Who["supabase"], id: string): Promise<string | null> {
  try {
    const { data, error } = await supabase.rpc("retry_item", { p_item_id: id }).abortSignal(AbortSignal.timeout(BACKEND_TIMEOUT_MS));
    // The error is dropped, not passed on: it can quote a row.
    if (error || typeof data !== "string") return null;
    return data;
  } catch {
    return null;
  }
}

export async function handleRetry(request: Request, id: unknown, deps: ItemEditDeps): Promise<Response> {
  return signedOutIfEnded(await retry(request, id, deps), deps.sessionEnded);
}

async function retry(request: Request, id: unknown, deps: ItemEditDeps): Promise<Response> {
  const started = deps.now();
  const log = (outcome: string, itemId?: string) => deps.log(itemLogLine({ event: "retry", itemId, outcome, ms: Math.max(0, deps.now() - started) }));
  try {
    // Session, origin, account, no query parameter, JSON, size, an empty object: in that order.
    const checked = await check(request, deps, "POST");
    if ("response" in checked) {
      log(checked.outcome);
      return checked.response;
    }
    if ("code" in checked) {
      log(checked.code);
      return refuse(checked.status, checked.code);
    }
    // An id that is not a lower-case UUID is not found without asking the
    // database. Nothing from the request is logged: the id is the caller's own text.
    if (!isUuid(id)) {
      log("not_found");
      return refuse(404, "not_found");
    }
    // With the main key refused the item could not be described, so nothing
    // is queued or counted (USE-137).
    requireMainKey();
    const answer = await askDatabase(checked.who.supabase, id);
    switch (answer) {
      case "not_found":
        // Another account's item, a deleted one and one that never existed:
        // the same answer, from the same single call.
        log("not_found");
        return refuse(404, "not_found");
      case "not_retryable":
      case "setting_on":
        log(answer, id);
        return refuse(409, answer);
      case "limit":
        log("retry_limit", id);
        return refuse(429, "retry_limit");
      default:
        break;
    }
    if (answer === null || !STARTED.includes(answer)) {
      // Any word the function is not known to say is a fault, not an answer.
      log("server_error");
      return refuse(500, "server_error");
    }
    log(answer, id);
    // `owner` lets the page check, once more, that the reply is for the
    // account it is showing. It is the caller's own id and nothing else.
    return Response.json({ result: answer, owner: checked.who.userId }, { status: 200, headers: NO_STORE });
  } catch (error) {
    // The error is not logged: a database error can quote a row.
    log(error instanceof ContentKeyError ? "content_key" : "server_error");
    return refuse(500, "server_error");
  }
}
