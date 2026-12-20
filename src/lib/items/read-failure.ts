// Why an item that failed couldn't be read, as `items.read_failure` keeps it
// (USE-207, decision 184). `fail_job` writes it with an item's final failure,
// sorting the job's code through `private.read_failure`, and `retry_item`
// clears it when it queues the item again. None means the reason is not one
// of these, such as a failure on Tuckaway's own side: the page then shows
// the general words and offers Try again.
//
// Shared by the server and the page, so nothing here may import server code.

/** The stored values, in the order the docs list them. */
export const READ_FAILURES = ["refused", "gone", "unsupported", "not_allowed", "missing", "unreachable"] as const;

export type ReadFailure = (typeof READ_FAILURES)[number];

const KNOWN = new Set<string>(READ_FAILURES);

/**
 * A stored or received value as one of the known ones, or null. Lenient on
 * purpose: a value this app does not know, from a newer database or a
 * changed reply, shows the general words and offers Try again, and
 * `retry_item` still decides whether that try is made.
 */
export function toReadFailure(value: unknown): ReadFailure | null {
  return typeof value === "string" && KNOWN.has(value) ? (value as ReadFailure) : null;
}

/**
 * Whether another try could read the item: only when the site didn't answer
 * or was busy, or when the reason is not known. `retry_item` refuses the
 * other five without counting the try (threat 268).
 */
export function offersTryAgain(failure: ReadFailure | null): boolean {
  return failure === null || failure === "unreachable";
}
