import { combineChunks, isChunkLike, stringFromBase64URL } from "@supabase/ssr";
import { z } from "zod";

import { cookieOptions } from "@/lib/supabase/cookie-options";

// The stored session, read straight from the request's cookies with
// @supabase/ssr's own helpers (USE-162). It never goes through the auth
// library, which refreshes a session whose access token has run out: a reader
// that can refresh could use up the refresh allowance it is meant to work
// around. Sign out and the refresh watch (src/lib/supabase/refused-refresh.ts)
// read two fields of it with readStoredSession, and the refresh guard
// (./refresh-guard.ts, USE-225) reads the whole shape with readFullSession,
// through the same steps.

/** What @supabase/ssr puts before a value it wrote as base64url. */
const BASE64_PREFIX = "base64-";

/** No session cookie the library would read. */
const NONE = Symbol("none");
/** A session cookie that can't be read: missing chunks, or a value that is not the library's JSON. */
const UNREADABLE = Symbol("unreadable");

/** A request's cookies, as Next.js and the Web's `Request` both hold them through `next/server`. */
export type CookieReader = { get(name: string): { value: string } | undefined };

/** The stored value, combined from its chunks and decoded as @supabase/ssr does, then parsed as JSON. */
async function storedJson(cookies: CookieReader, key: string): Promise<unknown> {
  // combineChunks finds nothing exactly when neither of these holds a value,
  // so the library would find no session and ask nothing.
  if (!cookies.get(key)?.value && !cookies.get(`${key}.0`)?.value) return NONE;
  let combined: string | null;
  try {
    combined = await combineChunks(key, (name) => cookies.get(name)?.value);
  } catch {
    return UNREADABLE;
  }
  if (!combined) return NONE;
  try {
    return JSON.parse(combined.startsWith(BASE64_PREFIX) ? stringFromBase64URL(combined.slice(BASE64_PREFIX.length)) : combined);
  } catch {
    return UNREADABLE;
  }
}

// Only the two fields read here. Anything else in the cookie is left alone.
const storedSession = z.object({ access_token: z.string().min(1), expires_at: z.number().int().positive() });

/** The stored session's access token and when it runs out, in seconds since 1970. */
export type StoredSession = { accessToken: string; expiresAt: number };

/**
 * The session stored in the request's cookies, or null when there is none or
 * it cannot be read: missing chunks, a value that is not the library's, or
 * JSON without the fields.
 */
export async function readStoredSession(cookies: CookieReader, key: string = cookieOptions.name ?? ""): Promise<StoredSession | null> {
  if (key === "") return null;
  const value = await storedJson(cookies, key);
  if (value === NONE || value === UNREADABLE) return null;
  const parsed = storedSession.safeParse(value);
  return parsed.success ? { accessToken: parsed.data.access_token, expiresAt: parsed.data.expires_at } : null;
}

/** Whether the stored access token has not run out yet at `now` (milliseconds). */
export function stillValid(session: StoredSession, now: number): boolean {
  return session.expiresAt * 1000 > now;
}

// The whole shape of a session the sign-in service could have issued (the
// plan for USE-225, step 1). There is no `iss` check: a custom auth domain
// would change it.
//
// A token part is base64url as auth-js's own decoder takes it, so nothing
// the library would refuse to decode passes here.
const TOKEN_PART = /^([a-z0-9_-]{4})*($|[a-z0-9_-]{3}$|[a-z0-9_-]{2}$)$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const wholeSession = z.object({
  access_token: z.string().min(1),
  // Printable, without spaces, as the service's tokens are.
  refresh_token: z.string().regex(/^[\x21-\x7e]{1,512}$/),
  expires_at: z.number(),
});
const tokenClaims = z.object({ sub: z.string().regex(UUID), session_id: z.string().regex(UUID), exp: z.number(), iat: z.number().optional() });
const tokenHeader = z.object({ alg: z.string().optional(), kid: z.string().optional() });

/** A stored session with every part the refresh guard checks. */
export type FullSession = {
  accessToken: string;
  refreshToken: string;
  /** When the stored access token runs out, as the cookie says, in seconds since 1970. */
  expiresAt: number;
  /** The token's header: its algorithm and key id, when it names them. */
  header: { alg: string | null; kid: string | null };
  /** The token's claims, as the cookie says: nothing here is checked against a signature. */
  claims: { sub: string; sessionId: string; exp: number; iat: number | null };
};

/** A JSON object, or null for anything else: an array, a string, null. */
function jsonObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * A token's header and payload, decoded and not checked: null unless it is
 * three base64url parts, the first two JSON objects.
 */
export function decodeToken(token: string): { header: Record<string, unknown>; payload: Record<string, unknown> } | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every((part) => TOKEN_PART.test(part))) return null;
  try {
    const header = jsonObject(stringFromBase64URL(parts[0]));
    const payload = jsonObject(stringFromBase64URL(parts[1]));
    return header && payload ? { header, payload } : null;
  } catch {
    return null;
  }
}

/**
 * The session stored in the request's cookies, with its token's header and
 * claims decoded: `"none"` when no session cookie would be read, `"malformed"`
 * when one is there but is not of the shape the sign-in service writes (the
 * refresh guard's "not a session").
 */
export async function readFullSession(cookies: CookieReader, key: string = cookieOptions.name ?? ""): Promise<FullSession | "none" | "malformed"> {
  if (key === "") return "none";
  const value = await storedJson(cookies, key);
  if (value === NONE) return "none";
  const parsed = wholeSession.safeParse(value);
  if (!parsed.success) return "malformed";
  const token = decodeToken(parsed.data.access_token);
  if (token === null) return "malformed";
  const head = tokenHeader.safeParse(token.header);
  const claims = tokenClaims.safeParse(token.payload);
  if (!head.success || !claims.success) return "malformed";
  return {
    accessToken: parsed.data.access_token,
    refreshToken: parsed.data.refresh_token,
    expiresAt: parsed.data.expires_at,
    header: { alg: head.data.alg ?? null, kid: head.data.kid ?? null },
    claims: { sub: claims.data.sub, sessionId: claims.data.session_id, exp: claims.data.exp, iat: claims.data.iat ?? null },
  };
}

/**
 * Whether a cookie is one the auth library keeps for this app's session: the
 * session itself and its numbered chunks, and every key it derives from the
 * session's name (the code verifiers of a sign-in under way, and `-user`).
 * Wider than `isSessionCookie`, which is the session alone: Sign out deletes
 * all of these.
 */
export function isAuthStorageCookie(name: string, key: string = cookieOptions.name ?? ""): boolean {
  if (key === "") return false;
  return isChunkLike(name, key) || name.startsWith(`${key}-`);
}
