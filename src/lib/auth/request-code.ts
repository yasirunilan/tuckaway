import { supabaseEnv } from "@/lib/supabase/env";

import { CODE_SENT_MESSAGE, emailSchema, INVALID_EMAIL_MESSAGE, REQUEST_FAILED_MESSAGE, REQUEST_LATER_MESSAGE, type RequestCodeState } from "./sign-in-state";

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
 * The two refusals the sign-in service makes before it reads the address
 * (USE-103): the limit on code requests from one network address, and a
 * missing or failed security check. Both come from its middleware, which
 * runs before the handler looks the address up, so they say nothing about
 * any account. `over_email_send_rate_limit` is not one: the service checks
 * it after finding the account, so it must look like any other answer
 * (threat 37).
 */
const REFUSED_BEFORE_ADDRESS: ReadonlyArray<readonly [number, string]> = [
  [429, "over_request_rate_limit"],
  [400, "captcha_failed"],
];

/** The reply's error code, as the service writes it now (`error_code`) or did before (`code`, when it is text). */
async function errorCode(reply: Response): Promise<string | undefined> {
  try {
    const body: unknown = await reply.json();
    if (typeof body !== "object" || body === null) return undefined;
    const { error_code: current, code: legacy } = body as Record<string, unknown>;
    if (typeof current === "string") return current;
    return typeof legacy === "string" ? legacy : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Asks the sign-in service to email a code to the address, if it has an
 * account. Every answer the service gives leads to the code step with the same
 * words, so the screen is the same whether a code was sent, one is still
 * live, the address has no account, or the service refused (threat 37). Two
 * exceptions, the same for every address: a request that never reached the
 * service, because the network failed or it took longer than 10 seconds,
 * stays on the email step with an error; and one the service refused before
 * it read the address stays there with REQUEST_LATER_MESSAGE as a notice.
 * Only the status and the error code of a 400 or a 429 are read, never
 * anything else. `captchaToken` is the security check's token, sent when the
 * page has one (USE-103). Never throws.
 */
export async function requestCode(
  email: unknown,
  {
    captchaToken,
    fetcher = (input, init) => fetch(input, init),
    timeoutMs = TIMEOUT_MS,
  }: { captchaToken?: string; fetcher?: Fetcher; timeoutMs?: number } = {},
): Promise<RequestCodeState> {
  const address = emailSchema.safeParse(email);
  if (!address.success) return { step: "email", error: INVALID_EMAIL_MESSAGE };

  let reply: Response;
  try {
    const { url, publishableKey } = supabaseEnv();
    reply = await fetcher(`${url.replace(/\/+$/, "")}/auth/v1/otp`, {
      method: "POST",
      headers: { apikey: publishableKey, "content-type": "application/json" },
      body: JSON.stringify({
        email: address.data,
        // The service's default is to create the account. Sign-ups are off in
        // the service too, so this is the second lock, not the only one.
        create_user: false,
        // The service's own security check, once the deployer turns it on
        // (README, "The security check"). Without a token the key is left out,
        // and the service then refuses the request with `captcha_failed`.
        ...(captchaToken === undefined ? {} : { gotrue_meta_security: { captcha_token: captchaToken } }),
      }),
      // No cookie goes with the request, and none is taken from the reply.
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { step: "email", error: REQUEST_FAILED_MESSAGE };
  }
  if (REFUSED_BEFORE_ADDRESS.some(([status]) => status === reply.status)) {
    const code = await errorCode(reply);
    if (REFUSED_BEFORE_ADDRESS.some(([status, name]) => status === reply.status && name === code)) {
      return { step: "email", notice: REQUEST_LATER_MESSAGE };
    }
  }
  return { step: "code", email: address.data, message: CODE_SENT_MESSAGE };
}
