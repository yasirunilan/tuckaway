import { type CookieReader, readStoredSession } from "@/lib/auth/session-cookie";

// Notes when the sign-in service turns a session refresh away for its
// allowance (USE-162, threat 253).
//
// The auth library does not retry a 429, and when the access token has run
// out it then removes the stored session; @supabase/ssr hands that removal to
// the cookie writer, which would delete the session cookies and sign the
// person out. The refresh was refused, not the session, so the client this
// fetch is given to drops that write (src/proxy.ts and ./server.ts), and the
// proxy answers "busy" in the page's place.
//
// Inside the token's last 90 seconds the library keeps the session instead,
// and the request is signed in. Then nothing is dropped, so a sign-out later
// in the same request still clears the cookies: the proxy's for a session
// the database says has ended, and on the server Sign in again, Sign out
// everywhere and Delete account.
//
// It passes every call through unchanged and reads nothing but the status
// and the address. Only a POST to the token endpoint with the refresh grant
// is marked: a 429 from any other call (`/user`, the PKCE grant, a password)
// is not a refused refresh. On a refused refresh it also reads when the
// stored access token runs out, from the cookies, never through the library.

export type RefreshWatch = {
  /** The fetch to hand the client as `global.fetch`. */
  fetch: typeof fetch;
  /** Whether a refresh was turned away with 429 on this client so far. */
  refused(): boolean;
  /**
   * Whether the cookie writer drops this client's writes now: a refresh was
   * turned away and the stored access token has run out, which is when the
   * library removes the session for the refusal (auth-js `_callRefreshToken`).
   * Asked at each write, so it never lets that removal through: time only
   * moves on from the library's own check.
   */
  holding(): boolean;
};

function addressOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

function methodOf(input: Parameters<typeof fetch>[0], init: RequestInit | undefined): string {
  return (init?.method ?? (typeof input === "object" && !(input instanceof URL) ? input.method : "GET")).toUpperCase();
}

/** Whether a call is the refresh of a stored session, made to `supabaseUrl`'s token endpoint. */
export function isRefreshCall(supabaseUrl: string, input: Parameters<typeof fetch>[0], init?: RequestInit): boolean {
  if (methodOf(input, init) !== "POST") return false;
  let address: URL;
  let token: URL;
  try {
    address = new URL(addressOf(input));
    token = new URL(`${supabaseUrl.replace(/\/+$/, "")}/auth/v1/token`);
  } catch {
    return false;
  }
  return address.origin === token.origin && address.pathname === token.pathname && address.searchParams.get("grant_type") === "refresh_token";
}

/**
 * A watch for one client, so for one request: never shared between requests.
 * `cookies` are the ones the client reads the session from.
 */
export function watchRefresh(supabaseUrl: string, cookies: CookieReader, inner: typeof fetch = (input, init) => fetch(input, init)): RefreshWatch {
  let refused = false;
  // When the stored access token runs out, in seconds; 0 when there is none to read.
  let runsOut = 0;
  return {
    fetch: async (input, init) => {
      const response = await inner(input, init);
      if (response.status === 429 && isRefreshCall(supabaseUrl, input, init)) {
        // Read before the library sees the answer, so before it removes anything.
        runsOut = (await readStoredSession(cookies))?.expiresAt ?? 0;
        refused = true;
      }
      return response;
    },
    refused: () => refused,
    holding: () => refused && runsOut * 1000 <= Date.now(),
  };
}
