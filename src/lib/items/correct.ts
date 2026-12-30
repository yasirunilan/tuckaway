import { UNAUTHORIZED_BODY } from "@/lib/auth/routes";
import { sessionBusyResponse } from "@/lib/auth/session-busy";
import { signedOutIfEnded } from "@/lib/auth/session-ended";
import { AccountKeyError, ContentKeyError, sealList, sealText, type AccountKey, type SealedHex } from "@/lib/crypto";
import { sessionAccountKey } from "@/lib/keys/session";
import { headWords } from "@/lib/search/fingerprints";
import { TOKENIZER_VERSION } from "@/lib/search/words";
import { isWritePaceRefusal } from "@/lib/limits/write-pace";
import { namesBearerScheme } from "@/lib/tokens/format";

import { mergeOwnerTags, parseCorrection, type Correction } from "./corrections";
import { isUuid } from "./cursor";
import { contentStamps, loadItem, openItem, rowContent, toItemDetail, unreadableItemDetail, type ItemDetail, type ReadableItem, type StoredItem } from "./detail";
import { check, MESSAGES as ITEM_MESSAGES, NO_STORE, type ItemEditDeps, type Who } from "./detail-handlers";
import { BACKEND_TIMEOUT_MS } from "./list";
import { itemLogLine } from "./log";
import { isUnreadable } from "./sealed-read";

// `PATCH /api/items/[id]`, body `{ title?, tagsAdded?, tagsRemoved? }`: the
// signed-in owner corrects one item's title and tags (USE-50). The app reads
// what the owner changed before, applies the change, and stores the whole of
// it sealed with the account's own key (USE-137). Whose item it is, and
// whether it has changed since it was read, the database decides:
// `correct_item` runs with the caller's own session, takes no user, and
// answers with one of four fixed words. The service key is not used on this
// path, and nothing here is ever sent to an AI provider.
//
// Nothing the owner wrote is logged or quoted back: the log line holds the
// event, the outcome, the item's id and kind when it is the caller's, and the
// time (threat 164).

/**
 * The route's database calls (the item read, the key's read, the function,
 * and the read after it) share this budget, each still at most
 * `BACKEND_TIMEOUT_MS`, so the route's own work ends before the page stops
 * waiting at 15 seconds.
 */
export const CORRECT_BUDGET_MS = 10_000;

/** How often, in all, a save is tried while the item's content keeps changing under it. */
const SAVE_TRIES = 3;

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

/** `correct_item`'s arguments. Its three sealed values are the item's whole owner state: null is "not changed by the owner". */
type CorrectItemArgs = {
  p_item_id: string;
  p_owner_title_sealed: SealedHex<"item_content.owner_title"> | null;
  p_owner_tags_added_sealed: SealedHex<"item_content.owner_tags_added"> | null;
  p_owner_tags_removed_sealed: SealedHex<"item_content.owner_tags_removed"> | null;
  p_head_words: number[];
  p_words_version: number;
  p_expected_updated_at: string | null;
  p_expected_owner_changed_at: string | null;
};

/**
 * What to store for a correction of `stored`, which `item` is the opened form
 * of, or null when it would keep more added tags than an item may have.
 */
function correctedItem(key: AccountKey, stored: StoredItem, item: ReadableItem, change: Correction): CorrectItemArgs | null {
  const content = rowContent(item);
  const tags = mergeOwnerTags({ added: content?.owner_tags_added ?? null, removed: content?.owner_tags_removed ?? null }, change);
  if (!tags) return null;
  const title = change.title ?? content?.owner_title ?? null;
  const stamps = contentStamps(stored);
  // The words of what the page will show: for an item marked "don't
  // analyze", what the AI wrote is not shown, and `item` does not hold it.
  const shown = toItemDetail({ ...item, item_content: { title: null, summary: null, tags: null, extracted_text: null, ...content, owner_title: title, owner_tags_added: tags.added, owner_tags_removed: tags.removed } });
  return {
    p_item_id: stored.id,
    p_owner_title_sealed: title === null ? null : sealText(key, "item_content.owner_title", stored.id, title),
    p_owner_tags_added_sealed: tags.added === null ? null : sealList(key, "item_content.owner_tags_added", stored.id, tags.added),
    p_owner_tags_removed_sealed: tags.removed === null ? null : sealList(key, "item_content.owner_tags_removed", stored.id, tags.removed),
    p_head_words: headWords(key, { title: shown.title, summary: shown.summary, tags: shown.tags }),
    p_words_version: TOKENIZER_VERSION,
    p_expected_updated_at: stamps.updatedAt,
    p_expected_owner_changed_at: stamps.ownerChangedAt,
  };
}

/** The function's answer, `write_pace` when the account's large writes are over their pace (USE-398), or null when there was none that can be used. Never throws. */
async function askDatabase(supabase: Who["supabase"], args: CorrectItemArgs, timeoutMs: number): Promise<string | null> {
  try {
    const { data, error } = await supabase.rpc("correct_item", args).abortSignal(AbortSignal.timeout(timeoutMs));
    // The error is dropped, not passed on: it can quote a value.
    if (isWritePaceRefusal(error)) return "write_pace";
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
    let item = await loadItem(who.supabase, who.userId, id, left());
    if (!item) {
      log("not_found");
      return refuse(404, "not_found");
    }
    if ("code" in parsed) {
      log(parsed.code, item.id, item.kind);
      return refuse(400, parsed.code);
    }

    // The account's key, made now if it has none. One that is refused stops
    // the save before anything is written.
    const key = await sessionAccountKey(who.supabase, who.userId, { create: true, timeoutMs: left() });
    if (!key) throw new Error("no account key");
    let answer: string | null = "changed";
    for (let tries = 1; answer === "changed" && tries <= SAVE_TRIES; tries += 1) {
      // Another tab's correction, or a description, was stored since the
      // item was read: the change is made to what it holds now.
      if (tries > 1) item = await loadItem(who.supabase, who.userId, id, left());
      if (!item) {
        answer = "not_found";
        break;
      }
      const opened = await openItem(item, async () => key, deps.log);
      if (isUnreadable(opened)) {
        // The page offers no edit on an item that can't be read.
        log("unreadable", item.id, item.kind);
        return refuse(500, "server_error");
      }
      const args = correctedItem(key, item, opened, parsed.correction);
      if (!args) {
        log("too_many_tags", item.id, item.kind);
        return refuse(400, "invalid_correction");
      }
      const budget = left();
      answer = budget > 0 ? await askDatabase(who.supabase, args, budget) : null;
    }
    if (!item || answer === "not_found") {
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
    if (answer === "write_pace") {
      // Nothing was saved. The page keeps what was typed, and the same save works after a minute.
      log("write_pace", item.id, item.kind);
      return sessionBusyResponse();
    }
    if (answer !== "saved") {
      // Any other word the function is not known to say is a fault, not an answer.
      log(answer === "changed" ? "changed" : "server_error", item.id, item.kind);
      return refuse(500, "server_error");
    }

    // The item exactly as the page shows it, so the page draws what is
    // stored, opened as the page opens it.
    let shown: ItemDetail | null = null;
    try {
      const after = left();
      const stored = after > 0 ? await loadItem(who.supabase, who.userId, item.id, after) : null;
      if (stored) {
        const opened = await openItem(stored, async () => key, deps.log);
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
  } catch (error) {
    // The error is not logged: a database error can quote a row.
    log(error instanceof ContentKeyError ? "content_key" : error instanceof AccountKeyError ? "account_key" : "server_error");
    return refuse(500, "server_error");
  }
}
