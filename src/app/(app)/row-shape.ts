// The shape of a row of home's lists, of search results and of the share
// page's saved row (docs/DESIGN.md, "Item row"), shared with the import row
// and the loading rows, so they line up.
//
// The hairline between two rows stops 16px from each edge on a phone, and
// lines up with the row's text from 768px (USE-320). A border can't stop
// short of the row's edges, so it is drawn over the row's last pixel, which
// the bottom padding keeps for it. A list's last row has none, and keeps the
// pixel, so no row changes height when one is added or taken away below it.
// It lies under the row's link and under a swiped Delete.
export const ROW_SHAPE =
  "relative flex min-h-16 gap-3 px-4 pt-4 pb-[calc(1rem+1px)] md:px-3 " +
  "after:pointer-events-none after:absolute after:inset-x-4 after:bottom-0 after:border-b after:border-border last:after:hidden md:after:inset-x-3";

/**
 * The space a Delete takes at a row's end with a mouse or trackpad, for a row
 * that has none (`DeleteSpace`) and for the loading rows. On a very narrow
 * row it is under the picture: "On a very narrow row", src/app/globals.css.
 */
export const DELETE_SPACE = "hidden shrink-0 fine:block fine:size-[48px]";
