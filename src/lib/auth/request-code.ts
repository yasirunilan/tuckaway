import { supabaseEnv } from "@/lib/supabase/env";

import { CODE_SENT_MESSAGE, emailSchema, INVALID_EMAIL_MESSAGE, REQUEST_FAILED_MESSAGE, type RequestCodeState } from "./sign-in-state";

// Asking for a sign-in code, from the browser (USE-31). The page sends the
// request to the sign-in service itself, as any visitor can, so the service
// limits each visitor by their own network address. Sent from the app's
// server, every visitor's request would count against the server's one
// address, and a flood through the sign-in page would stop the owner's too
// (threat 145). No Supabase client and no session come into the page:
// checking the code stays a server function, so the session reaches the
// browser only as cookies that page scripts cannot read.

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 10_000;

/**
 * Asks the sign-in service to email a code to the address, if it has an
 * account. Every answer the service gives leads to the code step with the same
 * words: nothing is read from the reply, so the screen is the same whether a
 * code was sent, one is still live, the address has no account, or the
 * service refused (threat 37). Only a request that never reached the service,
 * because the network failed or it took longer than 10 seconds, stays on the
 * email step. Never throws.
 */
export async function requestCode(
  email: unknown,
  { fetcher = (input, init) => fetch(input, init), timeoutMs = TIMEOUT_MS }: { fetcher?: Fetcher; timeoutMs?: number } = {},
): Promise<RequestCodeState> {
  const address = emailSchema.safeParse(email);
  if (!address.success) return { step: "email", error: INVALID_EMAIL_MESSAGE };

  try {
    const { url, publishableKey } = supabaseEnv();
    await fetcher(`${url.replace(/\/+$/, "")}/auth/v1/otp`, {
      method: "POST",
      headers: { apikey: publishableKey, "content-type": "application/json" },
      // The service's default is to create the account. Sign-ups are off in
      // the service too, so this is the second lock, not the only one.
      body: JSON.stringify({ email: address.data, create_user: false }),
      // No cookie goes with the request, and none is taken from the reply.
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { step: "email", error: REQUEST_FAILED_MESSAGE };
  }
  return { step: "code", email: address.data, message: CODE_SENT_MESSAGE };
}
