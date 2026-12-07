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
