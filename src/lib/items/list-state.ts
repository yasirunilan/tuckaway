import type { ImportBacklog } from "@/lib/import/backlog";
import type { SlowDown } from "@/lib/limits/slow-down";

import { toCursorTime } from "./cursor";
import { isStored, type ItemsPage, type ListItem } from "./summary";

// What the home list holds in the browser: the pages loaded so far, and whose
// they are. The list never draws rows held for one account under another:
// `listFor` is asked on every render, and answers with the new account's
// first page the moment the account changes, whatever is still held.

export type ListState = {
  owner: string;
  loaded: ListItem[];
  nextCursor: string | null;
  /**
   * `SlowDown`: "Show more" was turned away for the account's request limits (USE-116).
   * `session_busy`: Tuckaway was busy (USE-162); "Try again" asks for the same page.
   */
  more: "idle" | "loading" | "failed" | "signed_out" | "session_busy" | SlowDown;
  /**
   * Home was shown again and its read was turned away for the account's
   * request limits (USE-303), so what was saved elsewhere may be missing from
   * the rows. Null once the list is read.
   */
  turnedAway: SlowDown | null;
  /**
   * The imported images that waited when the rows within Back's reach were
   * last read (decision 214): null for none, undefined when that is not
   * known. An imported image joins the list once it is read, at the place of
   * when it was uploaded, so a row can come in among the ones held only once
   * one has been read since (`joinedSince`). Everything else that is saved
   * joins at the top.
   */
  readUnder: ImportBacklog | null | undefined;
  /**
   * No row can be missing among the rows held. False once imported images
   * were read while rows stayed further down than Back reads again: a link
   * to home then starts over.
   */
  whole: boolean;
  /**
   * The items the server's list answers for: every one it has sent, and those
   * saved in this visit that belong further down than it has sent. One that
   * is not among `loaded` is then not drawn from this visit's saves either.
   */
  sent: ReadonlySet<string>;
};

/** A first page, with the imported images that waited when it was read. Left out: not known. */
type FirstPage = ItemsPage & { importBacklog?: ImportBacklog | null };

/** `added`: the items saved in this visit, as they are drawn. */
export function startList(owner: string, first: FirstPage, added: readonly ListItem[] = []): ListState {
  return { owner, loaded: first.items, nextCursor: first.nextCursor, more: "idle", turnedAway: null, readUnder: first.importBacklog, whole: true, sent: sentBy(first, added) };
}

/**
 * Whether a row can have come in among rows read while `before` waited, now
 * that `now` waits (decision 214). Only an imported image joins below the
 * top, and only once it is read. With none waiting before, none can: a batch
 * started since is newer than every row held, so its images join above them.
 * Otherwise nothing came in only when every part is as it was: a read takes
 * one off `waiting`, a batch that ends takes its images off `total`, and one
 * that starts changes `latest`. Not known, on either side, counts as a change.
 */
export function joinedSince(before: ImportBacklog | null | undefined, now: ImportBacklog | null | undefined): boolean {
  if (before === null) return false;
  if (before === undefined || now === undefined || now === null) return true;
  return before.waiting !== now.waiting || before.total !== now.total || before.latest !== now.latest;
}

/** The state to draw for `owner`: what is held if it is theirs, otherwise their first page and nothing else. */
export function listFor(held: ListState, owner: string, first: FirstPage): ListState {
  return held.owner === owner ? held : startList(owner, first);
}

/** Where a row stands in the list, as the database orders rows (./list.ts): the greater place comes first. */
const place = (item: ListItem) => `${toCursorTime(item.createdAt) ?? item.createdAt}~${item.id}`;

/** The rows of `rows` whose place is further down the list than `page` ends. */
function below(page: ItemsPage, rows: readonly ListItem[]): ListItem[] {
  const last = page.items.at(-1);
  if (page.nextCursor === null || !last) return [];
  const end = place(last);
  return rows.filter((item) => place(item) < end);
}

/** The items of `added` that the server has stored. One still saving, or not saved, is never left to the server. */
const stored = (added: readonly ListItem[]) => added.filter((item) => isStored(item.status));

/** The ids of `page`, and of the items saved in this visit that belong below it, by their time. */
function sentBy(page: ItemsPage, added: readonly ListItem[]): Set<string> {
  return new Set([...page.items, ...below(page, stored(added))].map((item) => item.id));
}

/**
 * `page` with the held row of the item that the person opened, `opened`, in
 * its place, when the page has left it out and its place is within the
 * page. After "Analyze this" or "Try again" an imported image waits to be
 * read again, and the server's list then counts it in the import row, not as
 * a row; nor does a row deleted in another tab come. The row stays where the
 * person left it, with focus on it, for the Back from its item only: the next
 * time home is read, it goes (USE-161).
 */
function withOpened<Page extends ItemsPage>(page: Page, held: ListState, opened: string | null): Page {
  const row = opened === null ? undefined : held.loaded.find((item) => item.id === opened);
  if (!row || page.items.some((item) => item.id === opened)) return page;
  // Further down, it is among the rows that stay, or the list starts over.
  if (below(page, [row]).length > 0) return page;
  const at = page.items.findIndex((item) => place(item) < place(row));
  return { ...page, items: at === -1 ? [...page.items, row] : [...page.items.slice(0, at), row, ...page.items.slice(at)] };
}

