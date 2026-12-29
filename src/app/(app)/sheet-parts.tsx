import { ICON_BUTTON } from "@/components/button";
import { CloseIcon } from "@/components/icons";

// What every sheet shares (USE-320; docs/DESIGN.md, look A's "Sheet").

const PADDING = "relative px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] md:p-6";

/** Around the content of a sheet that a tap on the dimmed page closes: room for the handle, kept while the sheet works and has none. */
export const SHEET_BODY = `${PADDING} pt-[32px]`;
/** Around the content of a sheet that never has a handle, such as a new token's. */
export const SHEET_BODY_NO_HANDLE = `${PADDING} pt-5`;

/**
 * The grab handle at a sheet's top. Decoration only: a screen reader skips
 * it, and it can't be dragged. It says that a tap on the dimmed page closes
 * the sheet, so it is drawn only while one does; `SHEET_BODY` keeps its
 * space. The desktop dialog has none.
 */
export function SheetHandle({ closes = true }: { closes?: boolean }) {
  return closes ? <div aria-hidden="true" data-sheet-handle="" className="absolute top-[12px] left-1/2 h-[4px] w-[32px] -translate-x-1/2 rounded-full bg-border-strong md:hidden" /> : null;
}

/**
 * The header row of every sheet with a close button: an `h2`, then
 * `SheetClose` (USE-380). The cross is level with the middle of the heading's
 * first line at every text size, however many lines it takes. Of one line and
 * the 48px button, the shorter starts lower by half the difference. The row
 * takes the heading's text size, so that `1lh` is the same line for both.
 */
export const SHEET_HEADER = "flex items-start justify-between text-heading [&>h2]:mt-[max(0px,(48px_-_1lh)/2)] [&>button]:mt-[max(0px,(1lh_-_48px)/2)]";

/**
 * A sheet's close button. 48px at every text size, so at 320px and 200% text
 * the heading beside it has room for its longest word. Its cross ends 4px
 * past the sheet's margin, where it always has.
 */
export function SheetClose({ onClose, busy = false }: { onClose(): void; busy?: boolean }) {
  return (
    <button type="button" onClick={onClose} aria-label="Close" aria-disabled={busy || undefined} className={`-mr-[10px] ${ICON_BUTTON}`}>
      <CloseIcon size={20} />
    </button>
  );
}
