// The wordmark in the top bar is a link to home. While a search is showing on
// home, pressing it means "back to the list", which only the page's search
// can do. The page registers that here and the wordmark asks for it. This is
// one slot for the one page on screen; it is set and cleared in effects, so
// it only ever exists in the browser.

let action: (() => void) | null = null;

/** Register what "home" does while a search is showing. Returns the way to take it back. */
export function setHomeAction(next: () => void): () => void {
  action = next;
  return () => {
    if (action === next) action = null;
  };
}

/** Run the registered action. False when there is none, and the link should simply be followed. */
export function runHomeAction(): boolean {
  if (!action) return false;
  action();
  return true;
}
