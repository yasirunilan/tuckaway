import { CLEAR_CACHE_PATH } from "@/lib/security/picture-cache";

export const SIGN_IN_PATH = "/sign-in";
/**
 * The second step of sign-in, for an account with an authenticator app
 * (USE-49). Not public: only a session that has given the email code and not
 * yet the app code is let in.
 */
export const APP_CODE_PATH = "/sign-in/app-code";
export const WORKER_RUN_PATH = "/api/worker/run";
/** The daily backup (USE-47): the worker route's secret and check, on its own schedule. */
export const BACKUP_RUN_PATH = "/api/backup/run";

/**
 * The request's session, as the proxy found it.
 * - `none`: no session, or one that has ended.
 * - `complete`: a session that reaches the account's data. A session the
 *   database gave no usable answer about counts as this; the database still
 *   refuses its data (threat 124).
 * - `email_code`: a session that has given only the email code, on an account
 *   with an authenticator app. It reaches the app-code step and nothing else.
 * - `session_busy`: a session whose access token has run out and could not be
 *   refreshed, because the sign-in service turned the refresh away for its
 *   allowance (threat 253) or gave no answer (threat 124). It is kept, not
 *   ended: the proxy answers "busy" in place of the page or endpoint (USE-162).
 */
export type SessionKind = "none" | "complete" | "email_code" | "session_busy";

/**
 * Paths a signed-out visitor may open. Everything else needs a session.
 *
 * An endpoint called by a program instead of a signed-in browser (a worker
 * trigger, a capture token) is turned away by the proxy with a 401 unless it
 * is listed here. Listing it removes the proxy's check and nothing else, so
 * such an endpoint must check its caller itself. The worker trigger does: it
 * runs only for a request that carries the server's secret. The two capture
 * endpoints do: `authenticate` in `src/lib/capture/` accepts a live capture
 * token or a valid session and answers 401 to everything else. The backup
 * trigger checks the worker's secret in the same way.
 */
export const CAPTURE_PATH = "/api/capture";
export const CAPTURE_UPLOAD_PATH = "/api/capture/upload";
/**
 * The share target's server fallback, reached only when the service worker
 * did not catch a share. It reads nothing and saves nothing: it sends every
 * caller to "Not saved". Public so a signed-out share is not answered with
 * the proxy's 307, which would replay the multipart POST to the sign-in page.
 */
export const SHARE_TARGET_PATH = "/share-target";
/**
 * "Continue with Google" (USE-119): the link that starts it, and the address
 * Supabase sends the browser back to with a one-time code. Both are reached
 * signed out, so both are public, matched exactly like the sign-in page.
 * Neither reads or writes anything of an account's: the start asks nothing of
 * the database, and the return checks the code's shape and the browser's own
 * verifier before it asks Supabase for a session (src/lib/auth/google-flow.ts).
 */
export const GOOGLE_START_PATH = "/sign-in/google";
export const GOOGLE_CALLBACK_PATH = "/sign-in/google/callback";
/**
 * The create-account step (USE-106): reached signed out, so public, matched
 * exactly like the sign-in page. Under `/sign-in`, so the deployment's rate
 * rule on POSTs to paths starting `/sign-in` covers it, and a path of its own
 * that only sign-ups POST to, for the bot check (USE-103). Its server
 * function checks its caller itself (src/lib/auth/sign-up-flow.ts).
 */
export const SIGN_UP_PATH = "/sign-in/create";
/**
 * "Sign out" (USE-162): a plain form post from Settings and from the busy
 * page. Public, and passed on with the session's cookies as they are when
 * the refresh guard has checked the token (or, with legacy keys, the
 * cookie's shape), busy and half-finished sessions included, and without them
 * otherwise, which the proxy clears on the reply (USE-225). It reads the
 * session itself, never refreshes it, and accepts only a post from the app's
 * own page (src/lib/auth/sign-out.ts).
 */
export const SIGN_OUT_PATH = "/api/sign-out";
export const PUBLIC_PATHS: readonly string[] = [
  SIGN_IN_PATH,
  SIGN_UP_PATH,
  GOOGLE_START_PATH,
  GOOGLE_CALLBACK_PATH,
  WORKER_RUN_PATH,
  BACKUP_RUN_PATH,
  CAPTURE_PATH,
  CAPTURE_UPLOAD_PATH,
  SHARE_TARGET_PATH,
  // The background clear of this browser's picture cache (USE-173), called
  // by the sign-in pages, which are reached signed out. It reads no session,
  // data or storage, and checks its caller itself: it asks for the clear only
  // on a POST from the app's own page that carries the picture marker
  // (src/lib/security/picture-cache.ts).
  CLEAR_CACHE_PATH,
  SIGN_OUT_PATH,
];

