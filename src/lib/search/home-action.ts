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

// The wordmark pressed on another page (an item) leads to home, and home
// means the list. The router may show the home it kept, search and all, so
// the press leaves a note here and home's search clears itself when it is
// next shown. In memory only, like everything else about a search.

let listWanted = false;

/** Note that home was asked for from another page. */
export function askForList(): void {
  listWanted = true;
}

/** Whether home was asked for from another page since this was last called. */
export function takeListWanted(): boolean {
  const wanted = listWanted;
  listWanted = false;
  return wanted;
}
