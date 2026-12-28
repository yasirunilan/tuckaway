import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { readSessionBusy } from "@/lib/auth/session-busy";
import { parseDataBudgetReply } from "@/lib/limits/data-budget";
import { readSlowDown, type SlowDown } from "@/lib/limits/slow-down";

import { isCursorTime, isUuid } from "./cursor";
import { showsCorrection, type Correction } from "./corrections";
import type { ItemDetail } from "./detail";
import { imageRoute, safeImageRoute } from "./image-url";
import { toReadFailure } from "./read-failure";

// What the item page asks for after it has loaded, from the browser. Every
// request names the account the page was drawn for, and every reply is checked
// field by field, and for that same account, before anything in it is used.

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

const KINDS = ["link", "image", "note"];
const STATUSES = ["pending", "ready", "failed"];
const TIMEOUT_MS = 15_000;

/**
 * Why a request gave nothing to show.
 * - `signed_out`: the session is gone.
 * - `account_changed`: the session now belongs to another account than the
 *   page was drawn for. Nothing from the reply is kept.
 * - `not_found`: there is no such item for this account (any more).
 * - `session_busy`: Tuckaway is busy (USE-162, USE-226). The proxy answered
 *   before any of the app ran, so nothing was read, written or sent.
 * - `failed`: no usable answer.
 */
export type Refusal = "signed_out" | "account_changed" | "not_found" | "session_busy" | "failed";

const REFUSALS: readonly string[] = ["signed_out", "account_changed", "not_found", "session_busy", "failed"];

/**
 * The item page's data turned away for the account's request limits
 * (USE-116): the item, its whole text, or its picture.
 */
export type Slowed = { slowDown: SlowDown };

/** True when a result is a request turned away for the account's request limits. */
export function isSlowed(result: unknown): result is Slowed {
  return typeof result === "object" && result !== null && "slowDown" in result;
}

/**
 * The picture was refused because the account's image allowance for its
 * billing cycle is reached (USE-166): the image route's 429 `data_budget`.
 * `resetsAt` is when images load again. Not a request limit: no "today's
 * limit" words go with it.
 */
export type OverAllowance = { allowanceResetsAt: string };

/** True when a result is a picture refused for the account's image allowance. */
export function isOverAllowance(result: unknown): result is OverAllowance {
  return typeof result === "object" && result !== null && "allowanceResetsAt" in result;
}

/** True when a result is one of the fixed refusals and not the thing asked for. */
export function isRefusal(result: unknown): result is Refusal {
  return typeof result === "string" && REFUSALS.includes(result);
}

const textOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";

