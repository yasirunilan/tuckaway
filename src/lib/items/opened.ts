import { isUuid } from "./cursor";
import { isStored, type ListItem, type TitleSource } from "./summary";

// What the list and the item page tell each other, in this document's memory
// and nowhere else: never in the address, never in storage. A reload, a
// sign-in or a sign-out loads a new document and starts it empty.
//
// It holds four things. Which row was opened, so that "Back" can go one step
// back in history and the list can put focus back on that row, and keep the
// row when home reads its list on the Back from it (USE-161). What the item
// page last saw of an item, so that a row whose item became ready while it
// was open says so on return. Which items the item page deleted (USE-45). And
// when the newest page home has drawn was read (USE-154). The last three are
// kept per account and handed only to the account they were noted for.

export const itemPath = (id: string): string | null => (isUuid(id) ? `/items/${id}` : null);

type Opened = { id: string; path: string; returned: boolean; shown: number };

let opened: Opened | null = null;
let listening = false;
// Each time an item opened from the list is shown, from the list or by a
// step through history onto it, takes the next number, kept as its `shown`.
// Home keeps the item's row only until it has read its list since then
// (USE-161): `readSince` is the last number it has.
let showings = 0;
let readSince = 0;

/** A row was pressed and the app is on its way to that item. */
export function noteOpened(id: string): void {
  const path = itemPath(id);
  if (!path) return;
  opened = { id, path, returned: false, shown: ++showings };
  if (!listening && typeof window !== "undefined") {
    listening = true;
    // A step through history away from the item, by "Back" or by the
    // browser's own buttons. A new navigation to the list (the wordmark)
    // does not fire this. A step onto the item shows it again.
    window.addEventListener("popstate", () => {
      if (!opened) return;
      opened.returned = window.location.pathname !== opened.path;
      if (!opened.returned) opened.shown = ++showings;
    });
  }
}

/** True when the page at `pathname` was opened from the list in this visit, so the list is one step back. */
export function openedFromList(pathname: string): boolean {
  return opened !== null && opened.path === pathname;
}

/**
 * The item last opened from the list in this visit, and when it was last
 * shown, until home has read its list since then: the answer to the Back from
 * the item keeps its row (USE-161). Otherwise null.
 */
export function openedToKeep(): { id: string; shown: number } | null {
  return opened !== null && opened.shown > readSince ? { id: opened.id, shown: opened.shown } : null;
}

/**
 * Home has read its list since the opened item was `shown`, or, with none
 * given, since every time so far: a later Back keeps the row no longer.
 */
export function noteHomeRead(shown = showings): void {
  readSince = Math.max(readSince, shown);
}

/** Once: the path of the item that was opened and has now been returned from through history. Otherwise null. */
export function takeReturnFocus(): string | null {
  if (!opened || !opened.returned) return null;
  // The item stays noted: going forward to it again, "Back" still leads here.
  opened.returned = false;
  return opened.path;
}

/**
 * What a row shows that can change while its item is open. Not the picture
 * link. `titleFrom` goes with the title, so a search row's reason line keeps
 * saying what its new title does not show (USE-50). `unreadable`: the item
 * page found its content can't be read (USE-136), so the row shows the same.
 */
export type SeenRow = Pick<ListItem, "status" | "title" | "site" | "notAnalyzed" | "unreadable"> & { titleFrom: TitleSource };

type Seen = { owner: string; rows: ReadonlyMap<string, SeenRow> };

let seen: Seen | null = null;
const watchers = new Set<() => void>();

/** The item page saw this state of `owner`'s item. Anything noted for another account is dropped first. */
export function noteSeen(owner: string, id: string, row: SeenRow): void {
  const rows = new Map(seen?.owner === owner ? seen.rows : []);
  const before = rows.get(id);
  if (
    before &&
    before.status === row.status &&
    before.title === row.title &&
    before.titleFrom === row.titleFrom &&
    before.site === row.site &&
    before.notAnalyzed === row.notAnalyzed &&
    before.unreadable === row.unreadable
  )
    return;
  rows.set(id, row);
  seen = { owner, rows };
  changed();
}

export function watchSeen(onChange: () => void): () => void {
  watchers.add(onChange);
  return () => watchers.delete(onChange);
}

const NOTHING: ReadonlyMap<string, SeenRow> = new Map();

/** What has been seen of `owner`'s items. Never another account's. */
export function seenFor(owner: string): ReadonlyMap<string, SeenRow> {
  return seen?.owner === owner ? seen.rows : NOTHING;
}

/**
 * The rows with what the item page has since seen of them laid over. A row
 * the server hasn't stored, still saving or not saved, is left alone. Where
 * the title came from is laid over only the rows that carry it: search
 * results. `older` is not laid over: what was seen of a row before the
 * server sent it again (`seenBefore`).
 */
export function withSeen<Row extends ListItem>(rows: Row[], seenRows: ReadonlyMap<string, SeenRow>, older: ReadonlyMap<string, SeenRow> = NOTHING): Row[] {
  if (seenRows.size === 0) return rows;
  return rows.map((row) => {
    const now = seenRows.get(row.id);
    if (!now || now === older.get(row.id) || !isStored(row.status)) return row;
    const { titleFrom, ...shown } = now;
    return "titleFrom" in row ? { ...row, ...shown, titleFrom } : { ...row, ...shown };
  });
}

