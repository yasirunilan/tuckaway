import { mainKeyChange as readMainKeyChange, rewrapAccountKey as rewrapWithNextKey, type WrappedKey } from "@/lib/crypto";

import type { WorkerLogger } from "./log";
import type { RewrapQueue } from "./queue";

// Moving account keys to the next main key (USE-142, decision 141, threat
// 236). While a next main key is set, every new account key is wrapped with
// it, and this lane, in the scheduled run only, moves the older rows across:
//
//   1. `account_keys_to_rewrap` lists accounts whose key is still under the
//      main key (ids only, oldest first);
//   2. for each, its row is read with a call naming that one account, the
//      same account key is wrapped with the next main key (src/lib/crypto,
//      which opens the result again and compares it before handing it back),
//      and `rewrap_account_key` stores it only while the row still holds
//      exactly what was read.
//
// Only the wrapping changes, so no item, fingerprint, vector or file is
// touched. A row is replaced in one statement, so a run stopped at any point
// leaves every account under one key or the other, both of which open while
// both are set; the next run lists what is left. A row that fails is counted
// and left for the next run, and the others go on. The one log line holds
// counts: never an account, and never a key.

/** Most accounts one run moves. At the cap of 30 accounts, one run moves them all. */
export const REWRAP_LIMIT = 50;

export type RewrapCounts = { rewrapped: number; skipped: number; more: boolean };

export type RewrapLaneDeps = {
  queue: RewrapQueue;
  log: WorkerLogger;
  now: () => number;
  /** For tests; the run uses src/lib/crypto's own. */
  mainKeyChange?: () => { from: string; to: string } | null;
  rewrapAccountKey?: (userId: string, row: WrappedKey) => WrappedKey;
};

/**
 * `list_failed`: the accounts could not be listed, so nothing was done.
 * `rewrap_failed`: at least one account's row was not moved; the lane went
 * on with the next.
 */
type Outcome = "ok" | "list_failed" | "rewrap_failed";

/**
 * One run's moves. Does nothing, and writes nothing, when no next key is set
 * or a main key is refused (the run has said so already). Otherwise writes
 * one log line at the end. Never throws.
 */
export async function runRewrapLane(deps: RewrapLaneDeps, options: { open: () => boolean; limit?: number }): Promise<RewrapCounts> {
  const counts: RewrapCounts = { rewrapped: 0, skipped: 0, more: false };
  let change: { from: string; to: string } | null;
  try {
    change = (deps.mainKeyChange ?? readMainKeyChange)();
  } catch {
    return counts;
  }
  if (!change) return counts;
  const rewrap = deps.rewrapAccountKey ?? rewrapWithNextKey;
  const started = deps.now();
  const limit = options.limit ?? REWRAP_LIMIT;
  let outcome: Outcome = "ok";

  try {
    let ids: string[] = [];
    try {
      // One more than it takes, to tell whether the next run has work left.
      ids = options.open() ? await deps.queue.accountKeysToRewrap(change.from, limit + 1) : [];
    } catch {
      outcome = "list_failed";
    }
    counts.more = ids.length > limit;
    for (const userId of ids.slice(0, limit)) {
      if (!options.open()) {
        counts.more = true;
        break;
      }
      try {
        const row = await deps.queue.accountKeyForRewrap(userId);
        // Deleted, or moved by another run, since it was listed.
        if (!row || row.kekId !== change.from) continue;
        if (await deps.queue.rewrapAccountKey(userId, row, rewrap(userId, row))) counts.rewrapped += 1;
        else counts.skipped += 1;
      } catch {
        // A row that does not open, a refused key or a failed call: the row
        // is left as it was, under a key that still opens it.
        counts.skipped += 1;
        outcome = "rewrap_failed";
      }
    }
  } catch {
    // Only a queue that breaks its own contract gets here. The run must still end.
  }

  try {
    deps.log({ event: "rewrap", outcome, rewrapped: counts.rewrapped, skipped: counts.skipped, more: counts.more, ms: deps.now() - started });
  } catch {
    // A logger that throws must not break the run.
  }
  return counts;
}
