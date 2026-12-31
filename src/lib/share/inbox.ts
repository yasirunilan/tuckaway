import { z } from "zod";

import { describeShare, drop, dropHeld, fileKey, isShareId, MAX_ENTRIES, MAX_FIELD_LENGTH, metaKey, pruneShares, readShare, SHARE_CACHE, SHARE_PROBLEMS, shareNow, type ShareNow } from "./store";

// What the share worker (src/lib/share/worker/) keeps on the device for the
// share page: one description and at most one file per share, in Cache
// Storage. The names, the limits and the cleaning rules are the worker's own
// (./store.ts). What is stored came from another app or another site, so it
// is read through a schema and treated as untrusted (threat 98).

export { fileKey, INBOX_PREFIX, isShareId, MAX_AGE_MS, MAX_AHEAD_MS, MAX_ENTRIES, MAX_FIELD_LENGTH, metaKey, SHARE_CACHE, SHARE_PROBLEMS, type ShareProblem } from "./store";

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

/**
 * The share with this id, or null when it is not held (expired, handled,
 * never stored, malformed). Null too for a picture whose file isn't there:
 * the words that came with it, often the file's name, are not a note
 * (USE-400). Its description stays, as the file may still be on its way.
 *
 * A picture is read into memory here, at most the 50 MB that the worker
 * stores. One that can't be read is null too: found out at Save, the page
 * would say "Saving to Tuckaway" for good (USE-404).
 */
export async function readEntry(storage: CacheStorage, id: string): Promise<ShareEntry | null> {
  if (!isShareId(id)) return null;
  try {
    const cache = await storage.open(SHARE_CACHE);
    const response = await cache.match(metaKey(id));
    if (!response) return null;
    const parsed = metaSchema.safeParse(await response.json());
    if (!parsed.success || parsed.data.id !== id) return null;
    const file = await cache.match(fileKey(id));
    if (!file && parsed.data.problem === null && parsed.data.fileType !== null) return null;
    const blob = file ? await file.blob() : null;
    return { meta: parsed.data, file: blob ? new Blob([await blob.arrayBuffer()], { type: blob.type }) : null };
  } catch {
    return null;
  }
}

/** What this phone knows of a share, for the share page of `account`: whether it waits to be saved by itself, or what became of it (USE-404). */
export async function readShareNow(storage: CacheStorage, id: string, account: string): Promise<ShareNow> {
  try {
    return await shareNow(await storage.open(SHARE_CACHE), id, account, Date.now());
  } catch {
    return { state: "nothing" };
  }
}

/**
 * Notes that the page has shown this share, so a reload or a second visit asks
 * before saving, and whether it was to be saved without asking: only such a
 * share may be kept to be saved later (USE-404). That is written once, by the
 * first page that shows the share. Not written back if the share is gone since
 * the page read it, at a sign-out.
 */
export async function markOpened(storage: CacheStorage, id: string, now: number, autoSave: boolean): Promise<void> {
  try {
    const cache = await storage.open(SHARE_CACHE);
    const first = (await readShare(cache, id))?.openedAt === null;
    await describeShare(cache, id, { openedAt: now, ...(first ? { autoSave } : {}) });
  } catch {
    // Without the mark a reload may save again; it sends the same id, so it cannot make a second item.
  }
}

export async function deleteEntry(storage: CacheStorage, id: string): Promise<void> {
  if (!isShareId(id)) return;
  try {
    await drop(await storage.open(SHARE_CACHE), [id]);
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

/** When a share arrived, or NaN for a description the page couldn't read. */
function receivedAt(description: unknown): number {
  const parsed = metaSchema.safeParse(description);
  return parsed.success ? parsed.data.receivedAt : NaN;
}

/** The same rule as the worker's: drop what is too old, dated far ahead or unreadable, and keep the newest MAX_ENTRIES. */
export async function pruneInbox(storage: CacheStorage, clock: () => number = Date.now): Promise<void> {
  try {
    if (!(await storage.has(SHARE_CACHE))) return;
    await pruneShares(await storage.open(SHARE_CACHE), clock, MAX_ENTRIES, receivedAt);
  } catch {
    // Tried again at the next visit.
  }
}

/**
 * Everything held for the share page goes: on sign-out, before anyone else
 * signs in (threat 100). What is kept to be saved later stays (./store.ts).
 */
export async function clearInbox(storage: CacheStorage, now: number): Promise<void> {
  try {
    if (!(await storage.has(SHARE_CACHE))) return;
    await dropHeld(await storage.open(SHARE_CACHE), now);
  } catch {
    // Nothing more can be done from here.
  }
}
