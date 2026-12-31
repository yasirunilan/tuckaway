import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { readSessionBusy } from "@/lib/auth/session-busy";
import { IMPORT_REQUEST_HEADER } from "@/lib/capture/import-request";
import { isLimitRefusal, parseLimitRefusal, type LimitRefusal } from "@/lib/limits/limits";
import { readSlowDown, type SlowDown } from "@/lib/limits/slow-down";

import type { SmallCopy } from "./shrink";

// How the add box saves, from the browser. It goes through the same two
// endpoints as every other way of saving, so the checks live in one place. An
// image's bytes go to the app's own upload endpoint, which stores them; the
// app signs no upload links (USE-101). Every request carries an item id
// chosen here, which makes a retry harmless: the endpoint answers a repeat
// with the first save. Once an image is saved, its small copy for the home
// list goes to the item's own endpoint (USE-115).

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

/**
 * `skipAi` left out: the server follows the owner's "Don't analyze new items"
 * setting. `false` asks for analysis even with the setting on, so send it
 * only when the owner chose that for this item (see `wireSkipAi` in state.ts).
 */
/** `sharedTitle`: the title a sharing app sent with the link (USE-209), from the share page only. */
export type TextSave = { id: string; skipAi?: boolean } & ({ kind: "link"; url: string; sharedTitle?: string } | { kind: "note"; note: string });

export type ImageSave = {
  id: string;
  blob: Blob;
  contentType: "image/webp" | "image/jpeg";
  /** Blank means no note. */
  note: string;
  skipAi?: boolean;
  /**
   * The import the image comes in with (USE-24), named in the confirm only.
   * The import holds the batch's "don't analyze", so `skipAi` is then not sent.
   */
  importId?: string;
  /**
   * The small copy the list shows (USE-115), drawn from the same decode.
   * Sent only once the image is saved; null or left out sends none.
   */
  small?: SmallCopy | null;
};

const CAPTURE_PATH = "/api/capture";
const UPLOAD_PATH = "/api/capture/upload";
const smallImagePath = (id: string) => `/api/items/${encodeURIComponent(id)}/small-image`;
const REQUEST_TIMEOUT_MS = 15_000;
// A phone on a slow connection sending a few hundred kilobytes.
const UPLOAD_TIMEOUT_MS = 90_000;
/**
 * Browsers refuse a `keepalive` request once the bodies of all those in
 * flight from the page pass 64 KiB. A longest note can take about twice
 * that as JSON, so a body this size or over goes without.
 */
export const KEEPALIVE_BODY_LIMIT = 60 * 1024;

export type TextSendOptions = {
  /**
   * Let the save finish if the page closes while it is on its way (USE-172).
   * For a save sent from a page only: never from the share worker, which
   * outlives the page anyway. It applies only to a body under
   * `KEEPALIVE_BODY_LIMIT`, and a request the browser refuses is sent again
   * at once without it. The server checks it like any other save.
   */
  keepalive?: boolean;
};

/**
 * `owner` is the account the page was drawn for. It goes with every request
 * to the app, so the server can refuse a save made from a page whose session
 * has since become another account's. Null while the page does not know yet.
 * `extra`: more headers, such as the import's mark. `options`: see `TextSendOptions`.
 */
async function post(
  fetcher: Fetcher,
  path: string,
  body: unknown,
  owner: string | null,
  extra: Record<string, string> = {},
  options: TextSendOptions = {},
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json", ...extra };
  if (owner) headers[PAGE_ACCOUNT_HEADER] = owner;
  const json = JSON.stringify(body);
  const send = (keepalive: boolean) =>
    fetcher(path, { method: "POST", headers, body: json, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...(keepalive ? { keepalive: true } : {}) });
  if (!options.keepalive || new TextEncoder().encode(json).length >= KEEPALIVE_BODY_LIMIT) return send(false);
  try {
    return await send(true);
  } catch (error) {
    // A browser that refuses a keepalive request, for its size or because
    // others in flight use up the allowance, fails it as a network error. So
    // does a connection that dropped, and then the second try fails the same
    // way. A timeout is not one of these: the request may have arrived. The
    // same id makes the second try harmless either way.
    if (!(error instanceof TypeError)) throw error;
    return send(false);
  }
}

/**
 * How a save ended. Each gets its own words on screen.
 * - `signed_out`: the session is gone.
 * - `account_changed`: the session now belongs to another account than the
 *   page was drawn for. Nothing was stored.
 * - `rejected`: the server or storage said no to this request, and the same
 *   request would get the same answer. A 409 `id_conflict` is one of these.
 * - `refused`: said no for now (a conflict); trying again can work. A 429
 *   that names one of the account's limits is not this: it comes back as
 *   `daily_limit` or `item_limit` (USE-102), as `storage_full` (USE-101), as
 *   `import_cap` for an import's save (USE-189), or as `slow_down` with its
 *   wait (USE-116).
 * - `server`: the server or storage failed.
 * - `failed`: no usable answer arrived, so the connection is the likely cause.
 */
