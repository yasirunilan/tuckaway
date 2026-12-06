import { UNAUTHORIZED_BODY } from "./routes";

// A session can end while its access token is still within its hour: "Sign
// out" in another tab, "Sign out everywhere" on another device, or the
// account deleted. The database then refuses the token (the migration
// 20261206230000_session_liveness.sql): the Data API answers 401 with the
// code below, and storage acts as if the files were not there. The proxy
// turns such a request away before it reaches a page or an endpoint; this is
// the backstop for one that got past it, so the answer is "signed out" and
// never a server error.

/** The code PostgREST answers with when the request's session has ended. */
export const SESSION_ENDED_CODE = "session_ended";

/** Whether a database error is the refusal of an ended session. */
export function isSessionEnded(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === SESSION_ENDED_CODE;
}

/** The part of a Supabase client this needs. */
export type ProbeClient = { rpc(name: "session_is_live"): PromiseLike<{ data: unknown; error: unknown }> };

/**
 * Is the session this client carries still live?
 * - `true`: a clean yes, and nothing else counts as one.
 * - `false`: the database says it has ended.
 * - `null`: no usable answer (the database could not be reached, an error
 *   other than the ended session's). Callers decide what that means; none of
 *   them treats it as ended.
 * Never throws.
 */
export async function sessionIsLive(client: ProbeClient): Promise<boolean | null> {
  try {
    const { data, error } = await client.rpc("session_is_live");
    if (error) return isSessionEnded(error) ? false : null;
    return typeof data === "boolean" ? data : null;
  } catch {
    return null;
  }
}

/** True only when the database says the session has ended. */
export async function sessionEnded(client: ProbeClient): Promise<boolean> {
  return (await sessionIsLive(client)) === false;
}

const NO_STORE = { "cache-control": "private, no-store" };

/**
 * An endpoint's reply, with a server error turned into the signed-out reply
 * when the reason was an ended session. The question is asked only for a
 * server error, so a request that went well costs nothing more.
 */
export async function signedOutIfEnded(response: Response, ended: (() => Promise<boolean>) | undefined): Promise<Response> {
  if (response.status < 500 || !ended) return response;
  return (await ended()) ? Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE }) : response;
}
