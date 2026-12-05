import { UNAUTHORIZED_BODY } from "./routes";

// A page of the app is drawn for one account. The browser's session can change
// under it: another tab signs out, or signs in as someone else. The page then
// still shows the first account's items while its requests carry the second
// account's cookie. So every request a page makes names the account the page
// was drawn for, and the server refuses the request when that is not the
// account the session belongs to.
//
// The header is not a credential and grants nothing. It is compared with the
// session's own user and can only turn a request that would have been served
// into a refusal. Whose data is read or written is still decided by the
// session alone; sending another account's id gets a refusal, never that
// account's data. A caller that sends no header (a capture token client, a
// script) is served as before.

export const PAGE_ACCOUNT_HEADER = "x-tuckaway-account";
export const SESSION_CHECK_PATH = "/api/session";

export const ACCOUNT_CHANGED_BODY = {
  error: "account_changed",
  message: "This page was loaded for a different account. Load it again.",
} as const;

const NO_STORE = { "cache-control": "private, no-store" };

/**
 * The refusal to send when the request names an account other than the one
 * signed in, or null when it names none or the right one. Nothing from the
 * header is put into the reply.
 */
export function accountChanged(request: Request, sessionUserId: string): Response | null {
  const named = request.headers.get(PAGE_ACCOUNT_HEADER);
  if (named === null || named === sessionUserId) return null;
  return Response.json(ACCOUNT_CHANGED_BODY, { status: 409, headers: NO_STORE });
}

export type SessionCheckDeps = {
  /** The signed-in user's id, or null. */
  userId(): Promise<string | null>;
};

/**
 * `GET /api/session`: is the browser still signed in as the account this page
 * was drawn for? 204 for yes, 409 for another account, 401 for no session. It
 * returns no data at all, so there is nothing in it to protect: the page
 * already knows its own account, and the answer is one of three fixed replies.
 */
export async function handleSessionCheck(request: Request, deps: SessionCheckDeps): Promise<Response> {
  let userId: string | null;
  try {
    userId = await deps.userId();
  } catch {
    return Response.json({ error: "server_error", message: "The session could not be checked. Try again." }, { status: 500, headers: NO_STORE });
  }
  if (!userId) return Response.json(UNAUTHORIZED_BODY, { status: 401, headers: NO_STORE });

  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") {
    return Response.json({ error: "forbidden_origin", message: "This request did not come from the app." }, { status: 403, headers: NO_STORE });
  }
  // A check that names no account has nothing to compare, and is refused
  // rather than answered "yes".
  if (request.headers.get(PAGE_ACCOUNT_HEADER) === null) {
    return Response.json({ error: "account_missing", message: "The request names no account." }, { status: 400, headers: NO_STORE });
  }
  return accountChanged(request, userId) ?? new Response(null, { status: 204, headers: NO_STORE });
}
