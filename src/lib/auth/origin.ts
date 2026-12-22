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
 * The scheme must match too (USE-182), so a page on `http://` the app's own
 * host is another site when the app is on `https://`. The app's scheme is
 * `X-Forwarded-Proto`, which Vercel sets, and which Next.js sets itself from
 * its own connection when nothing in front of it did: `http` for `next dev`
 * and `next start` on this computer. Without that header the request's own
 * address says, as Next.js builds that address from the same header. With
 * neither, as for bare headers that do not name it, the request is refused.
 *
 * A request with no `Origin` is refused. Programs that call an endpoint with
 * a session cookie must send it; programs without a browser should use a
 * capture token instead, which needs no origin check.
 *
 * Only the headers are read, and the address when there is one, so a server
 * function can pass the headers of the request it is running for.
 */
export function isSameOrigin(request: { headers: Pick<Headers, "get">; url?: string }): boolean {
  // Sent by every current browser and not settable by page script.
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;

  const origin = request.headers.get("origin");
  if (!origin) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    // Includes the literal "null" that sandboxed pages and some redirects send.
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;

  const scheme = ownScheme(request);
  const forwarded = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = (forwarded || request.headers.get("host") || "").toLowerCase();
  return scheme !== null && parsed.protocol === scheme && host !== "" && parsed.host === host;
}

/** The scheme the app was reached on, as `URL.protocol` writes it, or null when the request does not say. */
function ownScheme(request: { headers: Pick<Headers, "get">; url?: string }): "http:" | "https:" | null {
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwarded) return forwarded === "https" ? "https:" : forwarded === "http" ? "http:" : null;
  if (request.url === undefined) return null;
  try {
    const { protocol } = new URL(request.url);
    return protocol === "https:" || protocol === "http:" ? protocol : null;
  } catch {
    return null;
  }
}
