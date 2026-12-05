"use server";

import "server-only";

import { z } from "zod";

import { requireUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

import { generateToken, hashToken } from "./format";

// The owner's capture tokens: create, list, revoke. These are server
// functions for the settings screen. Each one is reachable by a direct
// request once a page uses it, so each checks the session itself and treats
// its arguments as untrusted.
//
// Listing and revoking use the owner's own session client, so the database
// rules decide what they reach. Creating cannot: signed-in users have no
// right to insert a token. It is one of the two places outside the worker
// that use the service key (CLAUDE.md, rule 2), for a single call that is
// given the session's user id and nothing from the request but the label.

export type TokenSummary = {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

export type CreateTokenResult =
  /** `token` is in this reply and nowhere else. It cannot be shown again. */
  | { ok: true; id: string; token: string }
  | { ok: false; error: "invalid_label" | "too_many_tokens" | "failed" };

export type ListTokensResult = { ok: true; tokens: TokenSummary[] } | { ok: false; error: "failed" };

export type RevokeTokenResult = { ok: true } | { ok: false; error: "invalid_id" | "not_found" | "failed" };

// The database's limit, counted its way: by code point.
const labelSchema = z
  .string()
  .trim()
  .refine((value) => {
    const length = Array.from(value).length;
    return length >= 1 && length <= 100 && !value.includes("\u0000") && value.isWellFormed();
  });
const idSchema = z.uuid().transform((value) => value.toLowerCase());

// Only a database error code is logged. The token, its hash and the label never are.
function logFailure(what: string, error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(`${what} failed: ${typeof code === "string" && /^[A-Za-z0-9_]{1,20}$/.test(code) ? code : "unknown"}`);
}

/**
 * Make a token for the signed-in owner. The plain token is returned once, in
 * this reply. Only its hash is stored, so nothing can bring it back later.
 */
export async function createToken(label: unknown): Promise<CreateTokenResult> {
  const user = await requireUser();
  const parsed = labelSchema.safeParse(label);
  if (!parsed.success) return { ok: false, error: "invalid_label" };

  const token = generateToken();
  try {
    // The owner is the session's user. Nothing in the request can name another.
    const { data, error } = await createServiceClient().rpc("create_capture_token", {
      p_user_id: user.id,
      p_token_hash: hashToken(token),
      p_label: parsed.data,
    });
    if (error) {
      logFailure("Capture token create", error);
      return { ok: false, error: "failed" };
    }
    // Null: the owner already has as many live tokens as are allowed.
    if (typeof data !== "string") return { ok: false, error: "too_many_tokens" };
    return { ok: true, id: data, token };
  } catch (error) {
    logFailure("Capture token create", error);
    return { ok: false, error: "failed" };
  }
}

/** The owner's tokens, newest first. Never the token and never its hash: the database does not hand the hash out. */
export async function listTokens(): Promise<ListTokensResult> {
  const user = await requireUser();
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("capture_tokens")
      .select("id, label, created_at, last_used_at, revoked_at")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .order("id");
    if (error) {
      logFailure("Capture token list", error);
      return { ok: false, error: "failed" };
    }
    return {
      ok: true,
      tokens: data.map((row) => ({
        id: row.id,
        label: row.label,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at,
      })),
    };
  } catch (error) {
    logFailure("Capture token list", error);
    return { ok: false, error: "failed" };
  }
}

/**
 * Revoke one of the owner's tokens. It takes effect at once: the next request
 * with the token is refused. Revoking a token that is already revoked succeeds
 * and changes nothing; the database keeps the first time and never clears it.
 */
export async function revokeToken(id: unknown): Promise<RevokeTokenResult> {
  const user = await requireUser();
  const parsed = idSchema.safeParse(id);
  if (!parsed.success) return { ok: false, error: "invalid_id" };

  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("capture_tokens")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", parsed.data)
      .eq("user_id", user.id)
      .select("id");
    if (error) {
      logFailure("Capture token revoke", error);
      return { ok: false, error: "failed" };
    }
    // No row: no such token, or it is someone else's. The two look the same.
    return data.length === 1 ? { ok: true } : { ok: false, error: "not_found" };
  } catch (error) {
    logFailure("Capture token revoke", error);
    return { ok: false, error: "failed" };
  }
}
