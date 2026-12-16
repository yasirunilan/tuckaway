import type { WorkerLogger } from "./log";
import type { SignUpQueue } from "./queue";

// The removal of sign-ups nobody claimed (USE-106, decision 136, threat
// 228). The create-account step makes an account before its code is
// entered. Until then it takes no place under the cap on accounts; if its
// code is never entered, this lane removes it, with its address, after an
// hour once its newest code has expired, or after 24 hours whatever its
// codes.
//
// The database decides what may go, with its own clock: `unclaimed_sign_ups`
// lists ids only, and `remove_unclaimed_sign_up` locks that one account,
// checks everything again under the lock (the sign-up marker, never signed
// in, more than an hour old with no code sent in the last 10 minutes or more
// than 24 hours old, no items) and deletes it. The lane only asks, one
// account per call. It runs on scheduled runs only, after the sweep of
// unconfirmed uploads, and its one log line holds counts: never an account.

/** Most sign-ups one run removes. */
export const SIGN_UP_SWEEP_LIMIT = 20;

export type SignUpCounts = { signUpsRemoved: number };

export type SignUpLaneDeps = { queue: SignUpQueue; log: WorkerLogger; now: () => number };

/**
 * `list_failed`: the sign-ups could not be listed, so nothing was done.
 * `remove_failed`: a removal failed; the lane went on with the next.
 */
type Outcome = "ok" | "list_failed" | "remove_failed";

/** One run's removals. Adds to `counts`, writes one log line at the end, never throws. */
export async function runSignUpLane(deps: SignUpLaneDeps, options: { open: () => boolean; limit?: number }, counts: SignUpCounts): Promise<void> {
  const started = deps.now();
  const limit = options.limit ?? SIGN_UP_SWEEP_LIMIT;
  let outcome: Outcome = "ok";
  let kept = 0;
  const removedBefore = counts.signUpsRemoved;

  try {
    let ids: string[] = [];
    try {
      ids = options.open() ? await deps.queue.unclaimedSignUps(limit) : [];
    } catch {
      outcome = "list_failed";
    }
    for (const userId of ids.slice(0, limit)) {
      if (!options.open()) break;
      try {
        if (await deps.queue.removeUnclaimedSignUp(userId)) counts.signUpsRemoved += 1;
        // Claimed, given an item, or gone since it was listed.
        else kept += 1;
      } catch {
        outcome = "remove_failed";
      }
    }
  } catch {
    // Only a queue that breaks its own contract gets here. The run must still end.
  }

  try {
    deps.log({ event: "sign_up_sweep", outcome, removed: counts.signUpsRemoved - removedBefore, notRemoved: kept, ms: deps.now() - started });
  } catch {
    // A logger that throws must not break the run.
  }
}
