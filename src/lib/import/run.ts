import { isLimitRefusal } from "@/lib/limits/limits";
import type { ImageSave, SaveResult } from "@/lib/save/client";
import type { PreparedImage } from "@/lib/save/prepare";

import { batchReducer, canRetry, type Batch, type BatchAction, type FailReason } from "./state";

// Runs an import in the browser (USE-24): each file is checked, made smaller
// and stripped of its location on this device (`prepareImage`, the share
// page's), then saved as any image is: reserve, upload straight to storage,
// confirm with the import's id.
//
// Memory on a phone: the chosen files are handles, never read all at once.
// Two lanes send files side by side, and only one file at a time is read and
// decoded, so at most one file is being prepared, at most two smaller copies
// exist, and at most two uploads are in flight. Each copy goes out of reach
// as soon as its save has ended. No preview and no object URL is made.

/** A small store for the batch: the driver and the screen read and change the same one. */
export type ImportStore = {
  get(): Batch;
  dispatch(action: BatchAction): void;
  subscribe(listener: () => void): () => void;
};

export function createImportStore(initial: Batch): ImportStore {
  let batch = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => batch,
    dispatch(action) {
      const next = batchReducer(batch, action);
      if (next === batch) return;
      batch = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type DriverDeps = {
  /** Check, decode, shrink. Never given anything but the chosen file. */
  prepare(file: Blob): Promise<PreparedImage>;
  /** One image save. Never throws. */
  save(input: ImageSave): Promise<SaveResult>;
  sleep(ms: number): Promise<void>;
  /**
   * The upload gate (USE-149, `./gate.ts`): asked as each upload starts, the
   * first try of a file and every try after it. When it says no, the file
   * waits again and the lane stops; uploads already on their way finish.
   */
  mayUpload(): boolean;
  /**
   * Resolves once this device's record holds every save counted so far, or
   * at once when nothing may be written (USE-155). A lane waits for it before
   * it takes a file, so the record is never behind by more than the files on
   * their way, one a lane. Never rejects, and never waits for good: a store
   * that hangs doesn't stop the import.
   */
  recorded(): Promise<void>;
};

export const LANES = 2;
/** Waits before the second and third try of a file whose save failed in a way that can pass. */
export const RETRY_WAITS_MS = [2000, 10_000] as const;

export type Driver = {
  /** Start sending, if the import is running and anything waits. Safe to call at any time. */
  start(): void;
  /** Lanes still working, for tests and for the screen's wake lock. */
  busy(): boolean;
};

/**
 * `files[i]` is the chosen file for entry `i`, or null when it was not chosen
 * this time (it is then not sent).
 */
export function createDriver(store: ImportStore, files: readonly (Blob | null)[], deps: DriverDeps): Driver {
  let lanes = 0;
  // One decode at a time: each prepare waits for the one before.
  let decoding: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(work: () => Promise<T>): Promise<T> => {
    const turn = decoding.then(work);
    decoding = turn.catch(() => {});
    return turn;
  };

  const running = () => store.get().phase === "running";
  const next = () => store.get().entries.findIndex((entry, index) => entry.state === "waiting" && files[index]);

  /** Sends one file, trying again as its answers allow. False when the gate stopped it: the lane stops too. */
  async function send(index: number, image: Extract<PreparedImage, { ok: true }>["image"]): Promise<boolean> {
    const { itemId } = store.get().entries[index];
    const { importId } = store.get();
    const end = (action: BatchAction) => {
      store.dispatch(action);
      return true;
    };
    for (let attempt = 0; ; attempt++) {
      // The upload gate: every upload passes it as it starts, a try after a
      // wait included, whichever path started the lane.
      if (!deps.mayUpload()) {
        store.dispatch({ type: "requeue", index });
        return false;
      }
      // Only the smaller copies are sent, never the chosen file. The list's
      // small copy goes once the file is saved, and its answer never changes
      // the file's (USE-115).
      const result = await deps.save({ id: itemId, blob: image.blob, contentType: image.contentType, note: "", importId, small: image.small });
      if (result.outcome === "saved") return end({ type: "saved", index });
      if (result.outcome === "signed_out" || result.outcome === "account_changed") return end({ type: result.outcome });
      // One of the account's limits (USE-102, USE-101): never tried again, and nothing more is sent.
      if (isLimitRefusal(result)) return end({ type: "limit", index, stop: result });
      if (result.outcome === "slow_down") {
        // Too many requests for the day (USE-116): it stops as at the daily limit, to carry on from the time it gives.
        if (result.slowDown.forTheDay) return end({ type: "limit", index, stop: { outcome: "slow_down", resetsAt: result.slowDown.resetsAt } });
        // For a minute: wait it out and send the same file again. Waiting uses up none of its tries.
        store.dispatch({ type: "wait" });
        await deps.sleep(result.slowDown.retryAfter * 1000);
        store.dispatch({ type: "waited" });
        if (!running()) return end({ type: "requeue", index });
        attempt -= 1;
        continue;
      }
      if (result.outcome === "session_busy") {
        // Tuckaway is busy (USE-162): wait and send the same file again, as
        // for a minute's slow-down. Waiting uses up none of its tries.
        store.dispatch({ type: "busy" });
        await deps.sleep(result.retryAfter * 1000);
        if (!running()) return end({ type: "requeue", index });
        attempt -= 1;
        continue;
      }
      const reason: FailReason = result.outcome;
      const wait = RETRY_WAITS_MS[attempt];
      if (!canRetry(reason) || wait === undefined) return end({ type: "failed", index, reason });
      if (!running()) return end({ type: "requeue", index });
      await deps.sleep(wait);
      // Paused, offline or stopped meanwhile: the file waits with the rest.
      if (!running()) return end({ type: "requeue", index });
    }
  }

  async function lane(): Promise<void> {
    for (;;) {
      await deps.recorded();
      const index = next();
      if (!running() || index < 0) return;
      const file = files[index];
      if (!file) return;
      store.dispatch({ type: "preparing", index });
      let prepared: PreparedImage;
      try {
        prepared = await oneAtATime(() => deps.prepare(file));
      } catch {
        prepared = { ok: false, cause: "too_large" };
      }
      if (!prepared.ok) {
        store.dispatch({ type: "failed", index, reason: prepared.cause });
        continue;
      }
      if (!running()) {
        store.dispatch({ type: "requeue", index });
        return;
      }
      store.dispatch({ type: "uploading", index });
      if (!(await send(index, prepared.image))) return;
    }
  }

  return {
    start() {
      while (lanes < LANES && running() && next() >= 0) {
        lanes += 1;
        void lane().finally(() => {
          lanes -= 1;
        });
      }
    },
    busy: () => lanes > 0,
  };
}
