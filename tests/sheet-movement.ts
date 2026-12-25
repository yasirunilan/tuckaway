import { vi } from "vitest";

// A sheet's slide out, for page tests (USE-332). happy-dom runs no CSS
// transitions. Here a dialog's are stood in for as Chrome shows them:
// close() starts them, read from getAnimations() on the dialog, and they end
// with a `transitionend` on it when the test calls `slidOut`, or never.
// showModal() turns them round, which ends them without one.

type Running = { playState: AnimationPlayState };
let running = new WeakMap<HTMLDialogElement, Running>();

/**
 * From here on, each close() of an open dialog starts a slide on it, unless
 * `moving` is false, as in a browser without `overlay`. With `reduced`, the
 * page asks for less motion. `restoreSheetMovement` puts the dialog back.
 */
export function slideSheets({ moving = true, reduced = false }: { moving?: boolean; reduced?: boolean } = {}): void {
  running = new WeakMap();
  const realClose = HTMLDialogElement.prototype.close;
  const realShowModal = HTMLDialogElement.prototype.showModal;
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement, ...args: [string?]) {
    const wasOpen = this.open;
    realClose.apply(this, args);
    if (wasOpen && moving) running.set(this, { playState: "running" });
  });
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) {
    realShowModal.apply(this);
    running.delete(this);
  });
  Object.defineProperty(HTMLDialogElement.prototype, "getAnimations", {
    configurable: true,
    value(this: HTMLDialogElement) {
      const slide = running.get(this);
      return (slide ? [slide] : []) as unknown as Animation[];
    },
  });
  const realMatchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => {
    const list = realMatchMedia(query);
    if (query === "(prefers-reduced-motion: reduce)") Object.defineProperty(list, "matches", { value: reduced });
    return list;
  });
}

/** Whether a slide is under way on `dialog`. */
export const sliding = (dialog: HTMLDialogElement): boolean => running.get(dialog)?.playState === "running";

/** The slide on `dialog` ends, as Chrome tells it: `transitionend` on the dialog itself. */
export function slidOut(dialog: HTMLDialogElement): void {
  const slide = running.get(dialog);
  if (slide) slide.playState = "finished";
  dialog.dispatchEvent(new Event("transitionend", { bubbles: true }));
}

/** The document is hidden, as switching apps or locking the phone does. */
export function hideDocument(): void {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
}

export function restoreSheetMovement(): void {
  delete (HTMLDialogElement.prototype as { getAnimations?: unknown }).getAnimations;
}

type Fiber = { tag: number; memoizedState: unknown; child: Fiber | null; sibling: Fiber | null };
// Function, class, forwardRef and memo components: the ones that hold state.
const STATEFUL = new Set([0, 1, 11, 14, 15]);

/**
 * Whether any component's state in the tree React has drawn into
 * `container` still holds `text` (qa74's check on USE-332). A sheet that
 * draws nothing may still keep a token or a setup key in a hook, for as long
 * as the page stays open; arch207's ruling asks that it be in neither the
 * state nor the document. It reads React's own tree, which no public API
 * shows, so each use also checks that it finds the text while it is held.
 */
export function inReactState(container: HTMLElement, text: string): boolean {
  const key = Object.keys(container).find((name) => name.startsWith("__reactContainer$"));
  if (!key) throw new Error("Nothing React drew is in this container.");
  const root = (container as unknown as Record<string, { stateNode: { current: Fiber } }>)[key].stateNode.current;
  const seen = new Set<unknown>();
  const holds = (value: unknown, depth: number): boolean => {
    if (typeof value === "string") return value.includes(text);
    if (value === null || typeof value !== "object" || depth > 8 || seen.has(value) || value instanceof Node) return false;
    seen.add(value);
    // An effect's `next` and a hook's `queue` lead to the other hooks and effects, which are walked as hooks.
    return Object.entries(value as Record<string, unknown>).some(([name, inner]) => name !== "next" && name !== "queue" && holds(inner, depth + 1));
  };
  const walk = (fiber: Fiber | null): boolean => {
    for (let at = fiber; at; at = at.sibling) {
      if (at.tag === 1 && holds(at.memoizedState, 0)) return true;
      if (STATEFUL.has(at.tag) && at.tag !== 1) {
        for (let hook = at.memoizedState as { memoizedState: unknown; next: unknown } | null; hook; hook = hook.next as typeof hook) if (holds(hook.memoizedState, 0)) return true;
      }
      if (walk(at.child)) return true;
    }
    return false;
  };
  return walk(root);
}
