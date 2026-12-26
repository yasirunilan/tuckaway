import { UNREADABLE_TITLE, type ItemKind, type ListItem } from "./summary";

// What a row's Delete is named, and what its confirmation is told about the
// item (USE-214, docs/DESIGN.md "Delete from a row"). The name and the
// title line await the owner's approval, so each is decided in one place.

/**
 * Whether the row Delete's name carries the row's title, as text inside the
 * button: "Delete Train times from the station board" (the designer's
 * recommendation). False is the fallback the owner may choose instead: the
 * plain name "Delete", which then relies on coming right after its row.
 */
export const NAME_HAS_TITLE = true;

/** What the confirmation needs of an item, whether it is opened from the item page or from a row. */
export type SheetItem = {
  id: string;
  kind: ItemKind;
  status: "pending" | "ready" | "failed";
  skipAi: boolean;
  /** The sheet's title line. Plain text, drawn as a text node. */
  title: string;
};

/** The title a row shows, which its Delete's name and its confirmation use. */
export function rowTitle(row: Pick<ListItem, "title" | "unreadable">): string {
  return row.unreadable ? UNREADABLE_TITLE : row.title;
}

/**
 * The confirmation for a row's item, fixed as it opens from what the row
 * knows then. Null for a row still saving or not saved (USE-172), which has
 * no Delete.
 *
 * The title line is the row's own title, as the row shows it (decision 4):
 * for a link or a note saved without a title, the address or the note's
 * first words, where the item page's sheet shows the host or "Note". The
 * alternative, the item page's words, needs to know where a home row's title
 * came from: search rows carry that as `titleFrom`, and home rows would carry
 * it the same way from `toListItem`, with this line then following
 * `detailTitle`.
 *
 * A row's `notAnalyzed` is the item's "don't analyze": the database keeps
 * every item saved that way ready (the insert triggers, and the worker's
 * failure path in 20261220130000_read_failure.sql), so the flag never hides
 * behind a waiting or failed status.
 */
export function sheetItemOf(row: ListItem): SheetItem | null {
  if (row.status === "saving" || row.status === "not_saved") return null;
  return { id: row.id, kind: row.kind, status: row.status, skipAi: row.notAnalyzed, title: rowTitle(row) };
}
