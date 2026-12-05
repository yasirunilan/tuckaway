import { hashToken, isTokenShaped } from "@/lib/tokens/format";

import type { CaptureContext } from "./context";

export type Authenticators = {
  /** The context for the signed-in session, or null. */
  session(): Promise<CaptureContext | null>;
  /** The context for the live token with this hash, or null. */
  token(tokenHash: string): Promise<CaptureContext | null>;
};

// The header names the Bearer scheme: the word, in any case, and then the end
// of the header or a character that cannot be part of a scheme name. So
// `Bearer`, `bearer x` and `Bearer,x` do; `Bearerx` and `Basic x` do not.
const BEARER_SCHEME = /^bearer(?![A-Za-z0-9!#$%&'*+.^_`|~-])/i;
// One scheme, one value, nothing else on the line.
const BEARER = /^Bearer ([^\s,]+)$/i;

/**
 * Who is asking. This is the gate for the capture endpoints: the proxy lets
 * every request to them through, because a device with a token has no session.
 *
 * A request whose `Authorization` header names the Bearer scheme is a token
 * request and nothing else, whatever follows the word: its cookies are not
 * looked at, and a value that is missing, malformed, unknown or revoked is
 * refused without falling back to a session.
 *
 * Any other request is a session request, held to the session rules
 * (including the Origin check). A header with another scheme is not ours and
 * is ignored: a reverse proxy in front of the app may add HTTP Basic
 * credentials to every request, and that must not stop a signed-in browser
 * from saving. Ignoring it gives the sender nothing; only the cookie counts.
 *
 * A token is accepted in the header only, never in the address or the body.
 *
 * The server hands on the first `Authorization` line of a request and drops
 * any others, so that one decides. A client or proxy that joins two values
 * into one line with a comma sends a Bearer value that is malformed.
 */
export async function authenticate(request: Request, by: Authenticators): Promise<CaptureContext | null> {
  const header = request.headers.get("authorization")?.trim();
  if (header === undefined || !BEARER_SCHEME.test(header)) return by.session();

  const token = BEARER.exec(header)?.[1];
  // Refused before the database is asked. The reply is the same as for a
  // well-formed token that was never issued.
  if (!isTokenShaped(token)) return null;
  // The token goes no further than this line: everything after it sees the hash.
  return by.token(hashToken(token));
}
