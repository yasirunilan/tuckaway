import { newWrappedCandidate, openAccountKey, sealText, type AccountKey } from "@/lib/crypto";

import type { WorkerItem } from "./queue";

// For the worker's unit tests.

// One made-up key per account for the whole test file, so what a test seals
// ahead with `storedItem` opens with the key the queue gives the run.
const keys = new Map<string, AccountKey>();

function keyOf(userId: string): AccountKey {
  let key = keys.get(userId);
  if (!key) {
    key = openAccountKey(userId, newWrappedCandidate(userId));
    keys.set(userId, key);
  }
  return key;
}

/**
 * A made-up key for the job's account, under the run's made-up main key
 * (tests/content-key-setup.ts): what `Queue.accountKey` gives in a queue that
 * a test makes up. The same key every time for the same account.
 */
export async function madeUpKey(job: { userId: string }): Promise<AccountKey> {
  return keyOf(job.userId);
}

/**
 * `item` as the queue loads it from the database: its link and note sealed
 * with `madeUpKey`'s key for its account, and not yet opened (USE-143).
 */
export function storedItem(item: WorkerItem): WorkerItem {
  const key = keyOf(item.userId);
  return {
    ...item,
    sourceUrl: null,
    userNote: null,
    sourceUrlSealed: item.sourceUrl === null ? null : sealText(key, "items.source_url", item.id, item.sourceUrl),
    userNoteSealed: item.userNote === null ? null : sealText(key, "items.user_note", item.id, item.userNote),
  };
}
