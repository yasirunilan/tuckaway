/**
 * The rows that have just arrived at the top of home (docs/DESIGN.md, look
 * A's moment 6): those drawn now above every row that was drawn before. A row
 * saved here, and one saved elsewhere that home brings in when it reads its
 * first page again, comes in above the rows already there. A page from "Show
 * more" comes in below them, so none of its rows has arrived. The first rows
 * home draws have nothing drawn before them, and are not passed here.
 *
 * When no row drawn before is drawn now, every row has arrived: the first
 * save into an empty home, or a first page read again that has only newer rows.
 */
export function arrivalsOf(before: readonly string[], now: readonly string[]): ReadonlySet<string> {
  const drawn = new Set(before);
  const firstKept = now.findIndex((id) => drawn.has(id));
  return new Set(firstKept === -1 ? now : now.slice(0, firstKept));
}

/** Whether two lists hold the same ids in the same order. */
export function sameIds(one: readonly string[], other: readonly string[]): boolean {
  return one.length === other.length && one.every((id, index) => other[index] === id);
}
