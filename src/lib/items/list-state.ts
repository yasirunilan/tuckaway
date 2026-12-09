import type { SlowDown } from "@/lib/limits/slow-down";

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
};

export function startList(owner: string, first: ItemsPage): ListState {
  return { owner, loaded: first.items, nextCursor: first.nextCursor, more: "idle" };
}

/** The state to draw for `owner`: what is held if it is theirs, otherwise their first page and nothing else. */
export function listFor(held: ListState, owner: string, first: ItemsPage): ListState {
  return held.owner === owner ? held : startList(owner, first);
}

/** A later page for `owner`, added below. A page that arrives for an account no longer shown is dropped. */
export function appendPage(held: ListState, owner: string, page: ItemsPage): ListState {
  if (held.owner !== owner) return held;
  const seen = new Set(held.loaded.map((item) => item.id));
  return { owner, loaded: [...held.loaded, ...page.items.filter((item) => !seen.has(item.id))], nextCursor: page.nextCursor, more: "idle" };
}

export function setMore(held: ListState, owner: string, more: ListState["more"]): ListState {
  return held.owner === owner ? { ...held, more } : held;
}

/** The rows to draw: what was saved in this visit, then what the server sent. An item in both is shown once. */
export function rowsOf(list: ListState, added: ListItem[]): ListItem[] {
  const loadedIds = new Set(list.loaded.map((item) => item.id));
  return [...added.filter((item) => !loadedIds.has(item.id)), ...list.loaded];
}
