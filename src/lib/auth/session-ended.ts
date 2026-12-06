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

type ProbeAnswer = { data: unknown; error: unknown };

/** The part of a Supabase client this needs. */
export type ProbeClient = { rpc(name: "session_is_live"): PromiseLike<ProbeAnswer> & { abortSignal?(signal: AbortSignal): PromiseLike<ProbeAnswer> } };

/**
 * How long the probe may take. It runs on every request with a session
 * (the proxy) and before every server function, so a database that does not
 * answer must not hold them up: past this, the answer is "unclear" and the
 * request goes on, and the database still refuses an ended session's data
 * when it answers (threat 124).
 */
export const PROBE_TIMEOUT_MS = 1_500;

/**
 * Is the session this client carries still live?
 * - `true`: a clean yes, and nothing else counts as one.
 * - `false`: the database says it has ended.
 * - `null`: no usable answer (the database could not be reached or did not
 *   answer within `timeoutMs`, an error other than the ended session's).
 *   Callers decide what that means; none of them treats it as ended.
 * Never throws, and never takes much longer than `timeoutMs`.
 */
export async function sessionIsLive(client: ProbeClient, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abort = new AbortController();
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve(null);
    }, timeoutMs);
  });
  try {
    const call = client.rpc("session_is_live");
    // The request is aborted as well, so a hung connection is let go of; the
    // race below answers even where the client cannot abort.
    const asked = call.abortSignal ? call.abortSignal(abort.signal) : call;
    const answer = await Promise.race([Promise.resolve(asked), late]);
    if (answer === null) return null;
    const { data, error } = answer;
    if (error) return isSessionEnded(error) ? false : null;
    return typeof data === "boolean" ? data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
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
