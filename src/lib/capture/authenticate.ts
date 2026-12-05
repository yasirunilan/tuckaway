import { hashToken, isTokenShaped } from "@/lib/tokens/format";

import type { CaptureContext } from "./context";

export type Authenticators = {
  /** The context for the signed-in session, or null. */
  session(): Promise<CaptureContext | null>;
  /** The context for the live token with this hash, or null. */
  token(tokenHash: string): Promise<CaptureContext | null>;
};

// One scheme, one value, nothing else on the line.
const BEARER = /^Bearer ([^\s,]+)$/i;

/**
 * Who is asking. This is the gate for the capture endpoints: the proxy lets
 * every request to them through, because a device with a token has no session.
 *
 * A request with an `Authorization` header is a token request and nothing
 * else: its cookies are not looked at, and a header that is wrong, malformed
 * or names a revoked token is refused without falling back to a session. A
 * request without the header is a session request. A token is accepted in the
 * header only, never in the address or the body.
 */
export async function authenticate(request: Request, by: Authenticators): Promise<CaptureContext | null> {
  const header = request.headers.get("authorization");
  if (header === null) return by.session();

  const token = BEARER.exec(header.trim())?.[1];
  // Refused before the database is asked. The reply is the same as for a
  // well-formed token that was never issued.
  if (!isTokenShaped(token)) return null;
  // The token goes no further than this line: everything after it sees the hash.
  return by.token(hashToken(token));
}
