import { z } from "zod";

// What the service worker (public/sw.js) keeps on the device for the share
// page: one description and at most one file per share, in Cache Storage.
// The names and limits here must equal the worker's; sw.test.ts compares
// them. What is stored came from another app or another site, so it is read
// through a schema and treated as untrusted (threat 98).

export const SHARE_CACHE = "tuckaway-share-v1";
export const INBOX_PREFIX = "/share/inbox/";
export const MAX_ENTRIES = 3;
export const MAX_AGE_MS = 10 * 60 * 1000;
export const MAX_FIELD_LENGTH = 100_000;

export const SHARE_PROBLEMS = ["several_files", "too_large", "unsupported_type", "too_long", "unreadable"] as const;
export type ShareProblem = (typeof SHARE_PROBLEMS)[number];

const ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** True for an id the worker could have made: a version 4 UUID in lower case. */
export function isShareId(value: unknown): value is string {
  return typeof value === "string" && ID_SHAPE.test(value);
}

export const metaKey = (id: string) => `${INBOX_PREFIX}${id}/meta`;
export const fileKey = (id: string) => `${INBOX_PREFIX}${id}/file`;

const field = z.string().max(MAX_FIELD_LENGTH);

const metaSchema = z.object({
  id: z.string().refine(isShareId),
  receivedAt: z.number(),
  title: field,
  text: field,
  url: field,
  problem: z.enum(SHARE_PROBLEMS).nullable(),
  fileType: z.string().max(255).nullable(),
  fileSize: z.number().nonnegative().nullable(),
  fileCount: z.number().int().nonnegative(),
  /** Set by the page the first time it shows this share. A share is saved without asking at most once. */
  openedAt: z.number().optional(),
});

export type ShareMeta = z.infer<typeof metaSchema>;
export type ShareEntry = { meta: ShareMeta; file: Blob | null };

/** The browser's Cache Storage, or null where there is none (an insecure address, an old browser). */
export function browserCaches(): CacheStorage | null {
  return typeof caches === "undefined" ? null : caches;
}

/** The share with this id, or null when it is not held (expired, handled, never stored, malformed). */
export async function readEntry(storage: CacheStorage, id: string): Promise<ShareEntry | null> {
  if (!isShareId(id)) return null;
  try {
    const cache = await storage.open(SHARE_CACHE);
    const response = await cache.match(metaKey(id));
    if (!response) return null;
    const parsed = metaSchema.safeParse(await response.json());
    if (!parsed.success || parsed.data.id !== id) return null;
    const file = await cache.match(fileKey(id));
    return { meta: parsed.data, file: file ? await file.blob() : null };
  } catch {
    return null;
  }
}

/** Notes that the page has shown this share, so a reload or a second visit asks before saving. */
export async function markOpened(storage: CacheStorage, meta: ShareMeta, now: number): Promise<void> {
  try {
    const cache = await storage.open(SHARE_CACHE);
    await cache.put(metaKey(meta.id), Response.json({ ...meta, openedAt: now }));
  } catch {
    // Without the mark a reload may save again; it sends the same id, so it cannot make a second item.
  }
}

export async function deleteEntry(storage: CacheStorage, id: string): Promise<void> {
  if (!isShareId(id)) return;
  try {
    const cache = await storage.open(SHARE_CACHE);
    await cache.delete(metaKey(id));
    await cache.delete(fileKey(id));
  } catch {
    // Pruned within MAX_AGE_MS at the next share or the next visit.
  }
}

/** True while the share is still held, so "Try again" can be offered. */
export async function isHeld(storage: CacheStorage, id: string): Promise<boolean> {
  try {
    return (await (await storage.open(SHARE_CACHE)).match(metaKey(id))) !== undefined;
  } catch {
    return false;
  }
}

function idOfKey(url: string): string | null {
  let path: string;
  try {
    path = new URL(url, "http://tuckaway.invalid").pathname;
  } catch {
    return null;
  }
  if (!path.startsWith(INBOX_PREFIX)) return null;
  const [id] = path.slice(INBOX_PREFIX.length).split("/");
  return isShareId(id) ? id : null;
}

/** The same rule as the worker's: drop what is too old, dated ahead or unreadable, and keep the newest MAX_ENTRIES. */
export async function pruneInbox(storage: CacheStorage, now: number): Promise<void> {
  try {
    if (!(await storage.has(SHARE_CACHE))) return;
    const cache = await storage.open(SHARE_CACHE);
    const ages = new Map<string, number>();
    for (const request of await cache.keys()) {
      const id = idOfKey(request.url);
      if (id === null) await cache.delete(request);
      else ages.set(id, NaN);
    }
    for (const id of ages.keys()) {
      const response = await cache.match(metaKey(id));
      const parsed = response ? metaSchema.safeParse(await response.json().catch(() => null)) : null;
      ages.set(id, parsed?.success ? parsed.data.receivedAt : NaN);
    }
    const live = [...ages].filter(([, at]) => Number.isFinite(at) && at <= now && now - at <= MAX_AGE_MS).sort((a, b) => b[1] - a[1]);
    const kept = new Set(live.slice(0, MAX_ENTRIES).map(([id]) => id));
    for (const id of ages.keys()) {
      if (kept.has(id)) continue;
      await cache.delete(metaKey(id));
      await cache.delete(fileKey(id));
    }
  } catch {
    // Tried again at the next visit.
  }
}

/** Everything shared and not yet saved goes: on sign-out, before anyone else signs in (threat 100). */
export async function clearInbox(storage: CacheStorage): Promise<void> {
  try {
    await storage.delete(SHARE_CACHE);
  } catch {
    // Nothing more can be done from here.
  }
}
