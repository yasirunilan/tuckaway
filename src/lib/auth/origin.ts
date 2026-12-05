/**
 * True when a request was made by a page of this app itself.
 *
 * A route handler that changes something and is authenticated by the session
 * cookie must call this: unlike server actions, route handlers get no origin
 * check from Next.js. A browser attaches `Origin` to every cross-site POST and
 * a page cannot forge it, so another site cannot pass.
 *
 * The app's own address is taken from the request, the way Next.js does for
 * server actions: `X-Forwarded-Host` when a proxy set it, otherwise `Host`. A
 * page on another site cannot set either header on a request from the
 * victim's browser.
 *
 * A request with no `Origin` is refused. Programs that call an endpoint with
 * a session cookie must send it; programs without a browser should use a
 * capture token instead, which needs no origin check.
 *
 * Only the headers are read, so a server function can pass those of the
 * request it is running for.
 */
export function isSameOrigin(request: { headers: Pick<Headers, "get"> }): boolean {
  // Sent by every current browser and not settable by page script.
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;

  const origin = request.headers.get("origin");
  if (!origin) return false;
  let originHost: string;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    originHost = parsed.host;
  } catch {
    // Includes the literal "null" that sandboxed pages and some redirects send.
    return false;
  }

  const forwarded = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = (forwarded || request.headers.get("host") || "").toLowerCase();
  return host !== "" && originHost === host;
}
