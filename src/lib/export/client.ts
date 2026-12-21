import { z } from "zod";

import { PAGE_ACCOUNT_HEADER } from "@/lib/auth/page-account";
import { readSessionBusy, type SessionBusy } from "@/lib/auth/session-busy";
import { SEALED_FILE_OVERHEAD } from "@/lib/capture/file-size";
import { sessionVerdict, type SessionVerdict } from "@/lib/auth/session-watch";
import { sniffImage, type Sniffed } from "@/lib/images/sniff";
import { isUuid } from "@/lib/items/cursor";
import { imageRoute } from "@/lib/items/image-url";
import { parseDataBudget, parseDataBudgetReply, type DataBudget } from "@/lib/limits/data-budget";
import { readSlowDown, type SlowDown } from "@/lib/limits/slow-down";
import { cleanStoredImage, WEBP_PADDING } from "@/lib/worker/enrichers/image-bytes";

import type { DayCount } from "./allowance";
import { exportRowReply, type ExportRow } from "./record";
import { crc32 } from "./zip";

// The export page's calls (USE-46), all to the app: three for the export,
// and one per image through the image route (USE-130). Each call that is
// not an image names the account the page was drawn for, and every such reply
// must name it back as `owner`: a reply for another account stops the whole
// export (threat 119). An image is read with the session itself, so it is
// always the session's own. Nothing is kept in any browser store.

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

/** Why a call did not give an answer. `network`: no answer at all, so the connection may be gone. */
export type CallError = "signed_out" | "account_changed" | "too_large" | "server" | "network";

/**
 * `slow_down`: turned away for the account's request limits (USE-116), with how long to wait.
 * `session_busy`: Tuckaway is busy (USE-162); the same call can be sent again after `retryAfter` seconds.
 */
export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; error: CallError }
  | { ok: false; error: "slow_down"; slowDown: SlowDown }
  | { ok: false; error: "session_busy"; retryAfter: number };

const TIMEOUT_MS = 30_000;

const uuid = z.string().refine(isUuid);
const dayCount = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), images: z.number().int().nonnegative() });

const planReply = z.object({
  asOf: z.string(),
  items: z.number().int().nonnegative(),
  images: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  missingIds: z.array(uuid),
  parts: z
    .array(z.object({ number: z.number().int().positive(), bytes: z.number().int().nonnegative(), images: z.array(z.object({ id: uuid, bytes: z.number().int().nonnegative() })) }))
    .min(1),
  imageAllowance: z.object({
    left: z.number().int().nonnegative(),
    fullExportFrom: z.string().nullable(),
    cap: z.number().int().nonnegative(),
    today: z.string(),
    week: z.array(dayCount),
  }),
  // The account's image allowance (USE-166), or null when it could not be
  // read: the page then says nothing about it.
  dataBudget: z.unknown().optional().transform((value) => parseDataBudget(value)),
  owner: z.string(),
});

/** `dataBudget`: the account's image allowance (USE-166), absent or null when it is not known. */
export type ExportPlan = Omit<z.infer<typeof planReply>, "owner" | "dataBudget"> & { dataBudget?: DataBudget | null };

const itemsReply = z.object({ items: z.array(exportRowReply), nextCursor: z.string().nullable(), owner: z.string() });
// Each link must be its own item's image route: a reply naming anything else is not used.
const linksReply = z.object({ links: z.array(z.object({ id: uuid, link: z.string() }).refine((entry) => entry.link === imageRoute(entry.id))), owner: z.string() });
const limitReply = z.object({ error: z.literal("export_limit"), allowance: z.object({ cap: z.number().int().nonnegative(), today: z.string(), week: z.array(dayCount) }) });

export type LimitAllowance = { cap: number; today: string; week: DayCount[] };

async function errorOf(response: Response): Promise<CallError> {
  if (response.status === 401) return "signed_out";
  if (response.status === 413) return "too_large";
  if (response.status === 409) {
    try {
      const code = ((await response.json()) as { error?: unknown } | null)?.error;
      if (code === "account_changed") return "account_changed";
    } catch {
      // Not the app's reply.
    }
  }
  return "server";
}

