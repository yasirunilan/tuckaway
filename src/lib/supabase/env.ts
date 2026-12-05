/**
 * The two public Supabase settings. The secret key is deliberately not read
 * here: the app talks to the database as the signed-in user, never around the
 * per-user access rules.
 */
export function supabaseEnv(): { url: string; publishableKey: string } {
  // Written out in full so the bundler can inline them.
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) {
    throw new Error(
      "NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must be set. See .env.example.",
    );
  }
  return { url, publishableKey };
}
