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
//   description has `waitingSince` and its `account`, and the account signed
//   in on this phone at `/share/state/account`.
// - `/share/record/<id>`: what became of such a share, with the `account` too
//   and nothing that was shared (./kept.ts has its shape). It goes once the
//   time in its `until`, in milliseconds, has come.
// - `/share/home/<id>/…`: what was added on home and waits to be saved
//   (USE-374, planned). Each entry's `x-tuckaway-until` header says until when
//   it is kept, in milliseconds, and `x-tuckaway-account` whose it is.
// - `/share/state/signed-out`: what a sign-out leaves for the sign-in page to
//   say, once (./sign-in-news.ts, USE-403): how many shares it removed and why
//   the person was signed out. No account, and nothing that was shared.
//
// Nothing writes any but the first yet. Cleaning already leaves them alone
// until their time, so a worker or a page of this version never deletes what a
// newer one keeps. A sign-out, or another account signing in, already empties them
// (`emptyAccount` and `dropOthers`, USE-389), so nothing kept can outlive one.
// And home, Settings and the sign-in pages already say what is there or was
// removed (`keptOf`, USE-402; `takeNote`, USE-403), so no share kept later can
// go without a word.

export const SHARE_CACHE = "tuckaway-share-v1";
export const INBOX_PREFIX = "/share/inbox/";
const RECORD_PREFIX = "/share/record/";
const STATE_PREFIX = "/share/state/";
const HOME_PREFIX = "/share/home/";
const ACCOUNT_KEY = `${STATE_PREFIX}account`;
const NOTE_KEY = `${STATE_PREFIX}signed-out`;
const UNTIL_HEADER = "x-tuckaway-until";
const ACCOUNT_HEADER = "x-tuckaway-account";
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

const ACCOUNT_SHAPE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** True for a value that can be an account's id: a UUID in lower case, as the sign-in service writes it. */
export function isAccountId(value: unknown): value is string {
  return typeof value === "string" && ACCOUNT_SHAPE.test(value);
}

export const metaKey = (id: string) => `${INBOX_PREFIX}${id}/meta`;
export const fileKey = (id: string) => `${INBOX_PREFIX}${id}/file`;
export const recordKey = (id: string) => `${RECORD_PREFIX}${id}`;

/**
 * True for the description of a share kept to be saved later. Read from this
 * one field and no schema, so a kept share described in a way this version
 * doesn't know is still left alone.
 */
function isKept(description: unknown): boolean {
  return typeof description === "object" && description !== null && "waitingSince" in description && description.waitingSince !== null;
}

/**
 * What this phone has of one share: `held` for the share page, `kept` to be
 * saved later, or `gone`. `unknown`: its description can't be read. Read from
 * the description alone, never the file.
 */
export type ShareState = "held" | "kept" | "gone" | "unknown";

export async function shareState(cache: Cache, id: string): Promise<ShareState> {
  const response = await cache.match(metaKey(id));
  if (!response) return "gone";
  const description: unknown = await response.json().catch(() => null);
  if (typeof description !== "object" || description === null) return "unknown";
  return isKept(description) ? "kept" : "held";
}

/** What a key belongs to: a share, by its id; a kept share's record; what is remembered of the account; what was added on home; or null for any other key. */
function ownerOf(url: string): { share: string } | "record" | "state" | "home" | null {
  let path: string;
  try {
    path = new URL(url, "http://tuckaway.invalid").pathname;
  } catch {
    return null;
  }
  if (path.startsWith(RECORD_PREFIX)) return "record";
  if (path.startsWith(STATE_PREFIX)) return "state";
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

/** An entry read as JSON, or null for one that is missing or no JSON. */
async function readJson(cache: Cache, key: RequestInfo): Promise<unknown> {
  const response = await cache.match(key);
  return response ? await response.json().catch(() => null) : null;
}

const asJson = (value: object) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });

/**
 * Whether a record's time is up: the time it is kept until, in milliseconds,
 * has come. Read from this one field and no schema, so a record written in a
 * way this version doesn't know is left alone.
 */
export function isRecordOver(record: unknown, now: number): boolean {
  return typeof record === "object" && record !== null && "until" in record && typeof record.until === "number" && record.until <= now;
}

/** The account a stored description names, or null for one that names none that can be read. */
function accountIn(description: unknown): string | null {
  return typeof description === "object" && description !== null && "account" in description && isAccountId(description.account) ? description.account : null;
}

/**
 * Drops every key that belongs to nothing, and every record and entry from
 * home whose time is up, and returns the shares that aren't kept for later:
 * each id with its description, or null for one that is missing or no JSON.
 */
