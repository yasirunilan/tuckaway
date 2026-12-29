// The names, the limits and the cleaning rules of what the share worker
// (src/lib/share/worker/) keeps on the device, in one Cache Storage cache.
// The worker and the pages both run this module, so they can't disagree. It
// imports nothing, so the worker stays one small script (USE-388): the page's
// schema for a share is in ./inbox.ts.
//
// - `/share/inbox/<id>/meta` and `/file`: one share, its description and at
//   most one file. It is held for the share page to save, a few shares at
//   most and for a few minutes at most (threat 100).
// - Shares kept to be saved later (decision 201, planned): a share whose
//   description has `waitingSince`, its record at `/share/record/<id>`, and
//   what is remembered of the account under `/share/state/`.
// - `/share/home/<id>/…`: what was added on home and waits to be saved
//   (USE-374, planned). Each entry's `x-tuckaway-until` header says until when
//   it is kept, in milliseconds.
//
// Nothing writes the last two yet. Cleaning already leaves them alone, so a
// worker or a page of this version never deletes what a newer one keeps.

export const SHARE_CACHE = "tuckaway-share-v1";
export const INBOX_PREFIX = "/share/inbox/";
const RECORD_PREFIX = "/share/record/";
const STATE_PREFIX = "/share/state/";
const HOME_PREFIX = "/share/home/";
const UNTIL_HEADER = "x-tuckaway-until";
export const MAX_ENTRIES = 3;
export const MAX_AGE_MS = 10 * 60 * 1000;
/** How far ahead of the clock a share may be dated and stay: the phone's clock may just have been put right. */
export const MAX_AHEAD_MS = 60 * 1000;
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

/**
 * True for the description of a share kept to be saved later. Read from this
 * one field and no schema, so a kept share described in a way this version
 * doesn't know is still left alone.
 */
function isKept(description: unknown): boolean {
  return typeof description === "object" && description !== null && "waitingSince" in description && description.waitingSince !== null;
}

/** What a key belongs to: a share, by its id; what is kept to be saved later; what was added on home; or null for any other key. */
function ownerOf(url: string): { share: string } | "later" | "home" | null {
  let path: string;
  try {
    path = new URL(url, "http://tuckaway.invalid").pathname;
  } catch {
    return null;
  }
  if (path.startsWith(RECORD_PREFIX) || path.startsWith(STATE_PREFIX)) return "later";
  if (path.startsWith(HOME_PREFIX)) return "home";
  if (!path.startsWith(INBOX_PREFIX)) return null;
  const [id] = path.slice(INBOX_PREFIX.length).split("/");
  return isShareId(id) ? { share: id } : null;
}

/** Whether an entry from home still has time. One with no time, or none that can be read, has not. */
async function hasTime(cache: Cache, request: Request, now: number): Promise<boolean> {
  const until = Number((await cache.match(request))?.headers.get(UNTIL_HEADER) ?? NaN);
  return Number.isFinite(until) && until > now;
}

/**
 * Drops every key that belongs to nothing and every entry from home whose
 * time is up, and returns the shares that aren't kept for later: each id with
 * its description, or null for one that is missing or no JSON.
 */
async function heldShares(cache: Cache, now: number): Promise<Map<string, unknown>> {
  const ids = new Set<string>();
  for (const request of await cache.keys()) {
    const owner = ownerOf(request.url);
    if (owner === null || (owner === "home" && !(await hasTime(cache, request, now)))) await cache.delete(request);
    else if (typeof owner === "object") ids.add(owner.share);
  }
  const held = new Map<string, unknown>();
  for (const id of ids) {
    const response = await cache.match(metaKey(id));
    const description: unknown = response ? await response.json().catch(() => null) : null;
    if (!isKept(description)) held.set(id, description);
  }
  return held;
}

async function drop(cache: Cache, ids: Iterable<string>): Promise<void> {
  for (const id of ids) {
    await cache.delete(metaKey(id));
    await cache.delete(fileKey(id));
  }
}

/**
 * Stores a share that arrives: its description first, then its file. A
 * cleaning can run between the two, a page's or another share's, and it drops
 * a file with no description. In this order that is never the file of a share
 * that is just arriving (USE-400).
 *
 * If the description is gone once the file is stored, at a sign-out, the file
 * goes too. If either can't be stored, neither stays, and this throws.
 */
export async function storeShare(cache: Cache, id: string, description: object, file: File | null): Promise<void> {
  try {
    await cache.put(metaKey(id), new Response(JSON.stringify(description), { headers: { "content-type": "application/json" } }));
    if (!file) return;
    await cache.put(fileKey(id), new Response(file, { headers: { "content-type": file.type } }));
    if (!(await cache.match(metaKey(id)))) await cache.delete(fileKey(id));
  } catch (error) {
    await drop(cache, [id]);
    throw error;
  }
}

/**
 * Drops held shares older than MAX_AGE_MS, dated more than MAX_AHEAD_MS ahead
 * or unreadable, and keeps the newest `keep` of the rest. A file without its
 * description goes too: it was left behind (`storeShare`). What is kept to be
 * saved later stays, as does what was added on home until its time, and
 * neither counts towards `keep`. `receivedAt` reads when a share arrived from
 * its description, and gives NaN for one that can't be read.
 *
 * The time is read from `clock` once every description has been. A share can
 * arrive while they are read, and by an earlier time it would be dated ahead
 * (USE-400).
 */
export async function pruneShares(cache: Cache, clock: () => number, keep: number, receivedAt: (description: unknown) => number): Promise<void> {
  const held = await heldShares(cache, clock());
  const now = clock();
  const live = [...held]
    .map(([id, description]) => [id, receivedAt(description)] as const)
    .filter(([, at]) => Number.isFinite(at) && at - now <= MAX_AHEAD_MS && now - at <= MAX_AGE_MS)
    .sort((a, b) => b[1] - a[1]);
  for (const [id] of live.slice(0, Math.max(0, keep))) held.delete(id);
  await drop(cache, held.keys());
}

/**
 * Drops every held share, and leaves what is kept to be saved later, and what
 * was added on home until its time. Never the whole cache, even with nothing
 * kept: something could be kept in between.
 */
export async function dropHeld(cache: Cache, now: number): Promise<void> {
  await drop(cache, (await heldShares(cache, now)).keys());
}
