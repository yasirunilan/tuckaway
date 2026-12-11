import type { ImportBacklog } from "@/lib/import/backlog";
import type { SlowDown } from "@/lib/limits/slow-down";

import { toCursorTime } from "./cursor";
import type { ItemsPage, ListItem } from "./summary";

// What the home list holds in the browser: the pages loaded so far, and whose
// they are. The list never draws rows held for one account under another:
// `listFor` is asked on every render, and answers with the new account's
// first page the moment the account changes, whatever is still held.

export type ListState = {
  owner: string;
  loaded: ListItem[];
  nextCursor: string | null;
  /** `SlowDown`: "Show more" was turned away for the account's request limits (USE-116). */
  more: "idle" | "loading" | "failed" | "signed_out" | SlowDown;
  /**
   * No imported image waited to be read when these rows were (USE-154). An
   * imported image joins the list once it is read, at the place of when it
   * was uploaded, so while any waits a row can still come in among the ones
   * held. Everything else that is saved joins at the top. Nor is the list
   * settled while it holds rows that were not read again since.
   */
  settled: boolean;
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
  return { owner, loaded: first.items, nextCursor: first.nextCursor, more: "idle", settled: first.importBacklog === null, sent: sentBy(first, added) };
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

/** The ids of `page`, and of the items saved in this visit that belong below it. One still uploading is never left to the server. */
function sentBy(page: ItemsPage, added: readonly ListItem[]): Set<string> {
  const saved = added.filter((item) => item.status !== "uploading");
  return new Set([...page.items, ...below(page, saved)].map((item) => item.id));
}

/**
 * Whether home, shown again by Back, reads on past `page`. It does if the
 * page ends above every row held, because other rows may stand between; and
 * if rows are held below it that others may have come in among.
 */
export function readsOn(held: ListState, owner: string, page: ItemsPage): boolean {
  if (held.owner !== owner) return false;
  const rows = below(page, held.loaded).length;
  return rows > 0 && (!held.settled || rows === held.loaded.length);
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
 * from the top. After Back they stay, and the list is not settled: the
 * person's place comes before a row that far down.
 */
export function withFirstPage(held: ListState, owner: string, first: FirstPage, by: "back" | "link", added: readonly ListItem[] = []): ListState {
  const fresh = startList(owner, first, added);
  if (held.owner !== owner) return fresh;
  const sent = new Set([...held.sent, ...fresh.sent]);
  const rows = below(first, held.loaded);
  const stay = rows.length > 0 && rows.length < held.loaded.length && (held.settled || by === "back");
  return stay ? { ...held, loaded: [...first.items, ...rows], settled: held.settled && fresh.settled, sent } : { ...fresh, sent };
}

/** A later page for `owner`, added below. A page that arrives for an account no longer shown is dropped. */
export function appendPage(held: ListState, owner: string, page: ItemsPage): ListState {
  if (held.owner !== owner) return held;
  const seen = new Set(held.loaded.map((item) => item.id));
  const sent = new Set([...held.sent, ...page.items.map((item) => item.id)]);
  return { ...held, loaded: [...held.loaded, ...page.items.filter((item) => !seen.has(item.id))], nextCursor: page.nextCursor, more: "idle", sent };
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
