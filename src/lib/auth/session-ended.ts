import { UNAUTHORIZED_BODY } from "./routes";

// A session can stop reaching data while its access token is still within its
// hour: "Sign out" in another tab, "Sign out everywhere" on another device, or
// the account deleted end it (USE-48); once the account has an authenticator
// app, a session that has given only the email code reaches nothing until it
// gives a code from the app (USE-49); and a stopped account's sessions reach
// nothing (USE-265). The database then refuses the token (the migrations
// 20261206230000_session_liveness.sql, 20261207060000_second_step.sql and
// 20261223060000_stopped_account_checks.sql): the Data API answers 401 with
// one of the codes below, and storage acts as if the files were not there.
// The proxy turns such a request away before it reaches a page or an
// endpoint; this is the backstop for one that got past it, so the answer is
// "signed out" and never a server error.

/** The code PostgREST answers with when the request's session has ended. */
export const SESSION_ENDED_CODE = "session_ended";
/** The code PostgREST answers with when the session has given only the email code on an account with an authenticator app. */
export const SECOND_FACTOR_REQUIRED_CODE = "second_factor_required";
/** The code PostgREST answers with when the request's account is stopped, whatever its session (USE-265). First of the three. */
export const ACCOUNT_STOPPED_CODE = "account_stopped";

function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
}

/** Whether a database error is the refusal of an ended session. */
export function isSessionEnded(error: unknown): boolean {
  return codeOf(error) === SESSION_ENDED_CODE;
}

/** Whether a database error is the refusal of a session that has not given its app code. */
export function isSecondFactorRequired(error: unknown): boolean {
  return codeOf(error) === SECOND_FACTOR_REQUIRED_CODE;
}

/** Whether a database error is the refusal of a stopped account's session. */
export function isAccountStopped(error: unknown): boolean {
  return codeOf(error) === ACCOUNT_STOPPED_CODE;
}

/** Whether a database error is any of the three refusals of the session above, each of them signed out to the app. */
export function isSessionRefused(error: unknown): boolean {
  return isSessionEnded(error) || isSecondFactorRequired(error) || isAccountStopped(error);
}

/**
 * What the database says about the request's session.
 * - `live`: it reaches the account's data.
 * - `ended`: it has ended.
 * - `second_factor_required`: it has given only the email code, and the
 *   account has an authenticator app.
 * - `stopped`: the owner has stopped the account (USE-265), whatever the
 *   session. The database answers it before the other two.
 */
export type SessionState = "live" | "ended" | "second_factor_required" | "stopped";

type ProbeAnswer = { data: unknown; error: unknown };

/** The part of a Supabase client this needs. */
export type ProbeClient = { rpc(name: "session_state"): PromiseLike<ProbeAnswer> & { abortSignal?(signal: AbortSignal): PromiseLike<ProbeAnswer> } };

/**
 * How long the probe may take. It runs on every request with a session
 * (the proxy) and before every server function, so a database that does not
 * answer must not hold them up: past this, the answer is "unclear" and the
 * request goes on, and the database still refuses the session's data when it
 * answers (threat 124).
 */
export const PROBE_TIMEOUT_MS = 1_500;

const STATES: readonly unknown[] = ["live", "ended", "second_factor_required", "stopped"] satisfies SessionState[];

/**
 * The database's answer for the session this client carries, from
 * `public.session_state` or from the pre-request's refusal of the call, or
 * `null` when there was no usable answer: the database could not be reached
 * or did not answer within `timeoutMs`, or answered with another error or
 * something else. Callers decide what `null` means; none of them treats it as
 * ended. Only `live` is a clean yes. Never throws, and never takes much longer
 * than `timeoutMs`.
 */
export async function sessionState(client: ProbeClient, timeoutMs = PROBE_TIMEOUT_MS): Promise<SessionState | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abort = new AbortController();
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve(null);
    }, timeoutMs);
  });
  try {
    const call = client.rpc("session_state");
    // The request is aborted as well, so a hung connection is let go of; the
    // race below answers even where the client cannot abort.
    const asked = call.abortSignal ? call.abortSignal(abort.signal) : call;
    const answer = await Promise.race([Promise.resolve(asked), late]);
    if (answer === null) return null;
    const { data, error } = answer;
    if (error) {
      if (isAccountStopped(error)) return "stopped";
      if (isSessionEnded(error)) return "ended";
      if (isSecondFactorRequired(error)) return "second_factor_required";
      return null;
    }
    return STATES.includes(data) ? (data as SessionState) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether an answer of `sessionState` refuses the session: every answer but
 * `live`. Each is "signed out" to the app. No usable answer (`null`) is not.
 */
export function isRefusedState(state: SessionState | null): state is Exclude<SessionState, "live"> {
  return state !== null && state !== "live";
}

/**
 * True only when the database says the session cannot reach the account's
 * data: it has ended, it has not given its app code, or its account is
 * stopped. Each is "signed out" to the app. No usable answer is false.
 */
export async function sessionEnded(client: ProbeClient): Promise<boolean> {
  return isRefusedState(await sessionState(client));
}

const NO_STORE = { "cache-control": "private, no-store" };

/**
 * An endpoint's reply, with a server error turned into the signed-out reply
 * when the reason was a session the database refuses (`sessionEnded`). The
 * question is asked only for a server error, so a request that went well
 * costs nothing more.
 */
export async function signedOutIfEnded(response: Response, ended: (() => Promise<boolean>) | undefined): Promise<Response> {
  if (response.status < 500 || !ended) return response;
  return (await ended()) ? Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE }) : response;
}
