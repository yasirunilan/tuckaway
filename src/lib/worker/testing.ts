import { newWrappedCandidate, openAccountKey, type AccountKey } from "@/lib/crypto";

// For the worker's unit tests.

/**
 * A made-up key for the job's account, under the run's made-up main key
 * (tests/content-key-setup.ts): what `Queue.accountKey` gives in a queue that
 * a test makes up.
 */
export async function madeUpKey(job: { userId: string }): Promise<AccountKey> {
  return openAccountKey(job.userId, newWrappedCandidate(job.userId));
}
