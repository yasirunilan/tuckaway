// The two Save buttons on the page, the floating one and the top bar's: one
// of them is shown at any width. Focus goes to the one on screen when what
// had it is gone: the button that opened the sheet, or a discarded row.

const saveButtons = new Set<HTMLElement>();

/** A ref callback for each Save button. */
export function saveButton(element: HTMLElement | null) {
  if (!element) return;
  saveButtons.add(element);
  return () => {
    saveButtons.delete(element);
  };
}

/** The Save button on screen now: the floating one on a phone, the top bar's on desktop. */
export function shownSaveButton(): HTMLElement | undefined {
  return [...saveButtons].find((button) => button.isConnected && (button.checkVisibility?.() ?? true));
}
