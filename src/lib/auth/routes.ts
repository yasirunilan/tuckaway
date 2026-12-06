export const SIGN_IN_PATH = "/sign-in";
export const WORKER_RUN_PATH = "/api/worker/run";

/**
 * Paths a signed-out visitor may open. Everything else needs a session.
 *
 * An endpoint called by a program instead of a signed-in browser (a worker
 * trigger, a capture token) is turned away by the proxy with a 401 unless it
 * is listed here. Listing it removes the proxy's check and nothing else, so
 * such an endpoint must check its caller itself. The worker trigger does: it
 * runs only for a request that carries the server's secret. The two capture
 * endpoints do: `authenticate` in `src/lib/capture/` accepts a live capture
 * token or a valid session and answers 401 to everything else.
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
export const PUBLIC_PATHS: readonly string[] = [SIGN_IN_PATH, WORKER_RUN_PATH, CAPTURE_PATH, CAPTURE_UPLOAD_PATH, SHARE_TARGET_PATH];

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

export type RouteDecision =
  | { action: "continue" }
  | { action: "redirect"; to: string }
  | { action: "unauthorized" }
  | { action: "not_found"; api: boolean };

const ORIGIN = "http://tuckaway.invalid";
const MAX_PATH_LENGTH = 2048;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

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

/**
 * Where to send someone after sign-in. Only a path on this site is accepted;
 * anything else becomes the home page, so a crafted link cannot send the owner
 * to another site.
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
  if (isPublicPath(url.pathname)) return "/";

  return url.pathname + url.search;
}

/**
 * The gate, as a pure function. Deny by default: a path needs a session
 * unless it is listed in PUBLIC_PATHS.
 */
export function decideRoute(pathname: string, signedIn: boolean, search = ""): RouteDecision {
  if (isPublicPath(pathname)) {
    // Only the sign-in page is pointless with a session. A public endpoint
    // answers the same whoever calls it.
    const isSignIn = withoutTrailingSlash(pathname) === SIGN_IN_PATH;
    return signedIn && isSignIn ? { action: "redirect", to: "/" } : { action: "continue" };
  }
  // No route can have an address that cannot be decoded. A signed-in caller
  // gets the answer any unknown address gets; a signed-out one gets, below,
  // what every other address gets, so the two cannot be told apart.
  if (signedIn) {
    return isDecodablePath(pathname) && !isFrameworkPage(pathname) ? { action: "continue" } : { action: "not_found", api: isApiPath(pathname) };
  }
  // A program calling an endpoint needs a status code, not a sign-in page.
  if (isApiPath(pathname)) return { action: "unauthorized" };

  const next = safeNextPath(pathname + search);
  return {
    action: "redirect",
    to: next === "/" ? SIGN_IN_PATH : `${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`,
  };
}
