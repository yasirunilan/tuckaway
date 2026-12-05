"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { createClient, createSignedOutClient } from "@/lib/supabase/server";

import { safeNextPath, SIGN_IN_PATH } from "./routes";
import { requireUser } from "./session";
import {
  CODE_FORMAT_MESSAGE,
  CODE_SENT_MESSAGE,
  INVALID_EMAIL_MESSAGE,
  WRONG_CODE_MESSAGE,
  type RequestCodeState,
  type VerifyCodeState,
} from "./sign-in-state";

const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());
// Spaces are dropped first: mail apps and people group the digits.
const codeSchema = z
  .string()
  .transform((value) => value.replace(/\s/g, ""))
  .pipe(z.string().regex(/^\d{8}$/));

function field(formData: FormData, name: string): unknown {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
}

// Only an error code is logged. The address and the code never are.
function logFailure(what: string, error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(`${what} failed: ${typeof code === "string" ? code : "unknown"}`);
}

export async function requestCode(_previous: RequestCodeState, formData: FormData): Promise<RequestCodeState> {
  const email = emailSchema.safeParse(field(formData, "email"));
  if (!email.success) return { step: "email", error: INVALID_EMAIL_MESSAGE };

  try {
    const supabase = createSignedOutClient();
    const { error } = await supabase.auth.signInWithOtp({
      email: email.data,
      // Sign-ups are also off in the sign-in service, so this is the second lock, not the only one.
      options: { shouldCreateUser: false },
    });
    if (error) logFailure("Sign-in code request", error);
  } catch (error) {
    logFailure("Sign-in code request", error);
  }

  // One reply for every outcome: sent, no such account, too many requests, service down.
  return { step: "code", email: email.data, message: CODE_SENT_MESSAGE };
}

export async function verifyCode(_previous: VerifyCodeState, formData: FormData): Promise<VerifyCodeState> {
  const email = emailSchema.safeParse(field(formData, "email"));
  const code = codeSchema.safeParse(field(formData, "code"));
  if (!email.success) return { error: WRONG_CODE_MESSAGE };
  // Says nothing about the account: the code was never sent anywhere to be checked.
  if (!code.success) return { error: CODE_FORMAT_MESSAGE };

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.verifyOtp({ email: email.data, token: code.data, type: "email" });
    if (error || !data.session) {
      if (error) logFailure("Sign-in code check", error);
      return { error: WRONG_CODE_MESSAGE };
    }
  } catch (error) {
    logFailure("Sign-in code check", error);
    return { error: WRONG_CODE_MESSAGE };
  }

  // Checked here, at the moment of redirecting, not only where the link was built.
  redirect(safeNextPath(field(formData, "next")));
}

export async function signOut(): Promise<void> {
  await requireUser();
  const supabase = await createClient();
  // "local" ends this browser's session only. Signing out everywhere is a later feature.
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) logFailure("Sign-out", error);
  redirect(SIGN_IN_PATH);
}