/**
 * Public paths passed on while busy, with the session's cookies taken off the
 * request: none needs a session. The worker and backup triggers check the
 * worker's secret, the share target's fallback reads nothing, and the picture
 * cache's clear reads no session.
 */
const PASSED_WHILE_BUSY: readonly string[] = [WORKER_RUN_PATH, BACKUP_RUN_PATH, SHARE_TARGET_PATH, CLEAR_CACHE_PATH];

/**
 * The body of every 401 from an endpoint, whether the proxy or the endpoint's
 * own check sent it. A fixed code in `error` and a sentence in `message`, the
 * shape of every other refusal.
 */
export const UNAUTHORIZED_BODY = { error: "unauthorized", message: "Sign in first." } as const;

/**
 * The body of the 404 the proxy sends for an endpoint address it will not
 * pass on. The words of the not-found page, and the same body the item
 * endpoints send for an item that is not there.
 */
export const NOT_FOUND_BODY = { error: "not_found", message: "There is nothing at this address." } as const;

/** Where the proxy sends a page address it will not pass on: no route has it, so the signed-in area's not-found page answers. */
export const NOT_FOUND_PATH = "/not-found";

/**
 * `busy`: the session is kept and the proxy answers in the place of what was
 * asked for (USE-162). `page`: the busy page, or for a server action called by
 * script its plain-text answer. `api`: the busy 503. `capture`: passed on when
 * the request carries a capture token, which needs no session; otherwise the
 * busy 503.
 */
export type RouteDecision =
  | { action: "continue" }
  | { action: "redirect"; to: string }
  | { action: "unauthorized" }
  | { action: "not_found"; api: boolean }
  | { action: "busy"; kind: "page" | "api" | "capture" };

const ORIGIN = "http://tuckaway.invalid";
const MAX_PATH_LENGTH = 2048;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
/**
 * The only fragment a path after sign-in keeps: one section of a page, such
 * as `#sign-in` on settings. It never reaches the server, and the page that
 * reads it compares it with a fixed list (USE-49).
 */
const SECTION_FRAGMENT = /^#[a-z][a-z0-9-]{0,39}$/;

function withoutTrailingSlash(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

// A page is matched with or without a trailing slash. An endpoint is matched
// exactly, so nothing that only looks like a listed endpoint gets past.
function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.includes(isApiPath(pathname) ? pathname : withoutTrailingSlash(pathname));
}

/**
 * False for a path with a percent escape that cannot be decoded, such as
 * `%zz`, a bare `%` or bytes that are not UTF-8. Next.js answers such an
 * address with a bare 500 when it tries to match it to a route, so the proxy
 * answers it first.
 */
export function isDecodablePath(pathname: string): boolean {
  try {
    decodeURIComponent(pathname);
    return true;
  } catch {
    return false;
  }
}

/**
 * The path without its trailing slashes, or null when it has none. The proxy
 * redirects to it, as Next.js would; "//" and the like become "/".
 */
export function trailingSlashTarget(pathname: string): string | null {
  if (pathname === "/" || !pathname.endsWith("/")) return null;
  return pathname.replace(/\/+$/, "") || "/";
}

/**
 * The addresses of Next.js's own prebuilt not-found and error pages. Asked
 * for directly they are sent from the build, marked for a shared cache for a
 * year, with scripts that carry no nonce: the page would be blank and the
 * reply would hold this request's nonce in a cache. No link leads there, so
 * they get what an unknown address gets. Takes an address that can be decoded.
 */
export const FRAMEWORK_PAGE_PATHS: readonly string[] = ["/_not-found", "/_global-error"];

export function isFrameworkPage(pathname: string): boolean {
  return FRAMEWORK_PAGE_PATHS.includes(withoutTrailingSlash(decodeURIComponent(pathname)));
}

/** A path under the sign-in page: the email step itself, the app-code step, or any address beneath them. */
function isSignInPath(pathname: string): boolean {
  return pathname === SIGN_IN_PATH || pathname.startsWith(`${SIGN_IN_PATH}/`);
}

/**
 * Where to send someone after sign-in. Only a path on this site is accepted;
 * anything else becomes the home page, so a crafted link cannot send the owner
 * to another site, and nothing under the sign-in page is a place to land. A
 * fragment is kept only when it names a section (`#sign-in`); any other is
 * dropped and the path kept.
 */