/** The item in a reply, or null if any field is not what the page draws. */
export function toDetail(value: unknown): ItemDetail | null {
  if (value === null || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (!isUuid(item.id) || !isCursorTime(item.createdAt) || typeof item.skipAi !== "boolean") return null;
  if (typeof item.kind !== "string" || !KINDS.includes(item.kind)) return null;
  if (typeof item.status !== "string" || !STATUSES.includes(item.status)) return null;
  if (typeof item.titleChanged !== "boolean" || typeof item.tagsChanged !== "boolean") return null;
  if (!textOrNull(item.title) || !textOrNull(item.url) || !textOrNull(item.finalUrl) || !textOrNull(item.note) || !textOrNull(item.summary) || !textOrNull(item.tokenLabel)) return null;
  if (!Array.isArray(item.tags) || !item.tags.every((tag) => typeof tag === "string")) return null;
  // A server before USE-209 sends none: the page then shows the address.
  const sharedTitle = item.sharedTitle === undefined ? null : item.sharedTitle;
  if (!textOrNull(sharedTitle)) return null;

  let text: ItemDetail["text"] = null;
  if (item.text !== null) {
    const given = item.text as { start?: unknown; more?: unknown } | undefined;
    if (typeof given !== "object" || typeof given.start !== "string" || typeof given.more !== "boolean") return null;
    text = { start: given.start, more: given.more };
  }
  let image: ItemDetail["image"] = null;
  if (item.image !== null) {
    if (typeof item.image !== "object") return null;
    const given = item.image as { url?: unknown; small?: unknown };
    // A picture is loaded only from its own item's image route. Whether it
    // has a small copy (USE-115) is kept only when the reply says it plainly.
    image = { url: safeImageRoute(given.url, item.id), ...(typeof given.small === "boolean" ? { small: given.small } : {}) };
  }
  // Never a reason to turn the reply away (USE-207): a value this page does
  // not know, or none at all from a server before USE-207, shows the general
  // words and Try again, and the database still decides whether a try is made.
  const readFailure = toReadFailure(item.readFailure);
  if (item.unreadable === true) {
    // An item whose content can't be read (USE-136) keeps nothing of its
    // content, nor the token's label, whatever else the reply holds: the page
    // shows the fixed state.
    return {
      id: item.id,
      kind: item.kind as ItemDetail["kind"],
      status: item.status as ItemDetail["status"],
      readFailure,
      createdAt: item.createdAt,
      skipAi: item.skipAi,
      title: null,
      sharedTitle: null,
      titleChanged: false,
      tagsChanged: false,
      url: null,
      finalUrl: null,
      note: null,
      summary: null,
      tags: [],
      text: null,
      tokenLabel: null,
      image: null,
      unreadable: true,
    };
  }
  return {
    id: item.id,
    kind: item.kind as ItemDetail["kind"],
    status: item.status as ItemDetail["status"],
    readFailure,
    createdAt: item.createdAt,
    skipAi: item.skipAi,
    title: item.title,
    sharedTitle: item.kind === "link" ? sharedTitle : null,
    titleChanged: item.titleChanged,
    tagsChanged: item.tagsChanged,
    url: item.url,
    finalUrl: item.finalUrl,
    note: item.note,
    summary: item.summary,
    tags: item.tags as string[],
    text,
    tokenLabel: item.tokenLabel,
    image,
    unreadable: false,
  };
}

/**
 * Why a retry did not start, beyond the refusals every item request can get.
 * `setting_on`: "Don't analyze new items" is on, so nothing is sent (USE-54).
 */
export type RetryRefusal = "not_retryable" | "retry_limit" | "setting_on";

type Reply<Own extends string> = { body: Record<string, unknown> } | Slowed | Refusal | Own;

/**
 * One request to an item endpoint. Never throws. `id` goes into the address
 * only as a checked UUID. `own` are the endpoint's own refusal codes the
 * caller wants told apart; any other refusal is `failed`.
 */
async function ask<Own extends string = never>(
  fetcher: Fetcher,
  method: "GET" | "POST" | "DELETE" | "PATCH",
  id: string,
  suffix: "" | "/text" | "/retry" | "/analyze",
  owner: string,
  own: readonly Own[] = [],
  payload = "{}",
): Promise<Reply<Own>> {
  if (!isUuid(id)) return "not_found";
  try {
    const headers: Record<string, string> = { accept: "application/json", [PAGE_ACCOUNT_HEADER]: owner };
    if (method !== "GET") headers["content-type"] = "application/json";
    const response = await fetcher(`/api/items/${id}${suffix}`, {
      method,
      headers,
      body: method !== "GET" ? payload : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401) return "signed_out";
    if (response.status === 404) return "not_found";
    const slowDown = await readSlowDown(response, Date.now());
    if (slowDown) return { slowDown };
    if (await readSessionBusy(response)) return "session_busy";
    if (response.status === 409 || response.status === 429) {
      const refusal = (await response.json().catch(() => null)) as { error?: unknown } | null;
      if (response.status === 409 && refusal?.error === "account_changed") return "account_changed";
      return own.find((code) => code === refusal?.error) ?? own.find((code) => code === "refused") ?? "failed";
    }
    // Any other refusal, told apart only where the caller asks for it.
    if (response.status >= 400 && response.status <= 499) return own.find((code) => code === "refused") ?? "failed";
    // Told apart from "no usable answer" only where the caller asks for it.
    if (response.status >= 500 && response.status <= 599) return own.find((code) => code === "server_error") ?? "failed";
    if (response.status !== 200) return "failed";
    const body = (await response.json()) as Record<string, unknown> | null;
    if (body === null || typeof body !== "object") return "failed";
    // A reply for anyone but this page's account is not looked at, let alone drawn.
    if (body.owner !== owner) return "account_changed";
    return { body };
  } catch {
    return "failed";
  }
}

/** The item again, for "Check now". */
export async function fetchItem(fetcher: Fetcher, id: string, owner: string): Promise<ItemDetail | Refusal | Slowed> {
  const reply = await ask(fetcher, "GET", id, "", owner);
  if (typeof reply === "string" || isSlowed(reply)) return reply;
  const item = toDetail(reply.body.item);
  // An item other than the one asked for is not this page's to draw.
  return item && item.id === id ? item : "failed";
}

/** The whole read text, for "Show all". */
export async function fetchText(fetcher: Fetcher, id: string, owner: string): Promise<{ text: string } | Refusal | Slowed> {
  const reply = await ask(fetcher, "GET", id, "/text", owner);
  if (typeof reply === "string" || isSlowed(reply)) return reply;
  return typeof reply.body.text === "string" ? { text: reply.body.text } : "failed";
}

/** The types the image route sends, read from its reply: it types a picture by its bytes. */
const PICTURE_TYPES = ["image/jpeg", "image/png", "image/webp"];

/**
 * The item's picture, asked for once after an `<img>` failed (its error
 * event carries no reason). One request to the image route that names the
 * page's account. `{ picture }`: the route served it now, and its bytes are
 * kept, so the page shows them from a `blob:` address instead of asking the
 * route a second time (USE-130: each request is counted in image units).
 * `unreadable`: the picture's file won't open with the account's key
 * (USE-140), so the item is one that can't be read (USE-136).
 * `{ allowanceResetsAt }`: the account's image allowance is reached
 * (USE-166), until then. Anything else says why it is not shown.
 */
export async function checkImage(fetcher: Fetcher, id: string, owner: string): Promise<{ picture: Blob } | "unreadable" | Refusal | Slowed | OverAllowance> {
  if (!isUuid(id)) return "not_found";
  try {
    const response = await fetcher(imageRoute(id), {
      method: "GET",
      headers: { [PAGE_ACCOUNT_HEADER]: owner },
      // A copy from the browser's cache would say nothing about now.
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 200) {
      const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (!PICTURE_TYPES.includes(type)) {
        await response.body?.cancel().catch(() => {});
        return "failed";
      }
      const picture = await response.blob();
      return picture.size > 0 ? { picture: new Blob([picture], { type }) } : "failed";
    }
    if (response.status === 401) return "signed_out";
    if (response.status === 404) {
      const refusal = (await response.json().catch(() => null)) as { error?: unknown } | null;
      return refusal?.error === "unreadable" ? "unreadable" : "not_found";
    }
    const slowDown = await readSlowDown(response, Date.now());
    if (slowDown) return { slowDown };
    if (await readSessionBusy(response)) return "session_busy";
    if (response.status === 429) {
      const allowance = parseDataBudgetReply(await response.json().catch(() => null));
      return allowance ? { allowanceResetsAt: allowance.resetsAt } : "failed";
    }
    if (response.status === 409) {
      const refusal = (await response.json().catch(() => null)) as { error?: unknown } | null;
      return refusal?.error === "account_changed" ? "account_changed" : "failed";
    }
    return "failed";
  } catch {
    return "failed";
  }
}

const RETRY_RESULTS = ["queued", "already_pending", "ready"] as const;

/**
 * Ask for a failed item to be read again. `waiting`: a retry started, or one
 * was waiting already. `ready`: the item turned out to be ready.
 */
export async function retryItem(fetcher: Fetcher, id: string, owner: string): Promise<"waiting" | "ready" | Refusal | RetryRefusal> {
  const reply = await ask<RetryRefusal>(fetcher, "POST", id, "/retry", owner, ["not_retryable", "retry_limit", "setting_on"]);
  if (typeof reply === "string") return reply;
  // Retry has its own limits and is not counted with the item's data (USE-116).
  if (isSlowed(reply)) return "failed";
  const result = RETRY_RESULTS.find((word) => word === reply.body.result);
  if (!result) return "failed";
  return result === "ready" ? "ready" : "waiting";
}

/**
 * Why "Analyze this" did not start, beyond the refusals every item request
 * can get (USE-61). Nothing was written or sent for any of them.
 * - `setting_on`: "Don't analyze new items" is on.
 * - `busy`: a read of this item is still finishing.
 * - `analyze_limit`: the item's or the account's limit, shared with "Try again".
 */
export type AnalyzeRefusal = "setting_on" | "busy" | "analyze_limit";

const ANALYZE_RESULTS = ["queued", "already_pending", "ready", "failed"] as const;

/**
 * Ask for an item that was not analyzed to be analyzed. `waiting`: it was
 * queued, or was waiting already. `changed`: it is no longer a ready item
 * marked "don't analyze" (analyzed, or failed), so the page reads it again.
 * `failed` is no usable answer, a server error included: the page reads the
 * item before it says anything.
 */
export async function analyzeItem(fetcher: Fetcher, id: string, owner: string): Promise<"waiting" | "changed" | Refusal | AnalyzeRefusal> {
  const reply = await ask<AnalyzeRefusal>(fetcher, "POST", id, "/analyze", owner, ["setting_on", "busy", "analyze_limit"]);
  if (typeof reply === "string") return reply;
  if (isSlowed(reply)) return "failed";
  const result = ANALYZE_RESULTS.find((word) => word === reply.body.result);
  if (!result) return "failed";
  return result === "queued" || result === "already_pending" ? "waiting" : "changed";
}

/**
 * Delete the item. `deleted` also covers `not_found`: an item already gone,
 * from another tab or device, is what the owner asked for. That reading is
 * safe only because the request names the page's account, so "not found"
 * never stands for an item that another account's session cannot see.
 * `server_error`: the server answered and the item is still saved.
 * `failed`: no usable answer.
 */
export async function deleteItem(fetcher: Fetcher, id: string, owner: string): Promise<"deleted" | "server_error" | Exclude<Refusal, "not_found">> {
  const reply = await ask<"server_error">(fetcher, "DELETE", id, "", owner, ["server_error"]);
  if (reply === "not_found") return "deleted";
  if (typeof reply === "string") return reply;
  if (isSlowed(reply)) return "failed";
  return reply.body.result === "deleted" ? "deleted" : "failed";
}

/**
 * How a save of the title and tags ended (USE-50).
 * - `saved`: stored, with the item as stored: from the reply, or from the
 *   read after a lost answer that found the change already there.
 * - `refused`: the server would not store it (a 4xx other than the refusals
 *   every request can get). `item` is the item read again behind the sheet,
 *   or null when that read gave nothing.
 * - `failed` (no usable answer) and `server_error` (a 5xx): the read after
 *   it did not find the change. `item` is what that read brought, or null.
 */
export type CorrectionResult =
  | { result: "saved"; item: ItemDetail }
  | { result: "refused" | "failed" | "server_error"; item: ItemDetail | null }
  | { result: "signed_out" | "account_changed" | "not_found" | "session_busy" };

/**
 * Save the owner's title and tags. The page reads the item once after a
 * server error or no usable answer, so a save that worked is reported as
 * saved, and once after a refusal, so the next opening starts from what is
 * stored. Never throws.
 */
export async function correctItem(fetcher: Fetcher, id: string, owner: string, change: Correction): Promise<CorrectionResult> {
  const reply = await ask<"refused" | "server_error">(fetcher, "PATCH", id, "", owner, ["refused", "server_error"], JSON.stringify(change));
  // Busy is answered before anything runs, so nothing was stored, and the read after it would only meet busy again.
  if (reply === "signed_out" || reply === "account_changed" || reply === "not_found" || reply === "session_busy") return { result: reply };
  if (typeof reply !== "string" && !isSlowed(reply)) {
    const item = toDetail(reply.body.item);
    if (reply.body.result === "saved" && item && item.id === id) return { result: "saved", item };
  }
  const outcome = typeof reply === "string" ? reply : "failed";
  const fresh = await fetchItem(fetcher, id, owner);
  // The read's own refusal is never shown: the next save meets the same and shows it.
  const item = isRefusal(fresh) || isSlowed(fresh) ? null : fresh;
  if (outcome !== "refused" && item && showsCorrection(item, change)) return { result: "saved", item };
  return { result: outcome, item };
}
