// The pace of an account's large writes (USE-398, decision 240): 6 MB at once,
// then 100 KB a minute. The database holds it (20261223220000_write_pace.sql)
// and refuses a write over it with one code. Nothing was written then, and
// the same request works after a wait.
//
// A save says so with the request limits' own answer (`slowDownResponse`),
// which the share page and the import wait out by themselves. Every other
// place says that Tuckaway is busy (`sessionBusyResponse`), which asks for the
// same wait.

/** The database's code for a write over the account's pace. */
export const WRITE_PACE_REACHED = "TI007";

/**
 * How long a refused save asks to wait, in seconds. Always one minute, which
 * makes room for 100 KB: a longer time would be shown as today's limit
 * (`slow-down.ts`), and this isn't one. A save that is refused again waits again.
 */
export const WRITE_PACE_WAIT_SECONDS = 60;

/** Whether a database error is the refusal of a write over the account's pace. */
export function isWritePaceRefusal(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === WRITE_PACE_REACHED;
}
