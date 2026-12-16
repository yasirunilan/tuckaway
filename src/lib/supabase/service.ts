import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * The one place the service key is read. This client bypasses row-level
 * security, so a lint rule allows importing this module only from
 * `src/lib/worker/`, from the two capture-token modules it names and from
 * the sign-up module (`src/lib/auth/sign-up.ts`), and every query made with
 * it must be tied to one `user_id` (the sign-up module's, to the one address
 * a visitor typed).
 */
export function createServiceClient(env: Record<string, string | undefined> = process.env): SupabaseClient {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SECRET_KEY;
  if (!url || !key) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY must be set for the worker, capture tokens and sign-ups.");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
