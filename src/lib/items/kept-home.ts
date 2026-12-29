import type { BudgetStatus } from "@/lib/budget/status";
import type { ImportBacklog } from "@/lib/import/backlog";
import type { DataBudget } from "@/lib/limits/data-budget";
import type { KeptSearch } from "@/lib/search/state";

import type { ListState } from "./list-state";
import type { SeenRow } from "./opened";

// Home's copy of what it shows, in this document's memory and nowhere else:
// never in the address, never in storage, never in the history entry. A
// reload, a sign-in or a sign-out loads a new document and starts it empty.
//
// The router keeps 3 routes. Once it lets home go, Back or Forward makes home
// again from the first page the server drew it with. That home starts from
// this copy instead, in its first render, so that it has the rows, and the
// height, it had when it was left, and the browser puts the view back where
// it was, as it does for a kept home (USE-193). The search goes with the rows
// (USE-249).
//
// It is a copy: home's own state stays the one source, and the copy holds the
// same objects. It is for one account. It is handed to no other, keeping
// another account's list or search starts a new one, and it is dropped once
// the page is out of date.

/** What home shows besides the rows: the import row, its estimate, the paused notice, and the image allowance's. */
export type Around = { owner: string; importBacklog: ImportBacklog | null; budget: BudgetStatus | null; importPace: BudgetStatus["importPace"]; dataBudget: DataBudget | null };

/**
 * Everything a home made again starts from, together: a kept row with an
 * empty `older` would show a state the item page saw before the server's
 * newer one.
 */
export type KeptHome = {
  list: ListState;
  /** What the item page had seen of the rows before the server sent them. */
  older: ReadonlyMap<string, SeenRow>;
  around: Around;
  /** Null when no search was noted for this copy. */
  search: KeptSearch | null;
};

type Copy = { owner: string; home: Omit<KeptHome, "search"> | null; search: KeptSearch | null };

let copy: Copy | null = null;

/** Home for `owner` holds this now. */
export function keepHome(owner: string, list: ListState, older: ReadonlyMap<string, SeenRow>, around: Around): void {
  copy = { owner, home: { list, older, around }, search: copy?.owner === owner ? copy.search : null };
}

/** Home's search for `owner` holds this now (USE-249). */
export function noteHomeSearch(owner: string, search: KeptSearch): void {
  copy = { owner, home: copy?.owner === owner ? copy.home : null, search };
}

/** Home for `owner` is hidden or let go of at `at`, with the search it noted last (USE-326). */
export function noteHomeLeft(owner: string, at: number): void {
  if (copy?.owner === owner && copy.search) copy = { ...copy, search: { ...copy.search, leftAt: at } };
}

/**
 * What home for `owner` last held, or null. Never another account's. A "Show
 * more" still on its way comes back as not asked: its reply went to the home
 * that was let go, and the next press asks for the same page.
 */
export function keptHome(owner: string): KeptHome | null {
  if (copy?.owner !== owner || !copy.home) return null;
  const { list, older, around } = copy.home;
  return { list: list.more === "loading" ? { ...list, more: "idle" } : list, older, around, search: copy.search };
}

/** The page is out of date: nothing kept is drawn again. */
export function forgetHome(): void {
  copy = null;
}
