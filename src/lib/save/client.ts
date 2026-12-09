import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { safeStorageUrl } from "@/lib/items/url";
import { isLimitRefusal, parseLimitRefusal, type LimitRefusal } from "@/lib/limits/limits";

// How the add box saves, from the browser. It goes through the same two
// endpoints as every other way of saving, so the checks live in one place and
// an image goes straight from the device to storage. Every request carries an
// item id chosen here, which makes a retry harmless: the endpoint answers a
// repeat with the first save.

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

/**
 * `skipAi` left out: the server follows the owner's "Don't analyze new items"
 * setting. `false` asks for analysis even with the setting on, so send it
 * only when the owner chose that for this item (see `wireSkipAi` in state.ts).
 */
export type TextSave = { id: string; skipAi?: boolean } & ({ kind: "link"; url: string } | { kind: "note"; note: string });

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
};

const CAPTURE_PATH = "/api/capture";
const UPLOAD_PATH = "/api/capture/upload";
const REQUEST_TIMEOUT_MS = 15_000;
// A phone on a slow connection sending a few hundred kilobytes.
const UPLOAD_TIMEOUT_MS = 90_000;

/**
 * `owner` is the account the page was drawn for. It goes with every request
 * to the app, so the server can refuse a save made from a page whose session
 * has since become another account's. Null while the page does not know yet.
 */
function post(fetcher: Fetcher, path: string, body: unknown, owner: string | null): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (owner) headers[PAGE_ACCOUNT_HEADER] = owner;
  return fetcher(path, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
}

/**
 * How a save ended. Each gets its own words on screen.
 * - `signed_out`: the session is gone.
 * - `account_changed`: the session now belongs to another account than the
 *   page was drawn for. Nothing was stored.
 * - `rejected`: the server or storage said no to this request, and the same
 *   request would get the same answer. A 409 `id_conflict` is one of these.
 * - `refused`: said no for now (a conflict, too many requests); trying again
 *   can work. A 429 that names one of the account's limits is not this: it
 *   comes back as `daily_limit` or `item_limit` (USE-102), or as
 *   `storage_full` (USE-101).
 * - `server`: the server or storage failed.
 * - `failed`: no usable answer arrived, so the connection is the likely cause.
 */
export type SaveOutcome = "saved" | "signed_out" | "account_changed" | "rejected" | "refused" | "server" | "failed";

/**
 * A save's outcome. Once saved, `skipAi` is whether the server stored the
 * item as "don't analyze", which may come from the owner's setting; null
 * when the reply did not say.
 */
export type SaveResult = { outcome: "saved"; skipAi: boolean | null } | { outcome: Exclude<SaveOutcome, "saved"> } | LimitRefusal;

/**
 * Why a save did not happen, as a screen keeps it: the outcome's name, or the
 * limit that was reached with its numbers (USE-102). A limit is never retried
 * by itself, and never called "refused for now".
 */
export type SaveFailure = Exclude<SaveOutcome, "saved"> | LimitRefusal;

export function failureOf(result: Exclude<SaveResult, { outcome: "saved" }>): SaveFailure {
  return isLimitRefusal(result) ? result : result.outcome;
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

async function storedSkipAi(response: Response): Promise<boolean | null> {
  try {
    const skipAi = ((await response.json()) as { skipAi?: unknown } | null)?.skipAi;
    return typeof skipAi === "boolean" ? skipAi : null;
  } catch {
    return null;
  }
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
  if (response.status === 201 || response.status === 200) return { outcome: "saved", skipAi: await storedSkipAi(response) };
  if (response.status === 429) return (await limitOf(response)) ?? { outcome: "refused" };
  return { outcome: refusalOf(response.status, response.status === 409 ? await errorCode(response) : undefined) };
}

/**
 * After storage refused an upload: whether it was the account's space.
 * Storage's own reply does not say so in words the app can rely on, so the
 * app is asked the same question again with the same id and size. A
 * `storage_full` answer is the reason (another upload took the room between
 * the link and the bytes); any other answer, a new link included, is dropped
 * and the upload's own failure stands. Nothing is uploaded again here.
 */
async function spaceRefusal(fetcher: Fetcher, reserve: Record<string, unknown>, owner: string | null): Promise<LimitRefusal | null> {
  try {
    const asked = await post(fetcher, UPLOAD_PATH, reserve, owner);
    if (asked.status !== 429) return null;
    const limit = await limitOf(asked);
    return limit?.outcome === "storage_full" ? limit : null;
  } catch {
    return null;
  }
}

/** `skipAi` goes in the body only when it was given. */
function withSkipAi(body: Record<string, unknown>, skipAi: boolean | undefined): Record<string, unknown> {
  return skipAi === undefined ? body : { ...body, skipAi };
}

/** Save a link or a note. Never throws. */
export async function saveText(fetcher: Fetcher, input: TextSave, owner: string | null = null): Promise<SaveResult> {
  try {
    const body = input.kind === "link" ? { kind: "link", id: input.id, url: input.url } : { kind: "note", id: input.id, note: input.note };
    return await resultOf(await post(fetcher, CAPTURE_PATH, withSkipAi(body, input.skipAi), owner));
  } catch {
    return { outcome: "failed" };
  }
}

/**
 * Save an image: reserve, upload straight to storage, confirm. `storageBase`
 * is the storage service this app is configured with; the upload link the
 * server hands back is used only if it points there, so the image bytes can
 * go nowhere else. Never throws.
 */
export async function saveImage(fetcher: Fetcher, input: ImageSave, storageBase: string, owner: string | null = null): Promise<SaveResult> {
  try {
    const reserve = { id: input.id, contentType: input.contentType, size: input.blob.size };
    const reserved = await post(fetcher, UPLOAD_PATH, reserve, owner);
    if (reserved.status === 200) {
      const reply = (await reserved.json()) as { upload?: { url?: unknown; method?: unknown } } | null;
      const target = safeStorageUrl(reply?.upload?.url, storageBase);
      if (!target || reply?.upload?.method !== "PUT") return { outcome: "failed" };
      // To storage, which is another host: the account header is not sent there.
      const uploaded = await fetcher(target, {
        method: "PUT",
        headers: { "content-type": input.contentType },
        body: input.blob,
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
      // Storage's own 401 says nothing about the app's session.
      // A link that storage no longer honours is replaced by the next try.
      if (uploaded.status === 401 || uploaded.status === 403) return { outcome: "refused" };
      if (!uploaded.ok) return (await spaceRefusal(fetcher, reserve, owner)) ?? { outcome: refusalOf(uploaded.status, undefined) };
    } else {
      // The account's space for images (USE-101): never retried by itself.
      if (reserved.status === 429) {
        const limit = await limitOf(reserved);
        if (limit) return limit;
      }
      // 409 with `upload_exists`: an earlier try already uploaded the file and
      // only the last step was lost. Anything else is the end of this attempt.
      const code = reserved.status === 409 ? await errorCode(reserved) : undefined;
      if (code !== "upload_exists") return { outcome: refusalOf(reserved.status, code) };
    }

    const base = { kind: "image", id: input.id, contentType: input.contentType };
    const confirm = input.importId === undefined ? withSkipAi(base, input.skipAi) : { ...base, importId: input.importId };
    if (input.note.trim() !== "") confirm.note = input.note;
    return await resultOf(await post(fetcher, CAPTURE_PATH, confirm, owner));
  } catch {
    return { outcome: "failed" };
  }
}
