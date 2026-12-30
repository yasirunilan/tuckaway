"use server";

import "server-only";

import { z } from "zod";

import { checkCaller, type CallerRefusal } from "@/lib/auth/caller";
import { SESSION_BUSY } from "@/lib/auth/session-busy";
import { failedOrSignedOut } from "@/lib/auth/session-live";
import { isWritePaceRefusal } from "@/lib/limits/write-pace";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

import { generateToken, hashToken } from "./format";
import { isPlainLabel } from "./label";
import { logTokenFailure, readTokens } from "./list";
import type { TokenSummary } from "./types";

// The owner's capture tokens: create, list, revoke. These are the server
// functions of the settings page. Each one is reachable by a direct request,
// so each checks its caller itself (`checkCaller`: no capture token, the
// app's own origin, a session, and the account the page was drawn for) and
// treats its arguments as untrusted.
//
// Listing and revoking use the owner's own session client, so the database
// rules decide what they reach. Creating cannot: signed-in users have no
// right to insert a token. It is one of the two places outside the worker
// that use the service key (CLAUDE.md, rule 2), for a single call that is
// given the session's user id and nothing from the request but the label.

export type { TokenSummary } from "./types";

export type CreateTokenResult =
  /** `token` is in this reply and nowhere else. It cannot be shown again. */
  | { ok: true; id: string; token: string }
  /** `review_account`: the database refuses the shared review account any token (USE-110). Only that account's own session gets it. */
  /** `session_busy`: the owner's large writes are over their pace (USE-398). Nothing was made, and the page says to wait a minute. */
  | { ok: false; error: CallerRefusal | "invalid_label" | "too_many_tokens" | "review_account" | typeof SESSION_BUSY | "failed" };

export type ListTokensResult = { ok: true; tokens: TokenSummary[] } | { ok: false; error: CallerRefusal | "failed" };

export type RevokeTokenResult = { ok: true } | { ok: false; error: CallerRefusal | "invalid_id" | "not_found" | typeof SESSION_BUSY | "failed" };

// Blanks at the ends are dropped; what is left must pass the same rule the
// database applies (`capture_tokens_label_is_plain`).
const labelSchema = z.string().trim().refine(isPlainLabel);
/** The database's code for a token of the review account (review_account_no_token, USE-110). */
const REVIEW_ACCOUNT_REFUSED = "TA002";
/**
 * The database's code for a token of a stopped account (USE-265). The caller
 * check refuses such a session first; this is its backstop, and it is signed
 * out, as everything else a stopped account asks for is.
 */
const STOPPED_ACCOUNT_REFUSED = "TA003";
const idSchema = z.uuid().transform((value) => value.toLowerCase());

/**
 * Make a token for the signed-in owner. The plain token is returned once, in
 * this reply. Only its hash is stored, so nothing can bring it back later.
 * `owner` is the account the calling page was drawn for.
 */
export async function createToken(owner: unknown, label: unknown): Promise<CreateTokenResult> {
  const caller = await checkCaller(owner);
  if ("refused" in caller) return { ok: false, error: caller.refused };
  const parsed = labelSchema.safeParse(label);
  if (!parsed.success) return { ok: false, error: "invalid_label" };
  // The service key below does not ask whether the session still exists, so
  // only a clean yes from the database lets the call past this point: an
  // ended session must not make a token that outlives "Sign out everywhere"
  // (threat 123).
  if (caller.live !== true) return { ok: false, error: "failed" };

  const token = generateToken();
  try {
    // The owner is the session's user. Nothing in the request can name another.
    const { data, error } = await createServiceClient().rpc("create_capture_token", {
      p_user_id: caller.user.id,
      p_token_hash: hashToken(token),
      p_label: parsed.data,
    });
    if (error) {
      logTokenFailure("Capture token create", error);
      if (error.code === STOPPED_ACCOUNT_REFUSED) return { ok: false, error: "signed_out" };
      if (isWritePaceRefusal(error)) return { ok: false, error: SESSION_BUSY };
      return { ok: false, error: error.code === REVIEW_ACCOUNT_REFUSED ? "review_account" : "failed" };
    }
    // Null: the owner already has as many live tokens as are allowed.
    if (typeof data !== "string") return { ok: false, error: "too_many_tokens" };
    return { ok: true, id: data, token };
  } catch (error) {
    logTokenFailure("Capture token create", error);
    return { ok: false, error: "failed" };
  }
}

/** The owner's tokens, newest first. Never the token and never its hash: the database does not hand the hash out. */
export async function listTokens(owner: unknown): Promise<ListTokensResult> {
  const caller = await checkCaller(owner);
  if ("refused" in caller) return { ok: false, error: caller.refused };
  try {
    const tokens = await readTokens(await createClient(), caller.user.id);
    return tokens ? { ok: true, tokens } : { ok: false, error: await failedOrSignedOut() };
  } catch (error) {
    logTokenFailure("Capture token list", error);
    return { ok: false, error: await failedOrSignedOut() };
  }
}

/**
 * Revoke one of the owner's tokens. It takes effect at once: the next request
 * with the token is refused. Revoking a token that is already revoked succeeds
 * and changes nothing; the database keeps the first time and never clears it.
 * The database keeps room for this one change when an account's large writes
 * are over their pace (USE-398), so the busy answer is only for an account
 * that has used that up too.
 */
export async function revokeToken(owner: unknown, id: unknown): Promise<RevokeTokenResult> {
  const caller = await checkCaller(owner);
  if ("refused" in caller) return { ok: false, error: caller.refused };
  const parsed = idSchema.safeParse(id);
  if (!parsed.success) return { ok: false, error: "invalid_id" };

  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("capture_tokens")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", parsed.data)
      .eq("user_id", caller.user.id)
      .select("id");
    if (error) {
      logTokenFailure("Capture token revoke", error);
      const why = await failedOrSignedOut();
      return { ok: false, error: why === "failed" && isWritePaceRefusal(error) ? SESSION_BUSY : why };
    }
    // No row: no such token, or it is someone else's. The two look the same.
    return data.length === 1 ? { ok: true } : { ok: false, error: "not_found" };
  } catch (error) {
    logTokenFailure("Capture token revoke", error);
    return { ok: false, error: await failedOrSignedOut() };
  }
}