export type SaveOutcome = "saved" | "signed_out" | "account_changed" | "rejected" | "refused" | "server" | "failed";

/**
 * A save's outcome. Once saved, `skipAi` is whether the server stored the
 * item as "don't analyze", which may come from the owner's setting; null
 * when the reply did not say. `imageWaitsUntil`, for an image to be read
 * while the account's image allowance is reached (USE-166): when it will be
 * read, as an ISO time. Left out otherwise, and when the reply's is not a time.
 */
/**
 * Too many requests from the account for now, or for today (USE-116). The
 * import and the share page wait a minute's and carry on; the add sheet asks
 * the person to try again. Nothing waits for the day's.
 */
export type SlowRefusal = { outcome: "slow_down"; slowDown: SlowDown };

/**
 * Tuckaway is busy (USE-162): the session could not be refreshed, and is kept.
 * Nothing was stored. The add sheet keeps the draft for the person to press
 * Save again; the share page and the import wait `retryAfter` seconds and
 * send the same save again. Never "signed out", and never "server".
 */
export type BusyRefusal = { outcome: "session_busy"; retryAfter: number };

export type Saved = { outcome: "saved"; skipAi: boolean | null; imageWaitsUntil?: string };

export type SaveResult = Saved | { outcome: Exclude<SaveOutcome, "saved"> } | LimitRefusal | SlowRefusal | BusyRefusal;

/**
 * Why a save did not happen, as a screen keeps it: the outcome's name, or the
 * limit that was reached with its numbers (USE-102). A limit is never retried
 * by itself, and never called "refused for now".
 */
export type SaveFailure = Exclude<SaveOutcome, "saved"> | LimitRefusal | SlowRefusal | BusyRefusal;

export function failureOf(result: Exclude<SaveResult, { outcome: "saved" }>): SaveFailure {
  return isLimitRefusal(result) || result.outcome === "slow_down" || result.outcome === "session_busy" ? result : result.outcome;
}

/** The busy answer (USE-162), or null for any other reply: a plain 503 stays "server". */
async function busyOf(response: Response): Promise<BusyRefusal | null> {
  const busy = await readSessionBusy(response);
  return busy ? { outcome: "session_busy", retryAfter: busy.retryAfter } : null;
}

/** A 429 for the account's request limits, or null for any other reply. */
async function slowedOf(response: Response): Promise<SlowRefusal | null> {
  const slowDown = await readSlowDown(response, Date.now());
  return slowDown ? { outcome: "slow_down", slowDown } : null;
}

function refusalOf(status: number, code: unknown): Exclude<SaveOutcome, "saved"> {
  if (status === 401) return "signed_out";
  if (status === 409) {
    if (code === "account_changed") return "account_changed";
    // The id is taken. An unchanged retry sends the same id, so another try
    // would be refused the same way.
    return code === "id_conflict" ? "rejected" : "refused";
  }
  if (status === 429) return "refused";
  if (status >= 400 && status < 500) return "rejected";
  return status >= 500 && status < 600 ? "server" : "failed";
}

async function errorCode(response: Response): Promise<unknown> {
  try {
    return ((await response.json()) as { error?: unknown } | null)?.error;
  } catch {
    return undefined;
  }
}

/** What a save's reply says was stored, read field by field. */
async function savedOf(response: Response): Promise<Saved> {
  // A reply that is not JSON says nothing more than "saved".
  const body = (await response.json().catch(() => null)) as { skipAi?: unknown; imageWaitsUntil?: unknown } | null;
  const skipAi = typeof body?.skipAi === "boolean" ? body.skipAi : null;
  const waits = body?.imageWaitsUntil;
  const at = typeof waits === "string" ? Date.parse(waits) : Number.NaN;
  return Number.isFinite(at) ? { outcome: "saved", skipAi, imageWaitsUntil: new Date(at).toISOString() } : { outcome: "saved", skipAi };
}

/** A 429 that is one of the account's limits (USE-102), or null for any other. */
async function limitOf(response: Response): Promise<LimitRefusal | null> {
  try {
    return parseLimitRefusal(await response.json(), Date.now());
  } catch {
    return null;
  }
}