async function heldShares(cache: Cache, now: number): Promise<Map<string, unknown>> {
  const ids = new Set<string>();
  for (const request of await cache.keys()) {
    const owner = ownerOf(request.url);
    if (owner === null || (owner === "home" && !(await hasTime(cache, request, now))) || (owner === "record" && isRecordOver(await readJson(cache, request), now))) await cache.delete(request);
    else if (typeof owner === "object") ids.add(owner.share);
  }
  const held = new Map<string, unknown>();
  for (const id of ids) {
    const description = await readJson(cache, metaKey(id));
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
    await cache.put(metaKey(id), asJson(description));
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
 * saved later stays, as do its records and what was added on home until their
 * time, and none counts towards `keep`. `receivedAt` reads when a share
 * arrived from its description, and gives NaN for one that can't be read.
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
 * Drops every held share, and leaves what is kept to be saved later, and its
 * records and what was added on home until their time. Never the whole cache,
 * even with nothing kept: something could be kept in between.
 */
export async function dropHeld(cache: Cache, now: number): Promise<void> {
  await drop(cache, (await heldShares(cache, now)).keys());
}

/**
 * What is kept for `account`: how many of its shares wait to be saved, and
 * the records of its shares, by their ids and as they are stored (./kept.ts
 * reads them). Never another account's, nor one that names none.
 */
export async function keptOf(cache: Cache, account: string): Promise<{ waiting: number; records: Map<string, unknown> }> {
  let waiting = 0;
  const records = new Map<string, unknown>();
  for (const { url } of await cache.keys()) {
    const key = new URL(url).pathname;
    const owner = ownerOf(url);
    if (owner === "record") {
      const record = await readJson(cache, key);
      if (accountIn(record) === account) records.set(key.slice(RECORD_PREFIX.length), record);
    } else if (typeof owner === "object" && owner !== null && key === metaKey(owner.share)) {
      const description = await readJson(cache, key);
      if (isKept(description) && accountIn(description) === account) waiting += 1;
    }
  }
  return { waiting, records };
}

/**
 * The person has dismissed home's line about this share: its record says so,
 * and stays until its time. Nothing is written for a record that is gone, as
 * after a sign-out.
 */
export async function dismissRecord(cache: Cache, id: string): Promise<void> {
  const record = await readJson(cache, recordKey(id));
  if (typeof record === "object" && record !== null) await cache.put(recordKey(id), asJson({ ...record, dismissed: true }));
}

/**
 * Deletes what is kept to be saved later, shares and what was added on home,
 * where `goes` says so of the account an entry names, or of null for one that
 * names none that can be read. `recordGoes` says it of the shares' records.
 * Shares that wait for "Save or Discard" name no account and are left alone.
 */
async function dropKept(cache: Cache, goes: (account: string | null) => boolean, recordGoes: (account: string | null) => boolean): Promise<void> {
  for (const request of await cache.keys()) {
    const owner = ownerOf(request.url);
    if (owner === "home") {
      const account = (await cache.match(request))?.headers.get(ACCOUNT_HEADER);
      if (goes(isAccountId(account) ? account : null)) await cache.delete(request);
    } else if (owner === "record") {
      if (recordGoes(accountIn(await readJson(cache, request)))) await cache.delete(request);
    } else if (typeof owner === "object" && owner !== null) {
      const description = await readJson(cache, metaKey(owner.share));
      if (isKept(description) && goes(accountIn(description))) await drop(cache, [owner.share]);
    }
  }
}

/**
 * A session is over on this phone (USE-389): "Sign out", "Sign out
 * everywhere", one ended from elsewhere, an account stopped or deleted. What
 * is kept for its account goes: the shares, their records, what was added on
 * home, and which account was signed in here.
 *
 * That account is the one this phone remembers, or else `pageAccount`, the
 * one the page that asks was drawn for. Another account's stay: it may still
 * be told why its shares were never saved. An entry that names no account
 * always goes: it could never be saved, or shown to anyone.
 *
 * With neither, nothing says whose session it was. `over` then decides:
 * whether the session is over for certain (`isOver`,
 * src/lib/auth/marker-cookies.ts). If it is, every share and everything added
 * on home goes, whichever account it names, because it can only be this
 * account's or an earlier one's; the records that name an account stay, which
 * hold nothing that was shared. If it isn't, only what names none goes: the
 * same person may be signing in again (`forgetAccount`).
 */
export async function emptyAccount(cache: Cache, pageAccount: string | null, over: boolean): Promise<void> {
  const account = accountIn(await readJson(cache, ACCOUNT_KEY)) ?? pageAccount;
  const goes = (named: string | null) => named === null || named === account;
  await dropKept(cache, over && account === null ? () => true : goes, goes);
  await cache.delete(ACCOUNT_KEY);
}

/**
 * `account` is signed in on this phone (USE-389): what is kept for any other
 * goes at once, and with it which other account was signed in here. Only the
 * records of its shares stay, which hold nothing that was shared. A sign-out's
 * note that no sign-in page has read goes too: it is about an earlier session,
 * and would be told after this one's (USE-403).
 */
export async function dropOthers(cache: Cache, account: string): Promise<void> {
  await cache.delete(NOTE_KEY);
  await dropKept(cache, (named) => named !== account, () => false);
  if (accountIn(await readJson(cache, ACCOUNT_KEY)) !== account) await cache.delete(ACCOUNT_KEY);
}

/** Which account is signed in on this phone is remembered no more. All that is kept stays (USE-389). */
export async function forgetAccount(cache: Cache): Promise<void> {
  await cache.delete(ACCOUNT_KEY);
}

/** Whether this phone keeps a share to be saved later, the record of one, or a sign-out's note, whosever they are. */
export async function keepsShares(cache: Cache): Promise<boolean> {
  if (await cache.match(NOTE_KEY)) return true;
  for (const { url } of await cache.keys()) {
    const owner = ownerOf(url);
    if (owner === "record") return true;
    if (typeof owner === "object" && owner !== null && (await shareState(cache, owner.share)) === "kept") return true;
  }
  return false;
}

/** The note a sign-out left, as it is stored, deleted as it is read. Of two pages that ask at once, one gets it. */
export async function takeNote(cache: Cache): Promise<unknown> {
  const note = await readJson(cache, NOTE_KEY);
  return (await cache.delete(NOTE_KEY)) ? note : null;
}
