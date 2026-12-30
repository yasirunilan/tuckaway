"use server";

import "server-only";

import { z } from "zod";

import { checkCaller, type CallerRefusal } from "@/lib/auth/caller";
import { SESSION_BUSY } from "@/lib/auth/session-busy";
import { failedOrSignedOut } from "@/lib/auth/session-live";
import { isWritePaceRefusal } from "@/lib/limits/write-pace";
import { createClient } from "@/lib/supabase/server";

import { logSettingFailure, readSkipAiByDefault, toSkipAiValue } from "./read";

// The owner's settings: the server functions of the settings page. Each one is
// reachable by a direct request, so each checks its caller itself
// (`checkCaller`: no capture token, the app's own origin, a session, and the
// account the page was drawn for) and treats its arguments as untrusted.
//
// Both use the owner's own session client, so row-level security and the
// column grants decide what they reach. No service key is involved.

/** `updatedAt` orders this value against others the page was told (see version.ts). */
export type SkipAiResult = { ok: true; value: boolean; updatedAt: string | null } | { ok: false; error: CallerRefusal | "invalid_value" | typeof SESSION_BUSY | "failed" };

const valueSchema = z.boolean();

/** The "Don't analyze new items" setting as the database holds it now. */
export async function getSkipAiByDefault(owner: unknown): Promise<SkipAiResult> {
  const caller = await checkCaller(owner);
  if ("refused" in caller) return { ok: false, error: caller.refused };
  const read = await readSkipAiByDefault(await createClient(), caller.user.id);
  // A read that failed because the session ended is answered as signed out.
  return read === null ? { ok: false, error: await failedOrSignedOut() } : { ok: true, value: read.skipAiByDefault, updatedAt: read.updatedAt };
}

/**
 * Turn "Don't analyze new items" on or off. Turning it on also stops the
 * owner's items still waiting to be read, and the rest of their imports in
 * progress: a trigger on user_settings does that in the same transaction as
 * the change (USE-54), whatever writes the row. Turning it off changes
 * nothing already saved. The reply is the value the database now holds, so
 * the page never shows one it does not. An account whose large writes are over
 * their pace (USE-398) gets the busy answer, and nothing has changed.
 */
export async function setSkipAiByDefault(owner: unknown, value: unknown): Promise<SkipAiResult> {
  const caller = await checkCaller(owner);
  if ("refused" in caller) return { ok: false, error: caller.refused };
  const parsed = valueSchema.safeParse(value);
  if (!parsed.success) return { ok: false, error: "invalid_value" };

  try {
    const supabase = await createClient();
    // The row's owner is the session's user: user_id is filled by the
    // database from auth.uid() and cannot be named.
    const { data, error } = await supabase
      .from("user_settings")
      .upsert({ skip_ai_by_default: parsed.data }, { onConflict: "user_id" })
      .select("user_id, skip_ai_by_default, updated_at")
      .single();
    if (error) {
      logSettingFailure("Setting change", error);
      const why = await failedOrSignedOut();
      return { ok: false, error: why === "failed" && isWritePaceRefusal(error) ? SESSION_BUSY : why };
    }
    const stored = toSkipAiValue(data);
    if (data.user_id !== caller.user.id || stored === null) return { ok: false, error: "failed" };
    return { ok: true, value: stored.skipAiByDefault, updatedAt: stored.updatedAt };
  } catch (error) {
    logSettingFailure("Setting change", error);
    return { ok: false, error: await failedOrSignedOut() };
  }
}
