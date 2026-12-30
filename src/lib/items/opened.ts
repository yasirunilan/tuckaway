import { isUuid } from "./cursor";
import { resetItemFrame } from "./item-frame";
import { forgetHome } from "./kept-home";
import { isStored, type ItemKind, type ListItem, type TitleSource } from "./summary";

// What the list and the item page tell each other, in this document's memory
// and nowhere else: never in the address, never in storage. A reload, a
// sign-in or a sign-out loads a new document and starts it empty.
//
// It holds eight things. Which row was opened, so that "Back" can go one step
// back in history, and home keeps the row when it reads its list on the Back
// from it (USE-161). The words that row's item page will show as its
// heading, for that page's first frame at the tap (USE-313). The shape of
// each picture a tapped row or the item page has shown (USE-338). Which control
// on home led away from it, so that a step back through history puts focus
// on it again (USE-188). What the item page last saw of an item, so that a
// row whose item became ready while it was open says so on return. Which
// items the item page deleted (USE-45), and which it found gone (USE-201).
// And when the newest page home has drawn was read (USE-154). The last four
// are kept per account and handed only to the account they were noted for.

export const itemPath = (id: string): string | null => (isUuid(id) ? `/items/${id}` : null);

/** Whether `href` is an item's address, as a row of home links to it. */
export const isItemPath = (href: string): boolean => href.startsWith("/items/") && itemPath(href.slice("/items/".length)) === href;

const HOME = "/";

type Opened = { id: string; path: string; shown: number };

let opened: Opened | null = null;
let listening = false;

/**
 * What a row hands the item page at a tap (USE-313): the words its heading
 * will show, worked out by the server for this row (`ListItem.heading`), for
 * that one item. The item page's first frame draws them until the server's
 * answer replaces them. Never in the address, the history entry or storage.
 */
export type HandOff = { id: string; kind: ItemKind; heading: string; unreadable: boolean };

let handOff: HandOff | null = null;
// Each time an item opened from the list is shown, from the list or by a
// step through history onto it, takes the next number, kept as its `shown`.
// Home keeps the item's row only until it has read its list since then
// (USE-161): `readSince` is the last number it has.
let showings = 0;
let readSince = 0;

// The address each of home's history entries was last left for, by a link on
// home: the control that a step back to that entry puts focus on (USE-188).
// An item's address stands for its row. And how far down home was scrolled
// then, in pixels (USE-397). Keyed by the browser's own key for the entry, so
// that two visits to home in one history keep a note each; where the browser
// has no Navigation API, one note stands for all of them.
const leftBy = new Map<string, { href: string; scrolled: number }>();
// The entry the last step through history landed on, until home takes it.
let traversed: { key: string; path: string } | null = null;

/** The browser's key for the history entry on screen, or "" where it has no Navigation API. */
function entryKey(): string {
  const key = (window as { navigation?: { currentEntry?: { key?: unknown } | null } }).navigation?.currentEntry?.key;
  return typeof key === "string" ? key : "";
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  // A step through history, by "Back", Forward or the browser's own buttons.
  // A link, such as the wordmark, does not fire this.
  window.addEventListener("popstate", () => {
    // A page reached through history is not the one a row was tapped for.
    handOff = null;
    traversed = { key: entryKey(), path: window.location.pathname };
    // A step onto the item that was opened shows it again.
    if (opened && window.location.pathname === opened.path) opened.shown = ++showings;
  });
}

/**
 * A link on home is on its way to `href`: a step back through history to
 * this entry of home puts focus on that link again (USE-188). Nothing is
 * noted for a link on any other page.
 */
export function noteLeftBy(href: string): void {
  if (typeof window === "undefined" || window.location.pathname !== HOME) return;
  leftBy.set(entryKey(), { href, scrolled: window.scrollY });
  // What home is left for now is newer than any step that brought it here.
  traversed = null;
  listen();
}

/**
 * A row was pressed and the app is on its way to that item. `row`: what it
 * hands the item page for its first frame (USE-313), from home and search
 * only. Any earlier hand-off goes. Kept only in the browser: on the server
 * this memory would be every request's.
 */
export function noteOpened(id: string, row?: Pick<ListItem, "kind" | "heading" | "unreadable">): void {
  handOff = null;
  const path = itemPath(id);
  if (!path) return;
  if (row && row.heading !== null && typeof window !== "undefined") handOff = { id, kind: row.kind, heading: row.heading, unreadable: row.unreadable };
  opened = { id, path, shown: ++showings };
  noteLeftBy(path);
  listen();
}

/** What the row tapped for item `id` handed its page, or null: none, another item's, or on the server. */
export function handOffFor(id: string): HandOff | null {
  if (typeof window === "undefined") return null;
  return handOff?.id === id ? handOff : null;
}

/** The item page `id` has been drawn: what the row handed it is used up. */
export function dropHandOff(id: string): void {
  if (handOff?.id === id) handOff = null;
}

// The shape of each picture shown in this visit, by its item's id (USE-338):
// the item page gives a picture's box its shape before the picture arrives.
// Worked out from the picture, so it is content: kept here only, and never
// stored, sent or logged. Not part of `HandOff`, which is used up before the
// box is drawn and goes on Forward.
const shapes = new Map<string, PictureShape>();

/** A picture's width and height, in whole pixels: only their ratio is used. */
export type PictureShape = { width: number; height: number };

