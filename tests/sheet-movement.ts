import { vi } from "vitest";

// A sheet's slide out, for page tests (USE-332). happy-dom runs no CSS
// transitions, so a dialog's are stood in for by movements whose ends each
// test chooses, given as Chrome gives them: from getAnimations() on the
// dialog itself, once close() has started them. showModal() turns them round,
// which rejects their `finished`, as opening a sheet part way down does.

export type Movement = { playState: AnimationPlayState; finished: Promise<Animation>; end(): void; cancel(): void };

export function movement(): Movement {
  let end!: () => void;
  let cancel!: () => void;
  const moving: Movement = { playState: "running", finished: Promise.resolve(null as unknown as Animation), end: () => end(), cancel: () => cancel() };
  moving.finished = new Promise<Animation>((resolve, reject) => {
    end = () => {
      moving.playState = "finished";
      resolve(moving as unknown as Animation);
    };
    cancel = () => {
      moving.playState = "idle";
      reject(new DOMException("turned round", "AbortError"));
    };
  });
  // Nothing waits on a turned-round movement but the sheet.
  moving.finished.catch(() => {});
  return moving;
}

/**
 * From here on, each close() of a dialog starts `movements()` on it, and each
 * showModal() turns round what is still running. Gives back every set
 * started, in order. `restoreSheetMovement` puts the dialog back.
 */
export function slideSheets(movements: () => Movement[] = () => [movement()]): Movement[][] {
  const started: Movement[][] = [];
  const running = new WeakMap<HTMLDialogElement, Movement[]>();
  const realClose = HTMLDialogElement.prototype.close;
  const realShowModal = HTMLDialogElement.prototype.showModal;
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement, ...args: [string?]) {
    const wasOpen = this.open;
    realClose.apply(this, args);
    if (!wasOpen) return;
    const set = movements();
    started.push(set);
    running.set(this, set);
  });
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) {
    realShowModal.apply(this);
    for (const moving of running.get(this) ?? []) if (moving.playState === "running") moving.cancel();
    running.delete(this);
  });
  Object.defineProperty(HTMLDialogElement.prototype, "getAnimations", {
    configurable: true,
    value(this: HTMLDialogElement) {
      return (running.get(this) ?? []) as unknown as Animation[];
    },
  });
  return started;
}

export function restoreSheetMovement(): void {
  delete (HTMLDialogElement.prototype as { getAnimations?: unknown }).getAnimations;
}
