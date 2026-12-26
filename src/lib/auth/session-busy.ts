// The "busy" answer (USE-162): the session could not be refreshed, because
// the sign-in service turned the refresh away for its allowance (threat 253)
// or gave no answer (threat 124). The session is kept, and the proxy answers
// in its place: an endpoint gets 503 `session_busy`, a server action called by
// script gets the same code as plain text, and a page gets the busy page
// (./busy-page.ts).
//
// The code is not `busy`: that word already names the email-code limit in
// delete account, the app-code limit, and an item's earlier read that is
// still finishing. Any other 503 is still "the server failed".

/** The code in the body. */
export const SESSION_BUSY = "session_busy";
/** How long the proxy asks a caller to wait, in seconds: the allowance refills within a minute. */
export const SESSION_BUSY_WAIT_SECONDS = 60;
/** For developers, in the style of `slow_down`'s. The app never shows it. */
export const SESSION_BUSY_MESSAGE = "Tuckaway is busy. Try again after the number of seconds in Retry-After.";

/**
 * On every busy answer, whatever its body. `X-Tuckaway-Busy` is fixed, so
 * that USE-208's service worker (planned) can tell busy from any other 5xx by
 * the header alone, without reading the body, and show its own page for a
 * share it keeps (the plan, 1d and 1e).
 */
export const SESSION_BUSY_HEADERS = { "retry-after": String(SESSION_BUSY_WAIT_SECONDS), "cache-control": "private, no-store", "x-tuckaway-busy": "1" } as const;

/** An endpoint's busy answer. */
export function sessionBusyResponse(): Response {
  return Response.json({ error: SESSION_BUSY, message: SESSION_BUSY_MESSAGE }, { status: 503, headers: SESSION_BUSY_HEADERS });
}

/**
 * A server action's busy answer. Exactly `text/plain`, so Next.js's action
 * client throws on it and `callServer` reads it as "failed".
 */
export function sessionBusyActionResponse(): Response {
  return new Response(SESSION_BUSY, { status: 503, headers: { ...SESSION_BUSY_HEADERS, "content-type": "text/plain" } });
}

/** How long to wait before the same request is sent again, in whole seconds. */
export type SessionBusy = { retryAfter: number };

function seconds(value: string | null): number | null {
  if (value === null || !/^\d{1,10}$/.test(value.trim())) return null;
  const number = Number(value.trim());
  return Number.isSafeInteger(number) ? Math.max(1, number) : null;
}

/**
 * The busy answer in a response, read from a copy so the caller can still
 * read the body, or null for any other reply. The wait is `Retry-After`, else
 * a minute.
 */
export async function readSessionBusy(response: Response): Promise<SessionBusy | null> {
  if (response.status !== 503) return null;
  try {
    const body = (await response.clone().json()) as { error?: unknown } | null;
    if (body?.error !== SESSION_BUSY) return null;
  } catch {
    return null;
  }
  return { retryAfter: seconds(response.headers.get("retry-after")) ?? SESSION_BUSY_WAIT_SECONDS };
}

/**
 * Whether a server action call failed on the busy answer (USE-226). While
 * busy the proxy answers a server action called by script with
 * `sessionBusyActionResponse()`, before any of the app runs, and Next.js's
 * action client then rejects the call with an `Error` whose message is that
 * body. So nothing was checked, changed or deleted, and the page needs no
 * session check to know it. `tests/built/busy.test.ts` pins Next.js's part.
 */
export function isSessionBusyError(error: unknown): boolean {
  return error instanceof Error && error.message === SESSION_BUSY;
}
