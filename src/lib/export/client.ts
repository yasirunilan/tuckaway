import { z } from "zod";

import { PAGE_ACCOUNT_HEADER, SESSION_CHECK_PATH } from "@/lib/auth/page-account";
import { isUuid } from "@/lib/items/cursor";
import { safeStorageUrl } from "@/lib/items/url";

import type { DayCount } from "./allowance";
import { exportRowReply, type ExportRow } from "./record";
import { sniffImage, type Sniffed } from "./sniff";
import { crc32 } from "./zip";

// The export page's calls (USE-46): three to the app, and one per image
// straight to storage. Each call to the app names the account the page was
// drawn for, and every reply must name it back as `owner`: a reply for
// another account stops the whole export (threat 119). Nothing is kept in
// any browser store.

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

/** Why a call did not give an answer. `network`: no answer at all, so the connection may be gone. */
export type CallError = "signed_out" | "account_changed" | "too_large" | "server" | "network";

export type Result<T> = { ok: true; value: T } | { ok: false; error: CallError };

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
  owner: z.string(),
});

export type ExportPlan = Omit<z.infer<typeof planReply>, "owner">;

const itemsReply = z.object({ items: z.array(exportRowReply), nextCursor: z.string().nullable(), owner: z.string() });
const linksReply = z.object({ links: z.array(z.object({ id: uuid, link: z.string() })), owner: z.string() });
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

/** Signed links for up to 20 of the owner's images. Ids that are not the owner's images are absent. */
export async function fetchLinks(fetcher: Fetcher, owner: string, ids: readonly string[], signal?: AbortSignal): Promise<LinksResult> {
  const init: RequestInit = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids }) };
  let response: Response;
  try {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    response = await fetcher("/api/export/links", { ...init, cache: "no-store", headers: { ...init.headers, [PAGE_ACCOUNT_HEADER]: owner }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch {
    return { ok: false, error: "network" };
  }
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

export type SessionVerdict = "same" | "signed_out" | "account_changed" | "unknown";

/**
 * Is this browser still signed in as `owner`? Asked before a built part is
 * handed to the downloads, because the session can change in another tab
 * while the part waits (threat 119). `unknown`: no usable answer, as when
 * offline. Never throws.
 */
export async function checkExportSession(fetcher: Fetcher, owner: string): Promise<SessionVerdict> {
  try {
    const response = await fetcher(SESSION_CHECK_PATH, {
      method: "GET",
      headers: { accept: "application/json", [PAGE_ACCOUNT_HEADER]: owner },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 204) return "same";
    if (response.status === 401) return "signed_out";
    if (response.status === 409) return "account_changed";
    return "unknown";
  } catch {
    return "unknown";
  }
}

export type Downloaded ={ blob: Blob; crc: number; bytes: number; sniffed: Sniffed };
export type DownloadFailure = "refused" | "failed" | "network";

/**
 * One image, straight from storage. The link must point at the configured
 * storage service; it is fetched with no cookies, no referrer and no cache.
 * The body must be exactly the size the plan recorded: it is read with that
 * limit, so a longer body is cut off and left out rather than trusted. The
 * CRC is worked out while reading, and the bytes are kept as a Blob.
 */
export async function downloadImage(fetcher: Fetcher, link: string, expected: number, storageBase: string, signal?: AbortSignal): Promise<Downloaded | DownloadFailure> {
  const url = safeStorageUrl(link, storageBase);
  if (!url) return "refused";
  let response: Response;
  try {
    response = await fetcher(url, { method: "GET", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal });
  } catch {
    return "network";
  }
  if (!response.ok || !response.body) return "failed";
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  let crc = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > expected) {
        await reader.cancel().catch(() => {});
        return "failed";
      }
      crc = crc32(value, crc);
      chunks.push(value as Uint8Array<ArrayBuffer>);
    }
  } catch {
    return "network";
  }
  if (size !== expected) return "failed";
  const head = new Uint8Array(Math.min(16, size));
  let filled = 0;
  for (const chunk of chunks) {
    if (filled >= head.length) break;
    const take = chunk.subarray(0, head.length - filled);
    head.set(take, filled);
    filled += take.length;
  }
  return { blob: new Blob(chunks), crc, bytes: size, sniffed: sniffImage(head) };
}
