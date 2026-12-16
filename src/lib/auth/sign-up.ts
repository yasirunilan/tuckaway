import "server-only";

import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createServiceClient } from "@/lib/supabase/service";

// The sign-up module (USE-106, CLAUDE.md rule 2, decision 135). It holds the
// service key, and with it only creates and confirms the account for the
// one address a visitor typed, after the sign-up checks have passed
// (src/lib/auth/sign-up-flow.ts). It never changes, lists or deletes any
// other account, and never sends an email: the browser asks for the code
// itself afterwards, as on sign-in (threat 145).
//
// The account is made as `pnpm owner:create` makes one: an invitation that
// is never sent, confirmed at once, so no password is ever stored (threat
// 12). The invitation carries a marker, a random id for this one request,
// which the database reads to hold the account to the cap at its first
// sign-in, and to remove it if nobody claims it (after an hour once its
// newest code has expired, after 24 hours whatever its codes;
// supabase/migrations/20261216100000_sign_ups.sql).

/**
 * - `created`: this call made the account and confirmed it.
 * - `existing`: an account already uses the address, or the sign-in service
 *   returned one this call did not make. This call confirms nothing and
 *   records no terms on it. One case does change it: an account for the
 *   address made by someone else between the address check and the
 *   invitation, and not yet confirmed, has its invitation rewritten
 *   (`confirmation_token`, `invited_at`, `confirmation_sent_at`), as any
 *   invitation for an unconfirmed address does. It stays unconfirmed.
 * - `failed`: anything else. An account this call made but could not
 *   confirm is left for the scheduled run, which removes it after an hour.
 */
export type SignUpOutcome = "created" | "existing" | "failed";

/** The user-metadata key of the marker; the database reads the same name. */
export const SIGN_UP_MARKER = "tuckaway_sign_up";
/** The app-metadata key of the terms version agreed to. Only the service key can write app metadata. */
export const TERMS_RECORD = "tuckaway_terms";

/**
 * Makes and confirms the account for `email` (already checked with
 * `emailSchema`), recording the terms version agreed to. Never throws.
 */
export async function makeSignUpAccount(email: string, termsVersion: string, client?: SupabaseClient): Promise<SignUpOutcome> {
  try {
    const admin = client ?? createServiceClient();

    // Asked first, because an invitation for an address whose account was
    // invited and never confirmed rewrites that account's invitation. No
    // invitation goes out for an address that has any account.
    const taken = await admin.rpc("sign_up_address_taken", { p_email: email });
    if (taken.error || typeof taken.data !== "boolean") return "failed";
    if (taken.data) return "existing";

    const marker = randomUUID();
    const invited = await admin.auth.admin.generateLink({ type: "invite", email, options: { data: { [SIGN_UP_MARKER]: marker } } });
    if (invited.error) return invited.error.code === "email_exists" ? "existing" : "failed";
    const user = invited.data.user;
    // Only an account carrying this request's marker is this call's. Another
    // one, made at the same moment by someone else, is left as it is.
    if (!user || user.user_metadata?.[SIGN_UP_MARKER] !== marker) return "existing";

    const confirmed = await admin.auth.admin.updateUserById(user.id, { email_confirm: true, app_metadata: { [TERMS_RECORD]: termsVersion } });
    return confirmed.error ? "failed" : "created";
  } catch {
    return "failed";
  }
}
