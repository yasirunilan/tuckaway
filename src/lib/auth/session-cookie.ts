import { combineChunks, isChunkLike, stringFromBase64URL } from "@supabase/ssr";
import { z } from "zod";

import { cookieOptions } from "@/lib/supabase/cookie-options";

// The stored session, read straight from the request's cookies with
// @supabase/ssr's own helpers (USE-162). It never goes through the auth
// library, which refreshes a session whose access token has run out: a reader
// that can refresh could use up the refresh allowance it is meant to work
// around. Sign out and the refresh watch (src/lib/supabase/refused-refresh.ts)
// read the session this way, and the refresh guard will too.

/** What @supabase/ssr puts before a value it wrote as base64url. */
const BASE64_PREFIX = "base64-";

// Only the two fields read here. Anything else in the cookie is left alone.
const storedSession = z.object({ access_token: z.string().min(1), expires_at: z.number().int().positive() });

/** The stored session's access token and when it runs out, in seconds since 1970. */
export type StoredSession = { accessToken: string; expiresAt: number };

/** A request's cookies, as Next.js and the Web's `Request` both hold them through `next/server`. */
export type CookieReader = { get(name: string): { value: string } | undefined };

/**
 * The session stored in the request's cookies, or null when there is none or
 * it cannot be read: missing chunks, a value that is not the library's, or
 * JSON without the fields.
 */
export async function readStoredSession(cookies: CookieReader, key: string = cookieOptions.name ?? ""): Promise<StoredSession | null> {
  if (key === "") return null;
  let combined: string | null;
  try {
    combined = await combineChunks(key, (name) => cookies.get(name)?.value);
  } catch {
    return null;
  }
  if (!combined) return null;
  try {
    const json = combined.startsWith(BASE64_PREFIX) ? stringFromBase64URL(combined.slice(BASE64_PREFIX.length)) : combined;
    const parsed = storedSession.safeParse(JSON.parse(json));
    return parsed.success ? { accessToken: parsed.data.access_token, expiresAt: parsed.data.expires_at } : null;
  } catch {
    return null;
  }
}

/** Whether the stored access token has not run out yet at `now` (milliseconds). */
export function stillValid(session: StoredSession, now: number): boolean {
  return session.expiresAt * 1000 > now;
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
