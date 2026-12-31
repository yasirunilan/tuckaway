// The names, the limits and the cleaning rules of what the share worker
// (src/lib/share/worker/) keeps on the device, in one Cache Storage cache.
// The worker and the pages both run this module, so they can't disagree. It
// imports nothing, so the worker stays one small script (USE-388): the page's
// schema for a share is in ./inbox.ts.
//
// - `/share/inbox/<id>/meta` and `/file`: one share, its description and at
//   most one file. It is held for the share page to save, a few shares at
//   most and for a few minutes at most (threat 100).
// - A share kept to be saved later (decision 201, USE-404): one whose
//   description has `waitingSince`, its `kind` and its `account`. Ten at most,
//   each for up to 24 hours from when it was shared (threat 282).
// - `/share/state/account`: the account signed in on this phone, so that a
//   share is saved only into that one.
// - `/share/record/<id>`: what became of a kept share, with the `account` too
//   and nothing that was shared (./kept.ts has its shape). It goes once the
//   time in its `until`, in milliseconds, has come.
// - `/share/home/<id>/…`: what was added on home and waits to be saved
//   (USE-374, planned). Each entry's `x-tuckaway-until` header says until when
//   it is kept, in milliseconds, and `x-tuckaway-account` whose it is.
// - `/share/state/signed-out/<id>`: what a sign-out leaves for the sign-in page
//   to say, once (./sign-in-news.ts, USE-403): how many shares it removed and
//   why the person was signed out. No account, and nothing that was shared.
//   Each emptying of the phone leaves one of its own, and the page says what
//   they come to together (USE-404).
//
// Cleaning leaves all but the first alone until their time, also one that a
// newer version keeps in a way this one doesn't know. A sign-out, or another
// account signing in, empties them (`emptyAccount` and `signedIn`, USE-389),
// so nothing kept can outlive one. And home, Settings and the sign-in pages
// say what is there or was removed (`keptOf`, USE-402; `takeNote`, USE-403),
// so no kept share goes without a word.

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
/** How many shares may wait to be saved later, and for how long from when each was shared: the owner's limits of 30 December 2026. */
export const MAX_KEPT = 10;
export const KEPT_FOR_MS = 24 * 60 * 60 * 1000;
/** How long home can say that a kept share wasn't saved, from when this phone found it out. */
export const ENDED_FOR_MS = 7 * KEPT_FOR_MS;

export const SHARE_PROBLEMS = ["several_files", "too_large", "unsupported_type", "too_long", "unreadable"] as const;
export type ShareProblem = (typeof SHARE_PROBLEMS)[number];

export const SHARE_KINDS = ["link", "note", "image"] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];

/**
 * Why a kept share ended without being saved. `deleted`: it was saved, and the
 * item deleted since, so it has no line. `account_changed`: another account
 * signed in on this phone while it waited.
 */
export const END_CAUSES = ["expired", "daily_limit", "item_limit", "storage_full", "refused", "too_large", "unreadable", "deleted", "account_changed", "other"] as const;
export type EndCause = (typeof END_CAUSES)[number];

/** What became of a kept share: saved, or why it wasn't. */
export type ShareEnd = { state: "saved"; cause: null } | { state: "ended"; cause: EndCause };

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

/**
 * Deletes shares with everything stored under their addresses, also what a
 * newer version put there: after going back from it, that would otherwise stay
 * on the phone. The description goes first, which is how `storeShare` knows.
 */
