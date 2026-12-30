import { recordOf, type RecordStore } from "./manifest";
import type { Batch } from "./state";

// Who may write an import's record on this device (threat 106).
//
// The coordinator's rule (6 December 2026): an explicit "Sign out" clears
// every record, and signing in again as the same account keeps it. A 401
// alone cannot tell the two apart, so "Sign out" leaves a marker, the time it
// happened, in the browser's local storage before it clears the records.
// Every tab's writer checks the marker before each write: a tab whose page
// was opened before the marker belongs to the session that was signed out,
// so it never writes again, and deletes its record if one reappeared. A page
// opened after a later sign-in is newer than the marker and writes as usual.

export const SIGNED_OUT_KEY = "tuckaway-signed-out-at";

/** The part of `localStorage` used here; tests pass their own. */
export type MarkerStore = Pick<Storage, "getItem" | "setItem">;

function browserMarkers(): MarkerStore | null {
  // Not on the server: there Node.js 26 answers `undefined` too, but only
  // after printing an ExperimentalWarning about --localstorage-file.
  if (typeof window === "undefined") return null;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // Storage blocked by the browser's settings.
    return null;
  }
}

/** Called by "Sign out" before the records are cleared. Never throws. */
export function markSignedOut(now: number, markers: MarkerStore | null = browserMarkers()): void {
  try {
    markers?.setItem(SIGNED_OUT_KEY, String(now));
  } catch {
    // The clear that follows still runs; only a tab that writes later could bring a record back.
  }
}

/** True when "Sign out" happened at or after `since`. */
export function signedOutSince(since: number, markers: MarkerStore | null = browserMarkers()): boolean {
  try {
    const at = Number(markers?.getItem(SIGNED_OUT_KEY));
    return Number.isFinite(at) && at >= since;
  } catch {
    return false;
  }
}

export type RecordWriter = {
  /**
   * Write the batch's record, unless this tab's session was signed out on
   * purpose or the record was dropped. A write still waiting for the one
   * before it takes the newer batch instead of being followed by another.
   * Resolves when the write has ended, whether it landed or failed.
   */
  write(batch: Batch): Promise<void>;
  /** Delete the record for good: the owner is done with this import. */
  drop(importId: string): Promise<void>;
  /** Whether this tab may still write (for tests). */
  ended(): boolean;
  /**
   * Whether "Sign out" or "Sign out everywhere" happened on this device since
   * this page started or carried on the import, whoever is signed in now. The
   * import is then not carried on here (USE-149).
   */
  signedOut(): boolean;
  /**
   * Whether a write of this import's record has landed, from this page.
   * Until one has, the record can't say whether another tab ended the
   * import: there is no store, its writes fail, or none was asked for yet
   * (USE-149).
   */
  wrote(): boolean;
  /** Resolves when every write asked for so far is done. */
  settled(): Promise<void>;
};

type WriterOptions = {
  records: RecordStore | null;
  owner: string;
  /** When this tab's page was opened. */
  openedAt: number;
  now(): number;
  markers?: MarkerStore | null;
};

export function createRecordWriter({ records, owner, openedAt, now, markers = browserMarkers() }: WriterOptions): RecordWriter {
  let dropped = false;
  let landed = false;
  // Writes run one after another, so a later state never lands before an earlier one.
  let chain: Promise<void> = Promise.resolve();
  // What the write that waits its turn, the last in the chain, will write.
  let next: Batch | null = null;
  const signedOut = () => signedOutSince(openedAt, markers);
  const ended = () => dropped || signedOut();

  return {
    write(batch) {
      if (!records || dropped || batch.phase === "account_changed") return Promise.resolve();
      const waiting = next !== null;
      next = batch;
      if (waiting) return chain;
      chain = chain
        .then(async () => {
          const latest = next ?? batch;
          next = null;
          // Checked when the write runs, not when it was asked for: a
          // "Sign out" in another tab may have happened in between.
          if (dropped) return;
          if (signedOutSince(openedAt, markers)) {
            await records.delete(latest.importId);
            return;
          }
          await records.put(recordOf(owner, latest, now()));
          landed = true;
        })
        .catch(() => {});
      return chain;
    },
    drop(importId) {
      dropped = true;
      if (!records) return Promise.resolve();
      chain = chain.then(() => records.delete(importId)).catch(() => {});
      return chain;
    },
    ended,
    signedOut,
    wrote: () => landed,
    settled: () => chain,
  };
}
