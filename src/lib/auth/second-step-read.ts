import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { isSessionGone, type SecondStepStatus } from "./second-step-state";

// The account's authenticator, as the sign-in service holds it, read with the
// owner's own session: `listFactors` asks the service, never the cookie. Not
// a server function: the settings page and the server functions in
// second-step.ts call it.

/** One of the account's factors, as much of it as this app reads. Never its key. */
export type OwnFactor = { id: string; type: string; verified: boolean; createdAt: string };

const factorSchema = z.object({
  id: z.uuid(),
  factor_type: z.string(),
  status: z.string(),
  created_at: z.string(),
});

/** A verified authenticator app: what "on" means. */
export function isAuthenticatorApp(factor: OwnFactor): boolean {
  return factor.verified && factor.type === "totp";
}

/** What is used of the service's reply to a checked code: the session it now holds. */
const checkedSessionSchema = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1) });

export type CheckedSession = z.infer<typeof checkedSessionSchema>;

/** The session in the service's reply to a checked code, or null if the reply has none. */
export function checkedSession(reply: unknown): CheckedSession | null {
  const checked = checkedSessionSchema.safeParse(reply);
  return checked.success ? checked.data : null;
}

/**
 * Renew the session once, straight after a successful code check, with the
 * refresh token the check returned, never one read back from the cookies
 * (threat 150). The service's check issues its token as the successor of the
 * session's first refresh token, not its current one (`FindTokenBySessionID`,
 * oldest first, in `updateMFASessionAndClaims`; v2.188.1), and a used token
 * gets its successor back from the service. Without this, a copy of the
 * session's first token, such as one taken while the sign-in was half
 * finished, would return the session after the code until its next refresh.
 * After it, such a copy is refused once the service's 10 seconds for reuse
 * are over.
 *
 * A failure is logged as `rotate_failed` and changes nothing else: the
 * client drops its session when a refresh is refused, so the checked one is
 * put back.
 */
export async function renewAfterCodeCheck(supabase: SupabaseClient, checked: CheckedSession | null, what: string): Promise<void> {
  if (!checked) {
    logRotateFailed(what, null);
    return;
  }
  try {
    const { error } = await supabase.auth.refreshSession({ refresh_token: checked.refresh_token });
    if (!error) return;
    logRotateFailed(what, error);
  } catch (error) {
    logRotateFailed(what, error);
  }
  try {
    const { error } = await supabase.auth.setSession(checked);
    if (error) logSecondStepFailure(`${what}, keeping the session`, error);
  } catch (error) {
    logSecondStepFailure(`${what}, keeping the session`, error);
  }
}

function logRotateFailed(what: string, error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(`${what}: rotate_failed (${typeof code === "string" ? code : "unknown"})`);
}

/** Only an error code is logged: never a code, a key, a factor id or an address. */
export function logSecondStepFailure(what: string, error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(`${what} failed: ${typeof code === "string" ? code : "unknown"}`);
}

/** Every factor of the session's account, verified or not, or why it could not be read. */
export async function listOwnFactors(supabase: SupabaseClient): Promise<{ ok: true; factors: OwnFactor[] } | { ok: false; error: "signed_out" | "failed" }> {
  try {
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error || !data) {
      logSecondStepFailure("Authenticator list", error);
      return { ok: false, error: isSessionGone(error) ? "signed_out" : "failed" };
    }
    const factors: OwnFactor[] = [];
    for (const entry of data.all) {
      const parsed = factorSchema.safeParse(entry);
      // An entry this app cannot read is not drawn as "off": the read fails.
      if (!parsed.success) return { ok: false, error: "failed" };
      factors.push({ id: parsed.data.id, type: parsed.data.factor_type, verified: parsed.data.status === "verified", createdAt: parsed.data.created_at });
    }
    return { ok: true, factors };
  } catch (error) {
    logSecondStepFailure("Authenticator list", error);
    return { ok: false, error: "failed" };
  }
}

/** On or off, and since when, from the account's factors. */
export function statusOf(factors: readonly OwnFactor[]): SecondStepStatus {
  const app = factors.filter(isAuthenticatorApp).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  return app ? { on: true, since: app.createdAt } : { on: false, since: null };
}

/** For the settings page: on or off, or null when it could not be read. Never drawn as off when unknown. */
export async function readSecondStepStatus(supabase: SupabaseClient): Promise<SecondStepStatus | null> {
  const listed = await listOwnFactors(supabase);
  return listed.ok ? statusOf(listed.factors) : null;
}
