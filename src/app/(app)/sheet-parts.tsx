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