export function safeNextPath(input: unknown): string {
  if (typeof input !== "string" || input.length === 0 || input.length > MAX_PATH_LENGTH) return "/";
  if (!input.startsWith("/") || input.startsWith("//")) return "/";
  if (input.includes("\\") || CONTROL_CHARACTERS.test(input)) return "/";

  let url: URL;
  let decodedPath: string;
  try {
    url = new URL(input, ORIGIN);
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    return "/";
  }
  if (url.origin !== ORIGIN) return "/";
  // An encoded "//host" or backslash is harmless to this app but may not be to
  // whatever decodes the address next, so it is refused as well.
  if (decodedPath.includes("//") || decodedPath.includes("\\") || CONTROL_CHARACTERS.test(decodedPath)) return "/";
  if (isPublicPath(url.pathname) || isSignInPath(url.pathname) || isSignInPath(withoutTrailingSlash(decodedPath))) return "/";

  return url.pathname + url.search + (SECTION_FRAGMENT.test(url.hash) ? url.hash : "");
}

/** The email step, leading back to `next` (already checked with safeNextPath). */
export function signInPathFor(next: string): string {
  return next === "/" ? SIGN_IN_PATH : `${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`;
}

/**
 * Set on the email step by "Sign in again", "Use a different account" and
 * "Start again" (USE-49), whose design has the email field take focus. It
 * carries nothing else, so a link that sets it only moves the cursor.
 */
export const SIGN_IN_AGAIN_PARAM = "again";

/** The create-account step, leading back to `next` (already checked with safeNextPath). It never carries an address. */
export function signUpPathFor(next: string): string {
  return next === "/" ? SIGN_UP_PATH : `${SIGN_UP_PATH}?next=${encodeURIComponent(next)}`;
}

/** The email step after "Sign in again" and its kin: leading back to `next`, with the email field focused. */
export function signInAgainPathFor(next: string): string {
  const path = signInPathFor(next);
  return `${path}${path.includes("?") ? "&" : "?"}${SIGN_IN_AGAIN_PARAM}=1`;
}

/** The app-code step, leading back to `next` (already checked with safeNextPath). */
export function appCodePathFor(next: string): string {
  return next === "/" ? APP_CODE_PATH : `${APP_CODE_PATH}?next=${encodeURIComponent(next)}`;
}

/** Where the page at this address leads after sign-in: its own `next`, checked. */
function nextOf(search: string): string {
  return safeNextPath(new URLSearchParams(search).get("next"));
}

/**
 * The gate, as a pure function. Deny by default: a path needs a complete
 * session unless it is listed in PUBLIC_PATHS. A session that has given only
 * the email code reaches the app-code step and the public paths, and nothing
 * else; the proxy passes it on to a public path without its cookies.
 */
export function decideRoute(pathname: string, session: SessionKind, search = ""): RouteDecision {
  if (session === "session_busy") return busyDecision(pathname);
  const page = !isApiPath(pathname) && withoutTrailingSlash(pathname);
  if (page === APP_CODE_PATH) {
    if (session === "email_code") return { action: "continue" };
    // Finished: where the sign-in was leading. Not started: the email step first.
    return { action: "redirect", to: session === "complete" ? nextOf(search) : signInPathFor(nextOf(search)) };
  }
  if (isPublicPath(pathname)) {
    // Only the sign-in page and the create-account step are pointless with a
    // session. A public endpoint answers the same whoever calls it.
    if ((page !== SIGN_IN_PATH && page !== SIGN_UP_PATH) || session === "none") return { action: "continue" };
    return { action: "redirect", to: session === "complete" ? "/" : appCodePathFor(nextOf(search)) };
  }
  // No route can have an address that cannot be decoded. A signed-in caller
  // gets the answer any unknown address gets; a signed-out one gets, below,
  // what every other address gets, so the two cannot be told apart.
  if (session === "complete") {
    return isDecodablePath(pathname) && !isFrameworkPage(pathname) ? { action: "continue" } : { action: "not_found", api: isApiPath(pathname) };
  }
  // A program calling an endpoint needs a status code, not a sign-in page.
  if (isApiPath(pathname)) return { action: "unauthorized" };

  const next = safeNextPath(pathname + search);
  return { action: "redirect", to: session === "email_code" ? appCodePathFor(next) : signInPathFor(next) };
}

/**
 * The gate while busy (USE-162). Nothing goes to sign-in and nothing ends: a
 * page address, the sign-in pages and both Google steps included, gets the
 * busy page, and an endpoint the busy 503. Sign out and the public paths that
 * need no session are passed on, and an address no route has gets what it
 * gets today.
 */
function busyDecision(pathname: string): RouteDecision {
  const api = isApiPath(pathname);
  if (!isDecodablePath(pathname) || isFrameworkPage(pathname)) return { action: "not_found", api };
  const path = api ? pathname : withoutTrailingSlash(pathname);
  if (path === SIGN_OUT_PATH || PASSED_WHILE_BUSY.includes(path)) return { action: "continue" };
  if (path === CAPTURE_PATH || path === CAPTURE_UPLOAD_PATH) return { action: "busy", kind: "capture" };
  return { action: "busy", kind: api ? "api" : "page" };
}