async function call<T>(fetcher: Fetcher, path: string, init: RequestInit, owner: string, schema: z.ZodType<T & { owner: string }>, signal?: AbortSignal): Promise<Result<T>> {
  let response: Response;
  try {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    response = await fetcher(path, { ...init, cache: "no-store", headers: { ...init.headers, [PAGE_ACCOUNT_HEADER]: owner }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch {
    return { ok: false, error: "network" };
  }
  const slowDown = await readSlowDown(response, Date.now());
  if (slowDown) return { ok: false, error: "slow_down", slowDown };
  const busy = await readSessionBusy(response);
  if (busy) return { ok: false, error: "session_busy", retryAfter: busy.retryAfter };
  if (response.status !== 200) return { ok: false, error: await errorOf(response) };
  try {
    const parsed = schema.safeParse(await response.json());
    if (!parsed.success) return { ok: false, error: "server" };
    // A reply for another account is never used, whatever it holds.
    if (parsed.data.owner !== owner) return { ok: false, error: "account_changed" };
    return { ok: true, value: parsed.data };
  } catch {
    return { ok: false, error: "network" };
  }
}

/** The plan: counts, parts and the weekly image allowance. */
export async function fetchPlan(fetcher: Fetcher, owner: string, signal?: AbortSignal): Promise<Result<ExportPlan>> {
  return call(fetcher, "/api/export", { method: "GET" }, owner, planReply, signal);
}

/** One page of item records. */
export async function fetchItems(fetcher: Fetcher, owner: string, asOf: string, cursor: string | null, signal?: AbortSignal): Promise<Result<{ items: ExportRow[]; nextCursor: string | null }>> {
  const query = new URLSearchParams({ asOf });
  if (cursor) query.set("cursor", cursor);
  return call(fetcher, `/api/export/items?${query}`, { method: "GET" }, owner, itemsReply, signal);
}

export type LinksResult = Result<{ links: { id: string; link: string }[] }> | { ok: false; error: "export_limit"; allowance: LimitAllowance };

/** The image route of up to 20 of the owner's images, counted for the weekly cap. Ids that are not the owner's images are absent. */
export async function fetchLinks(fetcher: Fetcher, owner: string, ids: readonly string[], signal?: AbortSignal): Promise<LinksResult> {
  const init: RequestInit = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids }) };
  let response: Response;
  try {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    response = await fetcher("/api/export/links", { ...init, cache: "no-store", headers: { ...init.headers, [PAGE_ACCOUNT_HEADER]: owner }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch {
    return { ok: false, error: "network" };
  }
  const slowDown = await readSlowDown(response, Date.now());
  if (slowDown) return { ok: false, error: "slow_down", slowDown };
  const busy = await readSessionBusy(response);
  if (busy) return { ok: false, error: "session_busy", retryAfter: busy.retryAfter };
  if (response.status === 429) {
    try {
      const parsed = limitReply.safeParse(await response.json());
      if (parsed.success) return { ok: false, error: "export_limit", allowance: parsed.data.allowance };
    } catch {
      // Not the app's reply.
    }
    return { ok: false, error: "server" };
  }
  if (response.status !== 200) return { ok: false, error: await errorOf(response) };
  try {
    const parsed = linksReply.safeParse(await response.json());
    if (!parsed.success) return { ok: false, error: "server" };
    if (parsed.data.owner !== owner) return { ok: false, error: "account_changed" };
    return { ok: true, value: { links: parsed.data.links } };
  } catch {
    return { ok: false, error: "network" };
  }
}

export type { SessionVerdict };

/**
 * Is this browser still signed in as `owner`? Asked before a built part is
 * handed to the downloads, because the session can change in another tab
 * while the part waits (threat 119). `unknown`: no usable answer, as when
 * offline. Never throws.
 */
export function checkExportSession(fetcher: Fetcher, owner: string): Promise<SessionVerdict> {
  return sessionVerdict(fetcher, owner);
}

export type Downloaded = { blob: Blob; crc: number; bytes: number; sniffed: Sniffed };
/**
 * `failed`: the download did not arrive whole, or was refused; another try
 * may help. `not_clean`: the whole file arrived and is not a whole JPEG, PNG
 * or WebP, so its details cannot be removed; another try would fetch the
 * same bytes (USE-58). `{ slowDown }`: turned away for the account's image
 * limit (USE-130), with how long to wait. `{ dataBudget }`: refused because
 * the account's image allowance is reached (USE-166), until `resetsAt`;
 * nothing was sent, and no try before then would be let in. `{ sessionBusy }`:
 * Tuckaway is busy (USE-162), with how long to wait.
 */
export type DownloadFailure = "refused" | "failed" | "network" | "not_clean" | { slowDown: SlowDown } | { dataBudget: { resetsAt: string } } | { sessionBusy: SessionBusy };

// The image route's address, as `imageRoute` writes it. Nothing else is fetched.
const IMAGE_ROUTE = /^\/api\/items\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/image$/;

/**
 * One image, through the app's own image route with the page's session
 * (USE-130), as its clean copy (USE-58). The link must be that route; it is
 * fetched same-origin, with no referrer beyond the app and no cache. The body
 * is read with the size the plan recorded as its limit, so a longer body is
 * cut off and left out rather than trusted. The worker may have cleaned the
 * file since the plan was made, so a body of another size is taken when it
 * is a whole image: shorter, or a WebP whose clean copy gained its padding
 * byte (`WEBP_PADDING`).
 *
 * The plan's size is what storage holds, which since USE-140 is the image
 * sealed, 29 bytes longer than the picture the route sends once it has
 * opened it; the sizes compared here are the picture's.
 *
 * Every body goes through the worker's own cleaner before it is kept, so an
 * image the worker has not reached yet still leaves without its location,
 * time or device details. The CRC, the size and the extension are those of
 * the clean bytes, which are kept as a Blob. A file that cannot be cleaned is
 * never exported as it is (the owner's decision of 7 December 2026).
 */
export async function downloadImage(fetcher: Fetcher, link: string, stored: number, signal?: AbortSignal): Promise<Downloaded | DownloadFailure> {
  if (!IMAGE_ROUTE.test(link)) return "refused";
  // The picture inside the sealed file the plan counted.
  const expected = stored - SEALED_FILE_OVERHEAD;
  let response: Response;
  try {
    response = await fetcher(link, { method: "GET", credentials: "same-origin", referrerPolicy: "same-origin", cache: "no-store", signal });
  } catch {
    return "network";
  }
  const slowDown = await readSlowDown(response, Date.now());
  if (slowDown) return { slowDown };
  const sessionBusy = await readSessionBusy(response);
  if (sessionBusy) return { sessionBusy };
  if (response.status === 429) {
    try {
      const reached = parseDataBudgetReply(await response.clone().json());
      if (reached) return { dataBudget: reached };
    } catch {
      // Not the app's reply: a failed download, as any other 429.
    }
  }
  if (!response.ok || !response.body) return "failed";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  const limit = expected + WEBP_PADDING;
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        return "failed";
      }
      chunks.push(value);
    }
  } catch {
    return "network";
  }
  // One buffer for the cleaner, and the pieces let go.
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks.splice(0)) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  const clean = cleanStoredImage(body);
  // Cut short and not a whole image: a download that broke off, tried again.
  if (clean.status !== "ok") return size === expected ? "not_clean" : "failed";
  // Only a WebP's clean copy is ever longer than its file.
  if (size > expected && clean.mediaType !== "image/webp") return "failed";
  return { blob: new Blob([clean.data as Uint8Array<ArrayBuffer>]), crc: crc32(clean.data), bytes: clean.data.length, sniffed: sniffImage(clean.data.subarray(0, 16)) };
}
