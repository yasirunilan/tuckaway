import { isInOwnFolder } from "@/lib/storage-path";

import type { WorkerLogger } from "./log";
import type { OrphanQueue } from "./queue";

// The sweep of uploaded files that never became items (USE-28, threats 46
// and 191). An image is saved in three steps: a link is reserved, the file
// is uploaded, the save is confirmed. A file whose confirm never came stays
// in its owner's folder with no item naming it. This lane removes those
// files once they are more than 24 hours old.
//
// The database decides what may go, with its own clock: `orphan_file_owners`
// names the accounts that have such a file, and `list_orphan_files` lists one
// account's files that no item of that account names. Both list only names
// the path rule below accepts (`private.in_own_folder`, USE-90), so an account
// holding only names the lane would refuse never takes one of its places.
// Since USE-89 the account may be a deleted one: the database reads the id
// from the folder's name, not from the accounts, so a deleted account's
// folder, whose items went with it, is swept like any other. The id is then
// the folder, and the folder is the only thing the lane touches.
// Items may name a file
// only within 23 hours of its upload (the confirm deadline in the items
// insert trigger), so no confirm can race a removal. The lane only removes,
// one account at a time, and only paths inside that account's folder.
//
// It keeps nothing between runs. Each run starts again from the accounts
// with the oldest files; what an earlier run removed is no longer listed,
// so the sweep goes on where it stopped. It makes no AI call and runs
// whatever the AI settings, a ceiling or the provider's state. Its one log
// line holds counts: never an account, a path or a name.

/**
 * The lane's bounds for one run. `pageSize` is how many names one listing
 * returns and one removal sends. The per-owner and per-run caps count names
 * sent to storage; a name the path rule refuses costs no storage call and is
 * not counted. The storage removal's own time limit is the queue's
 * (`DEFAULT_ORPHAN_REMOVE_TIMEOUT_MS`).
 */
export type OrphanCaps = { owners: number; filesPerOwner: number; filesPerRun: number; pageSize: number };

export const ORPHAN_LIMITS: OrphanCaps = { owners: 20, filesPerOwner: 200, filesPerRun: 500, pageSize: 50 };

export type OrphanCounts = { orphansRemoved: number; orphansNotRemoved: number };

export type OrphanDeps = { queue: OrphanQueue; log: WorkerLogger; now: () => number };

export type OrphanLaneOptions = {
  /** Whether the run still starts work. Checked before every step. */
  open: () => boolean;
  caps?: OrphanCaps;
};

/**
 * How the sweep ended, as logged. `owners_failed`: the accounts could not be
 * listed, so nothing was done. `list_failed`: one account's files could not
 * be listed; the lane went on with the next account.
 */
type Outcome = "ok" | "list_failed" | "owners_failed";

/**
 * The sweep of one worker run. Adds to `counts` as it goes, and writes one
 * log line at the end. Never throws.
 */
export async function runOrphanLane(deps: OrphanDeps, options: OrphanLaneOptions, counts: OrphanCounts): Promise<void> {
  const caps = options.caps ?? ORPHAN_LIMITS;
  const started = deps.now();
  let outcome: Outcome = "ok";
  let owners = 0;
  let skipped = 0;
  let sent = 0;
  const removedBefore = counts.orphansRemoved;
  const notRemovedBefore = counts.orphansNotRemoved;

  try {
    let ownerIds: string[] = [];
    try {
      ownerIds = options.open() ? await deps.queue.orphanOwners(caps.owners) : [];
    } catch {
      outcome = "owners_failed";
    }

    for (const userId of ownerIds) {
      if (!options.open() || sent >= caps.filesPerRun) break;
      owners++;
      const owner = { userId };
      let after: string | null = null;
      let sentForOwner = 0;

      while (options.open() && sentForOwner < caps.filesPerOwner && sent < caps.filesPerRun) {
        const limit = Math.min(caps.pageSize, caps.filesPerOwner - sentForOwner, caps.filesPerRun - sent);
        let names: string[];
        try {
          names = await deps.queue.listOrphans(owner, after, limit);
        } catch {
          // This account waits for the next run; the others need not.
          outcome = "list_failed";
          break;
        }
        if (names.length === 0) break;
        after = names[names.length - 1];

        // The first of two checks before storage is asked anything with the
        // service key; the queue makes the second. The database lists no name
        // this refuses, so a skip means the two copies of the rule disagree.
        // A refused name is passed over, so it never holds back the names after it.
        const fit = names.filter((name) => isInOwnFolder(userId, name));
        skipped += names.length - fit.length;
        if (fit.length > 0) {
          sent += fit.length;
          sentForOwner += fit.length;
          try {
            const { removed } = await deps.queue.removeFiles(owner, fit);
            counts.orphansRemoved += removed;
            counts.orphansNotRemoved += fit.length - removed;
          } catch {
            // Storage failed or took too long. These names are passed over
            // in this run, and listed again in the next if they are still there.
            counts.orphansNotRemoved += fit.length;
          }
        }
        if (names.length < limit) break;
      }
    }
  } catch {
    // Only a queue that breaks its own contract gets here. The run must still end.
  }

  try {
    deps.log({
      event: "orphan_sweep",
      outcome,
      removed: counts.orphansRemoved - removedBefore,
      notRemoved: counts.orphansNotRemoved - notRemovedBefore,
      skipped,
      owners,
      ms: deps.now() - started,
    });
  } catch {
    // A logger that throws must not break the run.
  }
}
