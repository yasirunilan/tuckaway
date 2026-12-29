import { combineChunks, createChunks, isChunkLike, stringFromBase64URL, stringToBase64URL } from "@supabase/ssr";

import { sessionCookieOptions } from "@/lib/supabase/cookie-options";

import type { Jar } from "../db/app-session";

// A session whose hour is up, so that the proxy must refresh it (USE-162), for
// the tests that meet the busy page.

const SESSION = sessionCookieOptions(true).name!;

/** The session stored in `jar`, whole or in chunks, as @supabase/ssr reads it. */
export async function storedSession(jar: Jar): Promise<{ refresh_token: string; expires_at: number } | null> {
  const value = await combineChunks(SESSION, (name) => jar.get(name));
  return value?.startsWith("base64-") ? JSON.parse(stringFromBase64URL(value.slice("base64-".length))) : null;
}

/** The same session, marked as having run out ten minutes ago: the proxy must refresh it. */
export async function expired(jar: Jar): Promise<Jar> {
  const session = await storedSession(jar);
  if (!session) throw new Error("no session cookie");
  session.expires_at = Math.floor(Date.now() / 1000) - 600;
  const next = new Map([...jar].filter(([name]) => !isChunkLike(name, SESSION)));
  for (const chunk of createChunks(SESSION, `base64-${stringToBase64URL(JSON.stringify(session))}`)) next.set(chunk.name, chunk.value);
  return next;
}