/** `older`, and what has been seen so far of `rows`, which the server has just sent: theirs is the newer state (USE-154). */
export function seenBefore(older: ReadonlyMap<string, SeenRow>, seenRows: ReadonlyMap<string, SeenRow>, rows: readonly { id: string }[]): ReadonlyMap<string, SeenRow> {
  const next = new Map(older);
  for (const { id } of rows) {
    const row = seenRows.get(id);
    if (row) next.set(id, row);
  }
  return next;
}

// The newest page the server has drawn for home in this visit: whose, and
// when it was read. Kept here and not by home itself, which the router lets
// go of once enough other pages have been opened, and which Back then makes
// again from a page that it has drawn before.
let drawn: { owner: string; at: number } | null = null;

/** Whether a page for `owner`, read by the server at `at`, is newer than any that home has drawn. */
export function newToHome(owner: string, at: number): boolean {
  return drawn?.owner !== owner || at > drawn.at;
}

/** Home has drawn a page for `owner`, read by the server at `at`. */
export function noteDrawn(owner: string, at: number): void {
  if (newToHome(owner, at)) drawn = { owner, at };
}

// Items deleted in this visit, per account, and the "Item deleted." line home
// shows afterwards. Ids only: never a title, an address or anything saved.
// The list and search results drop these rows and their picture links
// without asking the server again, and an item page kept by the router for
// one of them shows "Page not found" when it is shown again.

/**
 * How home shows the line: read out once when the owner came back through
 * history (`announce`, then `announced`), or focused once when home was
 * opened in the item's place (`focus`, then `focused`).
 */
export type DeletedNotice = { owner: string; mode: "announce" | "announced" | "focus" | "focused" };

type Deleted = { owner: string; ids: ReadonlySet<string> };

let deleted: Deleted | null = null;
let notice: DeletedNotice | null = null;
const NO_IDS: ReadonlySet<string> = new Set();

function changed() {
  for (const watcher of watchers) watcher();
}

/** The item page deleted `owner`'s item. Anything noted for another account is dropped first. */
export function noteDeleted(owner: string, id: string, mode: "announce" | "focus"): void {
  if (!isUuid(id)) return;
  deleted = { owner, ids: new Set([...(deleted?.owner === owner ? deleted.ids : []), id]) };
  notice = { owner, mode };
  changed();
}

/** The ids of `owner`'s items deleted in this visit. Never another account's. */
export function deletedFor(owner: string): ReadonlySet<string> {
  return deleted?.owner === owner ? deleted.ids : NO_IDS;
}

/** The line to show on `owner`'s home, if any. */
export function deletedNoticeFor(owner: string): DeletedNotice | null {
  return notice?.owner === owner ? notice : null;
}

/** The line is read out, or has been focused, once; from then on it is only shown. */
export function noticeShown(owner: string): void {
  if (notice?.owner !== owner) return;
  if (notice.mode === "announce") notice = { owner, mode: "announced" };
  else if (notice.mode === "focus") notice = { owner, mode: "focused" };
  else return;
  changed();
}

// Home's other done lines go at the same moments (the invitation to the
// Play test's, USE-174). Each is told every time, whether "Item deleted."
// shows or not.
const goWatchers = new Set<() => void>();

/** Calls `onGo` each time home's done lines go, until the returned function is called. */
export function watchDoneLinesGo(onGo: () => void): () => void {
  goWatchers.add(onGo);
  return () => {
    goWatchers.delete(onGo);
  };
}

/** The line goes: the owner typed a search, saved, asked for more, or left home. */
export function clearDeletedNotice(): void {
  for (const go of [...goWatchers]) go();
  if (!notice) return;
  notice = null;
  changed();
}

/** The rows without those deleted in this visit. */
export function withoutDeleted<Row extends { id: string }>(rows: Row[], ids: ReadonlySet<string>): Row[] {
  return ids.size === 0 ? rows : rows.filter((row) => !ids.has(row.id));
}

/**
 * Where focus goes on home when the item at `path` was deleted and its row is
 * gone: the row that took its place, else the row above, else null (the
 * caller then focuses the empty state or the "No matches" heading). `rows`
 * are the rows as they were, deleted ones included.
 */
export function replacementPath(rows: readonly { id: string }[], path: string, ids: ReadonlySet<string>): string | null {
  const at = rows.findIndex((row) => itemPath(row.id) === path);
  if (at === -1) return null;
  const after = rows.slice(at + 1).find((row) => !ids.has(row.id));
  const before = rows
    .slice(0, at)
    .reverse()
    .find((row) => !ids.has(row.id));
  const next = after ?? before;
  return next ? itemPath(next.id) : null;
}

/** For tests: forget everything. */
export function resetOpened(): void {
  opened = null;
  showings = 0;
  readSince = 0;
  seen = null;
  drawn = null;
  deleted = null;
  notice = null;
}
