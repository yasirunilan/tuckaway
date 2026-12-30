// Where focus is at the end of the task that took a control away (USE-240):
// what a screen reader is told, and what the browser may paint, before
// anything else runs. React draws a change that comes after a wait, such as a
// reply or an image made smaller, in a task of its own, and then lets the page
// be painted before its passive effects run. A layout effect has moved focus
// by the end of that task; a passive effect or a timer has not. Inside `act`
// all of them run before it returns, so this runs the change outside it.

// The real timer, kept before a test can fake it: the waits here are for
// React's own tasks, which run on real time whatever the test's clock does.
const { setTimeout: realSetTimeout } = globalThis;

/**
 * Runs `change` outside `act` and gives back what `read` sees once `control`
 * was gone, such as whether a notice is an alert by then (USE-248). Mutation
 * records come in a microtask, so after the task that made them and before
 * the next one.
 */
export function whenGone<Seen>(control: Element, change: () => void, read: () => Seen): Promise<Seen> {
  return whenSeen(() => !control.isConnected, { childList: true, subtree: true }, "The control was never taken away.", change, read);
}

/**
 * Runs `change` outside `act` and gives back the element that had focus once
 * `dialog` was closed. For the add sheet, whose controls stay while it slides
 * away (USE-311), so none of them goes in the task that closes it.
 */
export function focusWhenClosed(dialog: HTMLDialogElement, change: () => void): Promise<Element | null> {
  return whenSeen(() => !dialog.open, { attributes: true, attributeFilter: ["open"], subtree: true }, "The dialog never closed.", change, () => document.activeElement);
}

/**
 * Runs `change` outside `act` and gives back the element that had focus once
 * `drawn` held (USE-251). For a change that is known by what it puts up, such
 * as a page shown again, whose lost control is on the page that was left.
 */
export function focusWhenDrawn(drawn: () => boolean, change: () => void): Promise<Element | null> {
  return whenDrawn(drawn, change, () => document.activeElement);
}

/**
 * Runs `change` outside `act` and gives back what `read` gives once `drawn`
 * held. `read` may also do something at that moment, such as press a button
 * the instant its answer shows, before any passive effect has run (USE-256).
 */
export function whenDrawn<Seen>(drawn: () => boolean, change: () => void, read: () => Seen | Promise<Seen>): Promise<Seen> {
  return whenSeen(drawn, { attributes: true, characterData: true, childList: true, subtree: true }, "The change was never drawn.", change, read);
}

async function whenSeen<Seen>(done: () => boolean, watch: MutationObserverInit, never: string, change: () => void, read: () => Seen | Promise<Seen>): Promise<Seen> {
  const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const before = globals.IS_REACT_ACT_ENVIRONMENT;
  // Updates outside `act` are expected here: React is told not to warn.
  globals.IS_REACT_ACT_ENVIRONMENT = false;
  let observer: MutationObserver | undefined;
  try {
    const gone = new Promise<Seen>((resolve, reject) => {
      observer = new MutationObserver(() => {
        if (!done()) return;
        // Once: what `read` does may change the page again.
        observer?.disconnect();
        resolve(read());
      });
      observer.observe(document, watch);
      realSetTimeout(() => reject(new Error(never)), 2000);
    });
    change();
    const seen = await gone;
    // React's passive effects, and what they set off, run before `act` is back.
    await new Promise((resolve) => realSetTimeout(resolve, 50));
    return seen;
  } finally {
    observer?.disconnect();
    globals.IS_REACT_ACT_ENVIRONMENT = before;
  }
}

/** Runs `change` outside `act` and gives back the element that had focus once `control` was gone. */
export function focusWhenGone(control: Element, change: () => void): Promise<Element | null> {
  return whenGone(control, change, () => document.activeElement);
}
