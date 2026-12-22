import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// The one place the service key is read. It bypasses row-level security, so
// a lint rule allows importing this module only from `src/lib/worker/`, from
// the two capture-token modules it names, from the sign-up module
// (`src/lib/auth/sign-up.ts`), from the image-read module
// (`src/lib/storage/read-own-image.ts`) and from the review sign-in module
// (`src/lib/auth/review-sign-in.ts`), and every call made with it must be
// tied to one `user_id` (the sign-up module's, to the one address a visitor
// typed; the image-read module's, to one file in the signed-in person's own
// folder; the review sign-in module's, to the one review account). CLAUDE.md
// rule 2.

const MISSING =
  "NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY must be set for the worker, capture tokens, sign-ups, reading images and the review sign-in.";

/** A client with the service key. */
export function createServiceClient(env: Record<string, string | undefined> = process.env): SupabaseClient {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error(MISSING);
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/**
 * The headers supabase-js sends with the service key, for the one raw
 * storage read that cannot go through the client (the image route's, which
 * must send If-None-Match: USE-133). Never logged, never put in an error.
 */
export function serviceStorageHeaders(env: Record<string, string | undefined> = process.env): { apikey: string; authorization: string } {
  const key = env.SUPABASE_SECRET_KEY;
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !key) throw new Error(MISSING);
  return { apikey: key, authorization: `Bearer ${key}` };
}