/** What the app's reply means. 201 is a new item and 200 a repeat of one already saved. */
async function resultOf(response: Response): Promise<SaveResult> {
  if (response.status === 201 || response.status === 200) return savedOf(response);
  if (response.status === 429) return (await slowedOf(response)) ?? (await limitOf(response)) ?? { outcome: "refused" };
  const busy = await busyOf(response);
  if (busy) return busy;
  return { outcome: refusalOf(response.status, response.status === 409 ? await errorCode(response) : undefined) };
}


/** `skipAi` goes in the body only when it was given. */
function withSkipAi(body: Record<string, unknown>, skipAi: boolean | undefined): Record<string, unknown> {
  return skipAi === undefined ? body : { ...body, skipAi };
}

/** Save a link or a note. Never throws. */
export async function saveText(fetcher: Fetcher, input: TextSave, owner: string | null = null, options: TextSendOptions = {}): Promise<SaveResult> {
  try {
    const body =
      input.kind === "link"
        ? { kind: "link", id: input.id, url: input.url, ...(input.sharedTitle !== undefined ? { sharedTitle: input.sharedTitle } : {}) }
        : { kind: "note", id: input.id, note: input.note };
    return await resultOf(await post(fetcher, CAPTURE_PATH, withSkipAi(body, input.skipAi), owner, {}, options));
  } catch {
    return { outcome: "failed" };
  }
}

/**
 * Send an item's small copy to the app (USE-115), with the page's account,
 * and wait for the answer for at most 15 seconds, reading it included. Every
 * answer is ignored: an image without a small copy shows its placeholder in
 * the list, and its item page sends one later. Never throws.
 */
export async function sendSmallCopy(fetcher: Fetcher, id: string, copy: SmallCopy, owner: string | null): Promise<void> {
  try {
    const headers: Record<string, string> = { "content-type": copy.contentType };
    if (owner) headers[PAGE_ACCOUNT_HEADER] = owner;
    const response = await fetcher(smallImagePath(id), { method: "POST", headers, body: copy.blob, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    // Read, though nothing in it is used: until then the browser counts the request as open (USE-426).
    await response.arrayBuffer();
  } catch {
    // Nothing to show: the list keeps its placeholder.
  }
}

/**
 * Save an image: send its bytes to the app, which stores them, then confirm.
 * Both requests go to the app only (USE-101). An imported image's two
 * requests carry the import's mark, so they are counted against the import's
 * part of each minute and other saves keep room (USE-194). Once it is saved,
 * its small copy is sent and waited for, so a screen that closes on "Saved"
 * does not cut it off; it never changes the result. That third request has no
 * mark: its route counts it as a request for the item, not as a save. Never
 * throws.
 */
export async function saveImage(fetcher: Fetcher, input: ImageSave, owner: string | null = null): Promise<SaveResult> {
  try {
    const mark: Record<string, string> = input.importId === undefined ? {} : { [IMPORT_REQUEST_HEADER]: "1" };
    const headers: Record<string, string> = { "content-type": input.contentType, ...mark };
    if (owner) headers[PAGE_ACCOUNT_HEADER] = owner;
    const uploaded = await fetcher(`${UPLOAD_PATH}?id=${encodeURIComponent(input.id)}`, {
      method: "POST",
      headers,
      body: input.blob,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    if (uploaded.status !== 201 && uploaded.status !== 200) {
      // The account's space for images (USE-101): never retried by itself.
      // Too many requests (USE-116): the caller decides whether to wait.
      if (uploaded.status === 429) {
        const limit = (await slowedOf(uploaded)) ?? (await limitOf(uploaded));
        if (limit) return limit;
      }
      // Tuckaway is busy (USE-162): nothing was stored, and the same upload can be sent again.
      const busy = await busyOf(uploaded);
      if (busy) return busy;
      // 409 with `upload_exists`: an earlier try already stored the file and
      // only the last step was lost. Anything else is the end of this attempt.
      const code = uploaded.status === 409 ? await errorCode(uploaded) : undefined;
      if (code !== "upload_exists") return { outcome: refusalOf(uploaded.status, code) };
    } else {
      // Nothing in this answer is used. It is read so that the browser counts the request as over (USE-426); the save doesn't wait for it.
      void uploaded.arrayBuffer().catch(() => {});
    }

    const base = { kind: "image", id: input.id, contentType: input.contentType };
    const confirm = input.importId === undefined ? withSkipAi(base, input.skipAi) : { ...base, importId: input.importId };
    if (input.note.trim() !== "") confirm.note = input.note;
    const result = await resultOf(await post(fetcher, CAPTURE_PATH, confirm, owner, mark));
    if (result.outcome === "saved" && input.small) await sendSmallCopy(fetcher, input.id, input.small, owner);
    return result;
  } catch {
    return { outcome: "failed" };
  }
}
