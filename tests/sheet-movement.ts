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