export async function drop(cache: Cache, ids: Iterable<string>): Promise<void> {
  const gone = new Set(ids);
  for (const id of gone) await cache.delete(metaKey(id));
  if (gone.size === 0) return;
  for (const request of await cache.keys()) {
    const owner = ownerOf(request.url);
    if (typeof owner === "object" && owner !== null && gone.has(owner.share)) await cache.delete(request);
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
 * `clock` is read before the descriptions and after them. What is dated ahead
 * goes by the time after: a share can arrive while they are read, and by an
 * earlier time it would be dated ahead (USE-400). What is past its time goes by
 * the time before: a share can be kept to be saved later after it was read
 * here, and the worker then finds that this may take it (`mayBeTidied`).
 */
export async function pruneShares(cache: Cache, clock: () => number, keep: number, receivedAt: (description: unknown) => number): Promise<void> {
  const before = clock();
  const held = await heldShares(cache, before);
  const now = clock();
  const live = [...held]
    .map(([id, description]) => [id, receivedAt(description)] as const)
    .filter(([, at]) => Number.isFinite(at) && at - now <= MAX_AHEAD_MS && before - at <= MAX_AGE_MS)
    .sort((a, b) => b[1] - a[1]);
  for (const [id] of live.slice(0, Math.max(0, keep))) held.delete(id);
  await drop(cache, held.keys());
}

/**
 * Whether a tidying may have taken a share for one past its time just before
 * it was marked as kept (USE-404). Stricter than `pruneShares` for one dated
 * ahead: the clock has moved on since that tidying read it.
 */
export const mayBeTidied = (receivedAt: number, now: number) => receivedAt > now || now - receivedAt > MAX_AGE_MS;

/**
 * Drops every held share, and leaves what is kept to be saved later, and its
 * records and what was added on home until their time. Never the whole cache,
 * even with nothing kept: something could be kept in between.
 */
export async function dropHeld(cache: Cache, now: number): Promise<void> {
  await drop(cache, (await heldShares(cache, now)).keys());
}

/** A share as the worker stored it, read field by field: whoever shared it may be another site. */
export type StoredShare = {
  id: string;
  receivedAt: number;
  title: string;
  text: string;
  url: string;
  problem: ShareProblem | null;
  /** Anything but null says that a picture belongs to it. */
  fileType: string | null;
  /** The account signed in on this phone when it was shared, if the phone knew it. */
  account: string | null;
  /** When a page first showed it, and whether that page was to save it without asking (./auto-save.ts). Both are written once. */
  openedAt: number | null;
  autoSave: boolean;
  /** What it is saved as, once it is kept to be saved later. Null until then. */
  kind: ShareKind | null;
};

/** One share, held or kept, or null for one that is gone or described in a way this version doesn't know. */
export async function readShare(cache: Cache, id: string): Promise<StoredShare | null> {
  return readDescription(id, await readJson(cache, metaKey(id)));
}

function readDescription(id: string, description: unknown): StoredShare | null {
  if (typeof description !== "object" || description === null) return null;
  const { receivedAt, title, text, url, problem, fileType, openedAt, autoSave, kind } = description as Record<string, unknown>;
  if (typeof receivedAt !== "number" || !Number.isFinite(receivedAt) || typeof title !== "string" || typeof text !== "string" || typeof url !== "string") return null;
  const known = SHARE_PROBLEMS.find((one) => one === problem) ?? null;
  const keptAs = SHARE_KINDS.find((one) => one === kind) ?? null;
  if ((problem !== null && known === null) || (keptAs === null && isKept(description))) return null;
  return {
    id,
    receivedAt,
    title,
    text,
    url,
    problem: known,
    fileType: fileType === null || fileType === undefined ? null : String(fileType),
    account: accountIn(description),
    openedAt: typeof openedAt === "number" ? openedAt : null,
    autoSave: autoSave === true,
    kind: isKept(description) ? keptAs : null,
  };
}

/** Adds to a share's description, and leaves what this version doesn't know of it as it is. Nothing is written for a share that is gone, as after a sign-out. */
export async function describeShare(cache: Cache, id: string, more: object): Promise<void> {
  const description = await readJson(cache, metaKey(id));
  if (typeof description === "object" && description !== null) await cache.put(metaKey(id), asJson({ ...description, ...more }));
}

/** Every share kept to be saved later, whosever it is: its id and its description as it is stored. */
export async function keptShares(cache: Cache): Promise<Map<string, unknown>> {
  const kept = new Map<string, unknown>();
  for (const { url } of await cache.keys()) {
    const owner = ownerOf(url);
    if (typeof owner !== "object" || owner === null || new URL(url).pathname !== metaKey(owner.share)) continue;
    const description = await readJson(cache, metaKey(owner.share));
    if (isKept(description)) kept.set(owner.share, description);
  }
  return kept;
}

/** The shares that wait to be saved for `account`, the oldest first. */
export async function waitingFor(cache: Cache, account: string): Promise<StoredShare[]> {
  const kept = [...(await keptShares(cache))].flatMap(([id, description]) => readDescription(id, description) ?? []);
  return kept.filter((share) => share.account === account).sort((one, other) => one.receivedAt - other.receivedAt);
}

/** When a share was shared, or null for one that doesn't say. */
function sharedAt(description: unknown): number | null {
  const at = typeof description === "object" && description !== null && "receivedAt" in description ? description.receivedAt : null;
  return typeof at === "number" && Number.isFinite(at) ? at : null;
}

/**
 * Whether a kept share has waited its time, and why it ends if so. One dated
 * further ahead than a clock just put right explains, or not at all, could
 * wait for years: it ends too, and not as one that waited 24 hours.
 */
function overdue(description: unknown, now: number): "expired" | "other" | null {
  const at = sharedAt(description);
  if (at === null || at - now > MAX_AHEAD_MS) return "other";
  return now - at >= KEPT_FOR_MS ? "expired" : null;
}

/**
 * A kept share is saved, or ends without being: what was shared goes, and a
 * record says what became of it, for `KEPT_FOR_MS` from when it was shared if
 * it was saved, and for `ENDED_FOR_MS` from now if home has a line about it.
 * One that names no account or no kind has no one to be told.
 *
 * The record is written first. If the browser stops the worker in between, the
 * next run finds the record, leaves it as it is and only deletes. The other way
 * round a share could go without a word.
 */
export async function finishShare(cache: Cache, id: string, end: ShareEnd, now: number): Promise<void> {
  const description = await readJson(cache, metaKey(id));
  const account = accountIn(description);
  const kind = SHARE_KINDS.find((one) => one === (description as { kind?: unknown } | null)?.kind);
  if (account !== null && kind !== undefined && !(await cache.match(recordKey(id)))) {
    const at = sharedAt(description) ?? now;
    const until = end.state === "saved" || end.cause === "deleted" ? at + KEPT_FOR_MS : now + ENDED_FOR_MS;
    await cache.put(recordKey(id), asJson({ id, account, kind, sharedAt: at, state: end.state, cause: end.cause, until, dismissed: false }));
  }
  await drop(cache, [id]);
}

/**
 * Ends every kept share that has waited its time, and gives back what became
 * of each that went. One that has its record already only goes: the browser
 * stopped the worker before it was deleted. `except`: one that is on its way
 * to the server just now, whose answer says what becomes of it.
 */
export async function endOverdue(cache: Cache, now: number, except: string | null = null): Promise<{ id: string; state: ShareEnd["state"] }[]> {
  const gone: { id: string; state: ShareEnd["state"] }[] = [];
  for (const [id, description] of await keptShares(cache)) {
    const record = (await readJson(cache, recordKey(id))) as { state?: unknown } | null;
    const cause = overdue(description, now);
    if (id === except || (record === null && cause === null)) continue;
    await finishShare(cache, id, { state: "ended", cause: cause ?? "other" }, now);
    gone.push({ id, state: record?.state === "saved" ? "saved" : "ended" });
  }
  return gone;
}

/** What became of a share that was kept, from its record, or null with none that can be read or whose time is up. */
async function readRecord(cache: Cache, id: string, now: number): Promise<{ account: string | null; state: ShareEnd["state"]; cause: EndCause } | null> {
  const record = (await readJson(cache, recordKey(id))) as { state?: unknown; cause?: unknown } | null;
  if (record === null || (record.state !== "saved" && record.state !== "ended") || isRecordOver(record, now)) return null;
  return { account: accountIn(record), state: record.state, cause: END_CAUSES.find((cause) => cause === record.cause) ?? "other" };
}

/**
 * What a page that is opened for a share can say of it. `new`: no page has
 * shown it yet. `asks`: one has, so the share page asks before it saves it.
 * `kept`: it waits to be saved by itself. `nothing`: it was handled, or its
 * time is up, or it is another account's than `account`.
 */
export type ShareNow = { state: "new" | "asks" | "kept" | "saved" | "nothing" } | { state: "ended"; cause: EndCause };

/** Reads that, and changes nothing. */
export async function shareNow(cache: Cache, id: string, account: string | null, now: number): Promise<ShareNow> {
  const description = await readJson(cache, metaKey(id));
  const record = await readRecord(cache, id, now);
  if (record !== null) {
    // One whose item was deleted after it was saved is as good as handled.
    if (record.account !== account || record.cause === "deleted") return { state: "nothing" };
    return record.state === "saved" ? { state: "saved" } : { state: "ended", cause: record.cause };
  }
  // Read from the one field that says so: a newer version may keep it in a way this one doesn't know.
  if (isKept(description)) {
    // The phone may remember no account: its session ran out, or the same person is about to sign in again.
    if (account !== null && accountIn(description) !== account) return { state: "nothing" };
    const cause = overdue(description, now);
    return cause === null ? { state: "kept" } : { state: "ended", cause };
  }
  const share = readDescription(id, description);
  if (share === null || now - share.receivedAt > MAX_AGE_MS) return { state: "nothing" };
  return { state: share.openedAt === null ? "new" : "asks" };
}

/** Which account is signed in on this phone, or null when it remembers none. */
export async function rememberedAccount(cache: Cache): Promise<string | null> {
  return accountIn(await readJson(cache, ACCOUNT_KEY));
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

/** Whether a record is of a share that wasn't saved, and whose line on home hasn't been dismissed. */
function isUntold(record: unknown): boolean {
  const { state, cause, dismissed } = (record ?? {}) as { state?: unknown; cause?: unknown; dismissed?: unknown };
  return state === "ended" && cause !== "deleted" && dismissed !== true;
}

/**
 * Deletes what is kept to be saved later, shares and what was added on home,
 * where `goes` says so of the account an entry names, or of null for one that
 * names none that can be read. `recordGoes` says it of the shares' records.
 * Shares that wait for "Save or Discard" are left alone.
 *
 * Gives back how many shares of an account went unsaved: those that waited,
 * and those whose record went before home's line about them was dismissed. Of
 * two that empty the phone at once, only the one that deletes a share counts it.
 */
async function dropKept(cache: Cache, now: number, goes: (account: string | null) => boolean, recordGoes: (account: string | null) => boolean): Promise<number> {
  const unsaved = new Map<string, boolean>();
  for (const request of await cache.keys()) {
    const owner = ownerOf(request.url);
    if (owner === "home") {
      const account = (await cache.match(request))?.headers.get(ACCOUNT_HEADER);
      if (goes(isAccountId(account) ? account : null)) await cache.delete(request);
    } else if (owner === "record") {
      const record = await readJson(cache, request);
      const account = accountIn(record);
      // A share that has its record too was about to go: the record knows what became of it.
      if (recordGoes(account) && (await cache.delete(request)) && account !== null) unsaved.set(new URL(request.url).pathname.slice(RECORD_PREFIX.length), isUntold(record) && !isRecordOver(record, now));
    } else if (typeof owner === "object" && owner !== null) {
      const description = await readJson(cache, metaKey(owner.share));
      const account = accountIn(description);
      if (!isKept(description) || !goes(account)) continue;
      if ((await cache.delete(metaKey(owner.share))) && account !== null && !unsaved.has(owner.share)) unsaved.set(owner.share, true);
      await drop(cache, [owner.share]);
    }
  }
  return [...unsaved.values()].filter(Boolean).length;
}

/**
 * Why a session is over on this phone: "Sign out" or "Sign out everywhere"
 * here; ended from elsewhere; its account stopped; or its account deleted.
 */
export const SIGN_OUT_REASONS = ["signed_out", "ended", "stopped", "deleted"] as const;
export type SignOutReason = (typeof SIGN_OUT_REASONS)[number];

/** Every note that sign-outs have left and no sign-in page has read. */
async function notesIn(cache: Cache): Promise<readonly Request[]> {
  return (await cache.keys()).filter(({ url }) => new URL(url).pathname.startsWith(NOTE_KEY));
}

async function dropNotes(cache: Cache): Promise<void> {
  for (const note of await notesIn(cache)) await cache.delete(note);
}

/**
 * Leaves the sign-in page a note (./sign-in-news.ts). One session's end can
 * empty the phone more than once, by the worker and by each open page, also at
 * the same moment. So each leaves a note of its own, which never writes over
 * another's, and `takeNote` adds them up.
 */
async function leaveNote(cache: Cache, count: number, why: SignOutReason): Promise<void> {
  // Someone who signs out here needs no word when nothing went with it. The other two are told, however late the page is opened.
  if (why === "signed_out" && count === 0) return;
  await cache.put(`${NOTE_KEY}/${crypto.randomUUID()}`, asJson({ count, why }));
}

/**
 * A session is over on this phone (USE-389): "Sign out", "Sign out
 * everywhere", one ended from elsewhere, an account stopped or deleted. What
 * is kept for its account goes: the shares, their records, what was added on
 * home, and which account was signed in here. The sign-in page's note says how
 * many shares went, and why (USE-404); after a deletion there is none, and
 * that page has its own line.
 *
 * That account is the one this phone remembers, or else `pageAccount`, the
 * one the page that asks was drawn for. Another account's stay: it may still
 * be told why its shares were never saved. An entry that names no account
 * always goes: it could never be saved, or shown to anyone.
 *
 * With neither, nothing says whose session it was, and no note is left. `why`
 * then decides: a session `ended` from elsewhere isn't over for certain, since
 * the same person may be signing in again (`forgetAccount`), so only what
 * names no account goes. For any other reason every share and everything added
 * on home goes, whichever account it names, because it can only be this
 * account's or an earlier one's; the records that name an account stay, which
 * hold nothing that was shared.
 */
export async function emptyAccount(cache: Cache, pageAccount: string | null, why: SignOutReason, now: number): Promise<void> {
  const account = (await rememberedAccount(cache)) ?? pageAccount;
  const goes = (named: string | null) => named === null || named === account;
  const unsaved = await dropKept(cache, now, why !== "ended" && account === null ? () => true : goes, goes);
  try {
    if (why === "deleted") await dropNotes(cache);
    else if (account !== null) await leaveNote(cache, unsaved, why);
  } finally {
    // Also when the note can't be written, as on a full phone. Only after it, so that a worker stopped in between has left one.
    await cache.delete(ACCOUNT_KEY);
  }
}

/**
 * `account` is signed in on this phone (USE-389), and the phone remembers it:
 * what is shared from now on is for that account. What is kept for any other
 * goes at once. Only the records of its shares stay, which hold nothing that
 * was shared, and each share that still waited gets one, so that its own
 * account can be told (USE-404). The notes that no sign-in page has read go
 * too: they are about an earlier session, and would be told after this one's
 * (USE-403).
 */
export async function signedIn(cache: Cache, account: string, now: number): Promise<void> {
  await dropNotes(cache);
  for (const [id, description] of await keptShares(cache)) {
    if (accountIn(description) !== account) await finishShare(cache, id, { state: "ended", cause: "account_changed" }, now);
  }
  await dropKept(cache, now, (named) => named !== account, () => false);
  await cache.put(ACCOUNT_KEY, asJson({ account }));
}

/** Which account is signed in on this phone is remembered no more. All that is kept stays (USE-389). */
export async function forgetAccount(cache: Cache): Promise<void> {
  await cache.delete(ACCOUNT_KEY);
}

/** Whether this phone keeps a share to be saved later, the record of one, or a sign-out's note, whosever they are. */
export async function keepsShares(cache: Cache): Promise<boolean> {
  if ((await notesIn(cache)).length > 0) return true;
  for (const { url } of await cache.keys()) {
    const owner = ownerOf(url);
    if (owner === "record") return true;
    if (typeof owner === "object" && owner !== null && (await shareState(cache, owner.share)) === "kept") return true;
  }
  return false;
}

/**
 * What the notes of sign-outs say together: their counts added up, and the
 * strongest reason, which is the latest in SIGN_OUT_REASONS. Null for none.
 * Each is deleted as it is read, also one that can't be read, which says
 * nothing. Of two pages that ask at once, one gets it.
 */
export async function takeNote(cache: Cache): Promise<unknown> {
  let count = 0;
  let strongest = -1;
  for (const request of await notesIn(cache)) {
    const note = (await readJson(cache, request)) as { count?: unknown; why?: unknown } | null;
    const why = SIGN_OUT_REASONS.findIndex((one) => one === note?.why);
    if (!(await cache.delete(request)) || typeof note?.count !== "number" || why < 0) continue;
    count += note.count;
    strongest = Math.max(strongest, why);
  }
  return strongest < 0 ? null : { count, why: SIGN_OUT_REASONS[strongest] };
}
