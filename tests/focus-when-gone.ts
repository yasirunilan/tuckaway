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
 * Runs `change` outside `act` and gives back the element that had focus once
 * `control` was gone. Mutation records come in a microtask, so after the task
 * that made them and before the next one.
 */
export async function focusWhenGone(control: Element, change: () => void): Promise<Element | null> {
  const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const before = globals.IS_REACT_ACT_ENVIRONMENT;
  // Updates outside `act` are expected here: React is told not to warn.
  globals.IS_REACT_ACT_ENVIRONMENT = false;
  let observer: MutationObserver | undefined;
  try {
    const gone = new Promise<Element | null>((resolve, reject) => {
      observer = new MutationObserver(() => {
        if (!control.isConnected) resolve(document.activeElement);
      });
      observer.observe(document, { childList: true, subtree: true });
      realSetTimeout(() => reject(new Error("The control was never taken away.")), 2000);
    });
    change();
    const focused = await gone;
    // React's passive effects, and what they set off, run before `act` is back.
    await new Promise((resolve) => realSetTimeout(resolve, 50));
    return focused;
  } finally {
    observer?.disconnect();
    globals.IS_REACT_ACT_ENVIRONMENT = before;
  }
}
