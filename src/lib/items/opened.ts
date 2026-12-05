import { isUuid } from "./cursor";
import type { ListItem } from "./summary";

// What the list and the item page tell each other, in this document's memory
// and nowhere else: never in the address, never in storage. A reload, a
// sign-in or a sign-out loads a new document and starts it empty.
//
// It holds two things. Which row was opened, so that "Back" can go one step
// back in history and the list can put focus back on that row. And what the
// item page last saw of an item, so that a row whose item became ready while
// it was open says so on return. The second is kept per account and handed
// only to the account it was noted for.

export const itemPath = (id: string): string | null => (isUuid(id) ? `/items/${id}` : null);

type Opened = { id: string; path: string; returned: boolean };

let opened: Opened | null = null;
let listening = false;

/** A row was pressed and the app is on its way to that item. */
export function noteOpened(id: string): void {
  const path = itemPath(id);
  if (!path) return;
  opened = { id, path, returned: false };
  if (!listening && typeof window !== "undefined") {
    listening = true;
    // A step through history away from the item, by "Back" or by the
    // browser's own buttons. A new navigation to the list (the wordmark)
    // does not fire this.
    window.addEventListener("popstate", () => {
      if (opened) opened.returned = window.location.pathname !== opened.path;
    });
  }
}

/** True when the page at `pathname` was opened from the list in this visit, so the list is one step back. */
export function openedFromList(pathname: string): boolean {
  return opened !== null && opened.path === pathname;
}

/** Once: the path of the item that was opened and has now been returned from through history. Otherwise null. */
export function takeReturnFocus(): string | null {
  if (!opened || !opened.returned) return null;
  // The item stays noted: going forward to it again, "Back" still leads here.
  opened.returned = false;
  return opened.path;
}

/** What a row shows that can change while its item is open. Not the picture link. */
export type SeenRow = Pick<ListItem, "status" | "title" | "site" | "notAnalyzed">;

type Seen = { owner: string; rows: ReadonlyMap<string, SeenRow> };

let seen: Seen | null = null;
const watchers = new Set<() => void>();

/** The item page saw this state of `owner`'s item. Anything noted for another account is dropped first. */
export function noteSeen(owner: string, id: string, row: SeenRow): void {
  const rows = new Map(seen?.owner === owner ? seen.rows : []);
  const before = rows.get(id);
  if (before && before.status === row.status && before.title === row.title && before.site === row.site && before.notAnalyzed === row.notAnalyzed) return;
  rows.set(id, row);
  seen = { owner, rows };
  for (const watcher of watchers) watcher();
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

/** The rows with what the item page has since seen of them laid over. An image still uploading is left alone. */
export function withSeen<Row extends ListItem>(rows: Row[], seenRows: ReadonlyMap<string, SeenRow>): Row[] {
  if (seenRows.size === 0) return rows;
  return rows.map((row) => {
    const now = seenRows.get(row.id);
    return now && row.status !== "uploading" ? { ...row, ...now } : row;
  });
}

/** For tests: forget everything. */
export function resetOpened(): void {
  opened = null;
  seen = null;
}
