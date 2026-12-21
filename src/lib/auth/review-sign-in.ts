import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { createServiceClient } from "@/lib/supabase/service";

// The review sign-in module (USE-110, CLAUDE.md rule 2, threats 260 and 261).
// It holds the service key, and with it only asks the sign-in service for a
// one-time sign-in to the review account. The sign-in server function calls
// it only after the typed address and the review code both match the
// deployment's settings (./review-code.ts), and always with the settings'
// address. It makes two calls with the key, both for that one account:
//
//   1. review_sign_in, which answers whether the address is the account the
//      database marks as the review account, refuses one the owner stopped,
//      and counts the sign-in, 2 a minute from a store of 30 that refills by
//      one every 2 hours 24 minutes (decision 176), before anything is made;
//   2. only when that answers ok, the sign-in service's own link of type
//      recovery for that address. A recovery link never creates an account
//      (a missing address answers 404), and making one sends no email.
//
// The link must be for the account the database named, or nothing is handed
// back. What is handed back is the link's hashed token only, which the sign-in
// server function exchanges for a session on the request's own cookie
// client. This module never creates, changes, lists or deletes an account,
// and logs nothing: the server function writes one line with the outcome.

/** Why there is no one-time sign-in. `failed` is anything that went wrong; `code` is a database or sign-in service error code, never a message. */
export type ReviewRefusal = { ok: false; outcome: "not_review" | "stopped" | "over_limit" | "failed"; code?: string };
export type ReviewSignIn = { ok: true; tokenHash: string } | ReviewRefusal;

const answerSchema = z.object({ outcome: z.enum(["not_review", "stopped", "over_limit", "ok"]), user_id: z.uuid().nullable() });

/** An error's code when it has a plain one, or nothing: a message can quote a value. */
function codeOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,64}$/.test(code) ? code : undefined;
}

function failed(error?: unknown): ReviewRefusal {
  const code = codeOf(error);
  return code ? { ok: false, outcome: "failed", code } : { ok: false, outcome: "failed" };
}

/**
 * A one-time sign-in to the review account at `email`, the review settings'
 * address, or why there is none. Never throws.
 */
export async function reviewSignIn(email: string, client?: SupabaseClient): Promise<ReviewSignIn> {
  try {
    const admin = client ?? createServiceClient();

    const asked = await admin.rpc("review_sign_in", { p_email: email });
    if (asked.error) return failed(asked.error);
    const answer = answerSchema.safeParse(Array.isArray(asked.data) ? asked.data[0] : asked.data);
    if (!answer.success) return failed();
    const { outcome, user_id: account } = answer.data;
    if (outcome !== "ok") return { ok: false, outcome };
    if (account === null) return failed();

    const link = await admin.auth.admin.generateLink({ type: "recovery", email });
    if (link.error) return failed(link.error);
    // Only a link for the account the database named: a setting and a mark
    // that agree on an address, and a service that answers for another
    // account, open nothing.
    const tokenHash = link.data.properties?.hashed_token;
    if (link.data.user?.id !== account || typeof tokenHash !== "string" || tokenHash.length === 0) return failed();
    return { ok: true, tokenHash };
  } catch (error) {
    return failed(error);
  }
}
