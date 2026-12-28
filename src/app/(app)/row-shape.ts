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
  "relative flex min-h-16 gap-3 px-4 pt-3.5 pb-[calc(0.875rem+1px)] md:px-3 " +
  "after:pointer-events-none after:absolute after:inset-x-4 after:bottom-0 after:border-b after:border-border last:after:hidden md:after:inset-x-3";