/** The picture of item `id` is `width` by `height`. Nothing is noted for one not loaded, whose sides read 0, or on the server. */
export function notePictureShape(id: string, width: number, height: number): void {
  if (typeof window === "undefined" || !isUuid(id)) return;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return;
  shapes.set(id, { width, height });
}

/** The shape last noted for the picture of item `id`, or null: none, or on the server. */
export function pictureShapeFor(id: string): PictureShape | null {
  if (typeof window === "undefined") return null;
  return shapes.get(id) ?? null;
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

/**
 * Once for each step through history onto home: the address that this entry
 * of home was last left for by one of its links (USE-188), an item's for the
 * row that was opened. Otherwise null, as when home is reached by a link.
 */
export function takeReturnFocus(): string | null {
  if (typeof window === "undefined" || window.location.pathname !== HOME) return null;
  const step = traversed;
  if (!step || step.path !== HOME || step.key !== entryKey()) return null;
  traversed = null;
  // The note stays: going forward again and back, focus goes there again.
  return leftBy.get(step.key)?.href ?? null;
}

/** How far down home was scrolled when the entry on screen was last left by one of its links, or null if it never was (USE-397). */
export function scrolledWhenLeft(): number | null {
  return leftBy.get(entryKey())?.scrolled ?? null;
}

/**
 * What a row shows that can change while its item is open. Not the picture
 * link. `titleFrom` goes with the title, so a search row's reason line keeps
 * saying what its new title does not show (USE-50). `unreadable`: the item
 * page found its content can't be read (USE-136), so the row shows the same.
 */
export type SeenRow = Pick<ListItem, "status" | "title" | "site" | "notAnalyzed" | "unreadable" | "heading"> & { titleFrom: TitleSource };

type Seen = { owner: string; rows: ReadonlyMap<string, SeenRow> };

let seen: Seen | null = null;
const watchers = new Set<() => void>();

/**
 * The item page saw this state of `owner`'s item, or home's ask about its
 * waiting rows did (USE-336). Anything noted for another account is dropped
 * first. A state equal to the one noted is kept as it was, so nothing draws
 * again, unless it is `fresh`: read from the server just now, and so newer
 * than any page home has drawn since the one it equals (`seenBefore`). Home's
 * ask notes each finished row fresh: an item that finished, was sent back to
 * wait in another tab, and finished the same way again, is then shown
 * finished, not as the waiting row a first page read in between drew.
 */
export function noteSeen(owner: string, id: string, row: SeenRow, options: { fresh?: boolean } = {}): void {
  const rows = new Map(seen?.owner === owner ? seen.rows : []);
  const before = rows.get(id);
  if (
    !options.fresh &&
    before &&
    before.status === row.status &&
    before.title === row.title &&
    before.titleFrom === row.titleFrom &&
    before.site === row.site &&
    before.notAnalyzed === row.notAnalyzed &&
    before.unreadable === row.unreadable &&
    before.heading === row.heading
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

/**
 * The item page, or a row's Delete, deleted `owner`'s item. Anything noted
 * for another account is dropped first. With no `mode`, the item goes and
 * the line stays as it is: home itself was left with the delete out, and
 * shows the line once it is shown again (USE-351).
 */
export function noteDeleted(owner: string, id: string, mode: "announce" | "focus" | null): void {
  if (!isUuid(id)) return;
  deleted = { owner, ids: new Set([...(deleted?.owner === owner ? deleted.ids : []), id]) };
  if (mode) notice = { owner, mode };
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

// Items the item page found gone, deleted elsewhere, by an answer that said
// so: a save, "Check now" or any other (USE-201). Per account and ids only,
// read by the item page alone, so its page shows "Page not found" when it is
// drawn again, whether the router shows the kept one or draws it afresh.
// Home is not told: it reads its first page again when it is shown, and no
// "Item deleted." line goes with it.
let gone: Deleted | null = null;
const idsOf = (noted: Deleted | null, owner: string): ReadonlySet<string> => (noted?.owner === owner ? noted.ids : NO_IDS);

/** The item page found `owner`'s item gone. Anything noted for another account is dropped first. */
export function noteGone(owner: string, id: string): void {
  if (!isUuid(id) || idsOf(gone, owner).has(id)) return;
  gone = { owner, ids: new Set([...idsOf(gone, owner), id]) };
  changed();
}

/** The ids of `owner`'s items found gone in this visit. Never another account's. */
export function goneFor(owner: string): ReadonlySet<string> {
  return idsOf(gone, owner);
}

/** The rows without those deleted in this visit. */
export function withoutDeleted<Row extends { id: string }>(rows: Row[], ids: ReadonlySet<string>): Row[] {
  return ids.size === 0 ? rows : rows.filter((row) => !ids.has(row.id));
}

/**
 * Where focus goes on home when the row of the item at `path` is gone,
 * deleted or folded into the import row (USE-188): the row that took its
 * place, else the row above, else null (the caller then focuses the empty
 * state or the "No matches" heading). `rows` are the rows as they were, gone
 * ones included; `ids` are those that are gone.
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

/** For tests: forget everything, home's kept copy too. */
export function resetOpened(): void {
  forgetHome();
  resetItemFrame();
  opened = null;
  handOff = null;
  shapes.clear();
  leftBy.clear();
  traversed = null;
  showings = 0;
  readSince = 0;
  seen = null;
  drawn = null;
  deleted = null;
  notice = null;
  gone = null;
}
