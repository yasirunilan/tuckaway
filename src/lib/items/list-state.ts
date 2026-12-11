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
   * held. Everything else that is saved joins at the top.
   */
  settled: boolean;
};

/** A first page, with the imported images that waited when it was read. Left out: not known. */
type FirstPage = ItemsPage & { importBacklog?: ImportBacklog | null };

export function startList(owner: string, first: FirstPage): ListState {
  return { owner, loaded: first.items, nextCursor: first.nextCursor, more: "idle", settled: first.importBacklog === null };
}

/** The state to draw for `owner`: what is held if it is theirs, otherwise their first page and nothing else. */
export function listFor(held: ListState, owner: string, first: FirstPage): ListState {
  return held.owner === owner ? held : startList(owner, first);
}

/** Where a row stands in the list, as the database orders rows (./list.ts): the greater place comes first. */
const place = (item: ListItem) => `${toCursorTime(item.createdAt) ?? item.createdAt}~${item.id}`;

/** The rows held further down than `page` ends. None if it ends above them all: the list then starts over from it. */
function heldBelow(held: ListState, page: ItemsPage): ListItem[] {
  const last = page.items.at(-1);
  if (page.nextCursor === null || !last) return [];
  const end = place(last);
  const below = held.loaded.filter((item) => place(item) < end);
  return below.length === held.loaded.length ? [] : below;
}

/**
 * Whether home, shown again, has to read on past `page` to hold every row:
 * rows are held below it, and others may have come in among them.
 */
export function readsOn(held: ListState, owner: string, page: ItemsPage): boolean {
  return held.owner === owner && !held.settled && heldBelow(held, page).length > 0;
}

/**
 * The first page read again for `owner`, when home is shown again (USE-154).
 * Its rows take the place of the ones held in its stretch of the list: a new
 * one is added, and one deleted meanwhile goes. The rows further down, from
 * "Show more", stay, because the person may be among them. The list starts
 * over from the page where a row could be missed: if so much was saved that
 * the page ends above the rows held, or if one may have come in among the
 * rows held below it.
 */
export function withFirstPage(held: ListState, owner: string, first: FirstPage): ListState {
  const fresh = startList(owner, first);
  const below = held.owner === owner && held.settled ? heldBelow(held, first) : [];
  return below.length === 0 ? fresh : { ...held, loaded: [...first.items, ...below], settled: fresh.settled };
}

/** A later page for `owner`, added below. A page that arrives for an account no longer shown is dropped. */
export function appendPage(held: ListState, owner: string, page: ItemsPage): ListState {
  if (held.owner !== owner) return held;
  const seen = new Set(held.loaded.map((item) => item.id));
  return { ...held, loaded: [...held.loaded, ...page.items.filter((item) => !seen.has(item.id))], nextCursor: page.nextCursor, more: "idle" };
}

export function setMore(held: ListState, owner: string, more: ListState["more"]): ListState {
  return held.owner === owner ? { ...held, more } : held;
}

/** The rows to draw: what was saved in this visit, then what the server sent. An item in both is shown once. */
export function rowsOf(list: ListState, added: ListItem[]): ListItem[] {
  const loadedIds = new Set(list.loaded.map((item) => item.id));
  return [...added.filter((item) => !loadedIds.has(item.id)), ...list.loaded];
}
