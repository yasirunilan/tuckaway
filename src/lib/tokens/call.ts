import { PAGE_ACCOUNT_HEADER, SESSION_CHECK_PATH } from "@/lib/auth/page-account";
import { isSessionBusyError, readSessionBusy } from "@/lib/auth/session-busy";

// Why a server function call from the settings page failed without an answer
// of its own. The sign-in gate in front of the page redirects a signed-out
// request to the sign-in page before the function can say `signed_out`, so
// the call ends in an error, not a reply. The page then asks the session
// check, which answers with a status and no data, and names the account the
// page was drawn for.

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;
/**
 * `session_busy`: Tuckaway is busy (USE-162). The session is kept, and nothing
 * the call asked for was done: busy is answered before any of the app runs.
 */
export type CallFailure = "signed_out" | "account_changed" | "session_busy" | "failed";

const TIMEOUT_MS = 10_000;

/** What a failed call most likely met. Never throws. */
export async function explainFailure(fetcher: Fetcher, owner: string): Promise<CallFailure> {
  try {
    const response = await fetcher(SESSION_CHECK_PATH, {
      headers: { accept: "application/json", [PAGE_ACCOUNT_HEADER]: owner },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401) return "signed_out";
    if (response.status === 409) return "account_changed";
    // The session check met busy (USE-226), so the call most likely did too.
    if (await readSessionBusy(response)) return "session_busy";
    // Still signed in as this account: the call itself failed.
    return "failed";
  } catch {
    return "failed";
  }
}

/**
 * Run a server function call. A reply is returned as it is. A call that
 * threw (no usable reply, or a redirect to the sign-in page in place of one)
 * becomes `{ ok: false, error }` with the reason from `explainFailure`. A call
 * the proxy answered busy is known for certain, so the session check, which
 * would use up the allowance the proxy is waiting for, is not asked (USE-226).
 */
export async function callServer<T>(call: () => Promise<T>, fetcher: Fetcher, owner: string): Promise<T | { ok: false; error: CallFailure }> {
  try {
    return await call();
  } catch (error) {
    if (isSessionBusyError(error)) return { ok: false, error: "session_busy" };
    return { ok: false, error: await explainFailure(fetcher, owner) };
  }
}