/**
 * Whether home, shown again by Back, reads on past `page`. It does if the
 * page ends above every row held, because other rows may stand between; and
 * if rows are held below it that an imported image read since may have come
 * in among (`joinedSince`). Otherwise the first page is enough, however long
 * the list (decision 214).
 */
export function readsOn(held: ListState, owner: string, page: FirstPage): boolean {
  if (held.owner !== owner) return false;
  const rows = below(page, held.loaded).length;
  return rows > 0 && (rows === held.loaded.length || joinedSince(held.readUnder, page.importBacklog));
}

/**
 * The first page read again for `owner`, when home is shown again (USE-154).
 * Its rows take the place of the ones held in its stretch of the list: a new
 * one is added, and one deleted meanwhile goes. The rows further down, from
 * "Show more", stay, because the person may be among them.
 *
 * If the page ends above every row held, the list starts over from it: the
 * rows between the two are not known. If a row may have come in among those
 * held below it, the list starts over for a link to home, which shows it
 * from the top. After Back they stay, and the list is no longer whole: the
 * person's place comes before a row that far down. The rows that stay are
 * from then on held as read under the page's imported images (`readUnder`):
 * Back has read on as far as it reaches when any had been read.
 *
 * `added`, for a link: the items saved in this visit, as they are drawn.
 * After Back: those the server had stored when home asked for the page. The
 * page answers for each of these, whatever the device's clock said when it
 * was saved: one it leaves out is further down, or was deleted meanwhile.
 * `opened`, after the Back from it: the item the person opened (`withOpened`).
 *
 * Read, the list is behind no longer, and after Back "Show more" is there
 * again where the day's line had taken its place: the limit is over
 * (USE-303). A link says nothing of the limit, since page loads aren't
 * counted, so then the day's line stays.
 */
export function withFirstPage(held: ListState, owner: string, first: FirstPage, by: "back" | "link", added: readonly ListItem[] = [], opened: string | null = null): ListState {
  if (held.owner !== owner) return startList(owner, first, added);
  const page = by === "back" ? withOpened(first, held, opened) : first;
  const fresh = by === "back" ? { ...startList(owner, page), sent: new Set([...page.items, ...stored(added)].map((item) => item.id)) } : startList(owner, page, added);
  const sent = new Set([...held.sent, ...fresh.sent]);
  const rows = below(page, held.loaded);
  const joined = joinedSince(held.readUnder, page.importBacklog);
  const stay = rows.length > 0 && rows.length < held.loaded.length && (by === "back" || (held.whole && !joined));
  if (!stay) return { ...fresh, sent };
  const more = by === "back" && isForTheDay(held.more) ? "idle" : held.more;
  return { ...held, loaded: [...page.items, ...rows], more, turnedAway: null, readUnder: page.importBacklog, whole: held.whole && !joined, sent };
}

const isForTheDay = (more: ListState["more"]) => typeof more === "object" && more.forTheDay;

/**
 * Home was shown again and its read was turned away for the account's request
 * limits (USE-303): the rows stay, and home says so above them.
 *
 * For the day, "Show more" and "Try again" would be turned away too, so the
 * day's line takes their place. Not while a press waits: its own answer says
 * the same. "Sign in again" is no such button, and stays. For the minute they
 * stay too, and a day's line still there from before goes: the server gives
 * the longer wait, so that day's limit is over.
 */
export function turnAway(held: ListState, owner: string, slowDown: SlowDown): ListState {
  if (held.owner !== owner) return held;
  const { more } = held;
  if (!slowDown.forTheDay) return { ...held, turnedAway: slowDown, more: isForTheDay(more) ? "idle" : more };
  return { ...held, turnedAway: slowDown, more: more === "loading" || more === "signed_out" ? more : slowDown };
}

/** A later page for `owner`, added below. A page that arrives for an account no longer shown is dropped. The limit that turned home away is over (USE-303). */
export function appendPage(held: ListState, owner: string, page: ItemsPage): ListState {
  if (held.owner !== owner) return held;
  const seen = new Set(held.loaded.map((item) => item.id));
  const sent = new Set([...held.sent, ...page.items.map((item) => item.id)]);
  return { ...held, loaded: [...held.loaded, ...page.items.filter((item) => !seen.has(item.id))], nextCursor: page.nextCursor, more: "idle", turnedAway: null, sent };
}

export function setMore(held: ListState, owner: string, more: ListState["more"]): ListState {
  return held.owner === owner ? { ...held, more } : held;
}

/**
 * The rows to draw: what was saved in this visit and the server's list does
 * not answer for yet, then what the server sent. An item in both is shown once.
 */
export function rowsOf(list: ListState, added: ListItem[]): ListItem[] {
  return [...added.filter((item) => !list.sent.has(item.id)), ...list.loaded];
}
