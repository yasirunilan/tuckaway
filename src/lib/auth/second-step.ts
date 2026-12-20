"use server";

import "server-only";

import { isAuthRetryableFetchError, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { createClient } from "@/lib/supabase/server";

import { checkCaller, type CallerRefusal } from "./caller";
import { readReviewAccount } from "./review-account";
import { checkedSession, isAuthenticatorApp, listOwnFactors, logSecondStepFailure, renewAfterCodeCheck, statusOf, type CheckedSession } from "./second-step-read";
import {
  APP_CODE_WINDOW_MS,
  appCodeSchema,
  isSessionGone,
  NEAR_LIMIT_MS,
  phoneLink,
  readCheckError,
  RETRY_ONCE,
  signedInAt,
  tooOldForSetup,
  type CheckAnswer,
  type SecondStepStatus,
} from "./second-step-state";

// Turning the authenticator app on and off from Settings (USE-49). These are
// the settings page's server functions; each is reachable by a direct
// request, so each checks its caller itself (`checkCaller`: no capture token,
// the app's own origin, a session, the account the page was drawn for, and a
// clean `live` from the database) and treats its arguments as untrusted.
//
// Every call is the owner's own session's: the sign-in service enrols,
// checks and removes the session's own account's authenticator and no one
// else's. None uses the service key. A code, the setup key, the QR code and a
// factor id are never logged; only the service's error codes are.

const FRIENDLY_NAME = "Authenticator app";
const ISSUER = "Tuckaway";
/** The service's QR code arrives as this data address; the browser gets the picture alone, and shows it from a `blob:` address. */
const QR_PREFIX = "data:image/svg+xml;utf-8,";

/** A refusal the screens show as such. `forbidden` is a request that did not come from the app's pages: no screen of ours sends one. */
type Refusal = Exclude<CallerRefusal, "forbidden">;

function refusal(refused: CallerRefusal): Refusal | "failed" {
  return refused === "forbidden" ? "failed" : refused;
}

const idSchema = z.uuid().transform((value) => value.toLowerCase());

/** The parts of the enrol reply the page uses, checked: the service's reply crosses a boundary too. */
const enrolledSchema = z.object({
  id: z.uuid(),
  totp: z.object({
    qr_code: z.string().startsWith(QR_PREFIX).max(1_000_000),
    // Base32, as authenticator apps take it. The service makes 32 characters.
    secret: z.string().regex(/^[A-Z2-7]{16,128}$/),
    uri: z.string().max(2048),
  }),
});

/** The session's own token claims, for when this sign-in happened. */
async function sessionClaims(supabase: SupabaseClient): Promise<Record<string, unknown> | null> {
  try {
    const { data } = await supabase.auth.getClaims();
    return data?.claims ?? null;
  } catch {
    return null;
  }
}

/**
 * Ask the service for a challenge and check `code` against it, in one server
 * call, so both leave from the same address (the service requires it). A
 * mismatched address or an expired challenge is tried once more. On success
 * the session is renewed at once (`renewAfterCodeCheck`, threat 150), and the
 * session the check returned is given back, if the reply had one.
 */
async function checkCode(supabase: SupabaseClient, factorId: string, code: string, what: string): Promise<{ answer: "ok"; session: CheckedSession | null } | { answer: CheckAnswer }> {
  for (let attempt = 0; ; attempt += 1) {
    const { data, error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
    if (!error) {
      const session = checkedSession(data);
      await renewAfterCodeCheck(supabase, session, what);
      return { answer: "ok", session };
    }
    if (attempt === 0 && typeof error.code === "string" && RETRY_ONCE.has(error.code)) continue;
    logSecondStepFailure("Authenticator code check", error);
    return { answer: readCheckError(error) };
  }
}

/**
 * The account's other sessions end, with this session's own token: the
 * service ends the sessions of whoever the token belongs to, and no one
 * else's. Its answer is read as "Sign out everywhere" reads its own, and
 * "lost" when it never came, so they may have ended.
 */
async function signOutOtherSessions(supabase: SupabaseClient, accessToken: string | null): Promise<"ok" | "signed_out" | "failed" | "lost"> {
  if (!accessToken) return "failed";
  const { error } = await supabase.auth.admin.signOut(accessToken, "others");
  if (!error) return "ok";
  logSecondStepFailure("Authenticator removal, other sessions", error);
  if (isAuthRetryableFetchError(error)) return "lost";
  return error.status === 401 || error.status === 403 || error.status === 404 ? "signed_out" : "failed";
}

export type ReadSecondStepResult = { ok: true; status: SecondStepStatus } | { ok: false; error: Refusal | "failed" };

/** Whether the authenticator app is on: for "Try again" in Settings, and after a call with no usable answer. */
export async function readSecondStep(owner: unknown): Promise<ReadSecondStepResult> {
  const caller = await checkCaller(owner);
  if ("refused" in caller) return { ok: false, error: refusal(caller.refused) };
  const listed = await listOwnFactors(await createClient());
  return listed.ok ? { ok: true, status: statusOf(listed.factors) } : { ok: false, error: listed.error };
}

export type StartSecondStepResult =
  /**
   * `key` and `qrSvg` are in this reply and nowhere else, and `link` (the
   * service's `otpauth://` address) holds the same key. `replacedUnfinished`:
   * an earlier setup that was never finished was removed to make this one.
   */
  | { ok: true; factorId: string; key: string; qrSvg: string; link: string | null; replacedUnfinished: boolean }
  /** `review_account`: the shared review account can't have one (USE-110). Only that account's own session gets it. */
  | { ok: false; error: Refusal | "too_old" | "already_on" | "review_account" | "failed" };

/**
 * Start turning the authenticator app on: a new setup key for this account.
 * Needs an email sign-in in the last 10 minutes, so the setup rarely meets
 * the database's 15 at its last step. Every unfinished setup is removed first,
 * so none is ever removed unseen by the service's own clean-up.
 */
export async function startSecondStep(owner: unknown): Promise<StartSecondStepResult> {
  const caller = await checkCaller(owner);
  if ("refused" in caller) return { ok: false, error: refusal(caller.refused) };
  if (caller.live !== true) return { ok: false, error: "failed" };
  try {
    const supabase = await createClient();
    const claims = await sessionClaims(supabase);
    if (!claims) return { ok: false, error: "signed_out" };
    // The database refuses the review account an authenticator (USE-110), and
    // the sign-in service passes that on only as a server error, so the flag
    // is asked first, while the review sign-in is on. A read that fails is
    // logged, and the setup goes on as for any account.
    const review = await readReviewAccount(supabase, undefined, (error) => logSecondStepFailure("Authenticator setup, review account", error));
    if (review === true) return { ok: false, error: "review_account" };
    if (tooOldForSetup(signedInAt(claims.amr), Date.now())) return { ok: false, error: "too_old" };

    const listed = await listOwnFactors(supabase);
    if (!listed.ok) return { ok: false, error: listed.error };
    if (listed.factors.some(isAuthenticatorApp)) return { ok: false, error: "already_on" };
    const unfinished = listed.factors.filter((factor) => !factor.verified);
    for (const factor of unfinished) {
      const { error } = await supabase.auth.mfa.unenroll({ factorId: factor.id });
      if (error) {
        logSecondStepFailure("Authenticator setup, removing an unfinished one", error);
        return { ok: false, error: isSessionGone(error) ? "signed_out" : "failed" };
      }
    }

    const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: FRIENDLY_NAME, issuer: ISSUER });
    if (error) {
      logSecondStepFailure("Authenticator setup", error);
      // A verified authenticator appeared meanwhile: enrolling another needs both codes.
      if (error.code === "insufficient_aal") return { ok: false, error: "already_on" };
      return { ok: false, error: isSessionGone(error) ? "signed_out" : "failed" };
    }
    const enrolled = enrolledSchema.safeParse(data);
    if (!enrolled.success) {
      // Never left behind unseen: a setup the page cannot show is removed.
      const id = idSchema.safeParse((data as { id?: unknown } | null)?.id);
      if (id.success) await supabase.auth.mfa.unenroll({ factorId: id.data });
      logSecondStepFailure("Authenticator setup", { code: "unreadable_reply" });
      return { ok: false, error: "failed" };
    }
    const { id, totp } = enrolled.data;
    return {
      ok: true,
      factorId: id,
      key: totp.secret,
      qrSvg: totp.qr_code.slice(QR_PREFIX.length),
      link: phoneLink(totp.uri, totp.secret),
      replacedUnfinished: unfinished.length > 0,
    };
  } catch (error) {
    logSecondStepFailure("Authenticator setup", error);
    return { ok: false, error: "failed" };
  }
}

export type ConfirmSecondStepResult = { ok: true } | { ok: false; error: Refusal | "wrong" | "busy" | "too_late" | "setup_gone" | "already_on" | "failed" };

/**
 * Finish turning the authenticator app on with the first code from it. On
 * success this session has given both codes, and the sign-in service has
 * signed out every other session of the account that had not.
 */
export async function confirmSecondStep(owner: unknown, factorId: unknown, code: unknown): Promise<ConfirmSecondStepResult> {
  const caller = await checkCaller(owner);
  if ("refused" in caller) return { ok: false, error: refusal(caller.refused) };
  if (caller.live !== true) return { ok: false, error: "failed" };
  const id = idSchema.safeParse(factorId);
  if (!id.success) return { ok: false, error: "failed" };
  // The page checks the format before sending; a direct request may not have.
  const typed = appCodeSchema.safeParse(code);
  if (!typed.success) return { ok: false, error: "wrong" };
  try {
    const supabase = await createClient();
    const claims = await sessionClaims(supabase);
    if (!claims) return { ok: false, error: "signed_out" };
    // Checked here first: the database's refusal would come back as a server error.
    const at = signedInAt(claims.amr);
    if (at === null || Date.now() - at > APP_CODE_WINDOW_MS) return { ok: false, error: "too_late" };

    const listed = await listOwnFactors(supabase);
    if (!listed.ok) return { ok: false, error: listed.error };
    if (listed.factors.some(isAuthenticatorApp)) return { ok: false, error: "already_on" };
    if (!listed.factors.some((factor) => factor.id === id.data)) return { ok: false, error: "setup_gone" };

    const { answer: checked } = await checkCode(supabase, id.data, typed.data, "Authenticator setup");
    if (checked === "ok") return { ok: true };
    if (checked === "wrong" || checked === "busy") return { ok: false, error: checked };
    if (checked === "factor_gone") return { ok: false, error: "setup_gone" };
    if (checked === "gone") return { ok: false, error: "signed_out" };
    if (checked === "server_error") {
      // A refusal from the database: another authenticator, or the time limit.
      const again = await listOwnFactors(supabase);
      if (again.ok && again.factors.some(isAuthenticatorApp)) return { ok: false, error: "already_on" };
      if (Date.now() - at >= NEAR_LIMIT_MS) return { ok: false, error: "too_late" };
    }
    return { ok: false, error: "failed" };
  } catch (error) {
    logSecondStepFailure("Authenticator setup, first code", error);
    return { ok: false, error: "failed" };
  }
}

export type CancelSecondStepResult = { ok: true } | { ok: false; error: Refusal | "already_on" | "failed" };

/** Give a setup up: its unverified authenticator is removed. One that was verified meanwhile is left on. */
export async function cancelSecondStepSetup(owner: unknown, factorId: unknown): Promise<CancelSecondStepResult> {
  const caller = await checkCaller(owner);
  if ("refused" in caller) return { ok: false, error: refusal(caller.refused) };
  if (caller.live !== true) return { ok: false, error: "failed" };
  const id = idSchema.safeParse(factorId);
  if (!id.success) return { ok: false, error: "failed" };
  try {
    const supabase = await createClient();
    const listed = await listOwnFactors(supabase);
    if (!listed.ok) return { ok: false, error: listed.error };
    const factor = listed.factors.find((each) => each.id === id.data);
    // Already gone: replaced, or removed by the service.
    if (!factor) return { ok: true };
    if (factor.verified) return { ok: false, error: "already_on" };
    const { error } = await supabase.auth.mfa.unenroll({ factorId: factor.id });
    if (error) {
      logSecondStepFailure("Authenticator setup, cancel", error);
      return { ok: false, error: isSessionGone(error) ? "signed_out" : "failed" };
    }
    return { ok: true };
  } catch (error) {
    logSecondStepFailure("Authenticator setup, cancel", error);
    return { ok: false, error: "failed" };
  }
}

export type TurnOffSecondStepResult =
  | { ok: true }
  /**
   * `failed`: nothing changed. `failed_after_signout`: the authenticator app
   * is still on, and the account's other sessions were signed out, or may
   * have been (the service's answer to that step never came).
   */
  | { ok: false; error: Refusal | "wrong" | "busy" | "already_off" | "failed" | "failed_after_signout" };

/**
 * Turn the authenticator app off with a current code from it, in three steps
 * in this one call: the code is checked, the account's other sessions are
 * signed out, and the authenticator is removed (decision 96). The database
 * lets the service remove it only for the account's one live session, and
 * only within 5 minutes of a code that session gave itself (threat 154). If
 * another device signs in between the steps, the removal is refused after
 * the other sessions were signed out, so this answers "failed_after_signout",
 * and it can be tried again.
 */
export async function turnOffSecondStep(owner: unknown, code: unknown): Promise<TurnOffSecondStepResult> {
  const caller = await checkCaller(owner);
  if ("refused" in caller) return { ok: false, error: refusal(caller.refused) };
  if (caller.live !== true) return { ok: false, error: "failed" };
  const typed = appCodeSchema.safeParse(code);
  if (!typed.success) return { ok: false, error: "wrong" };
  // From the moment the other sessions are asked to end, a failure can no
  // longer say that nothing changed.
  let othersAsked = false;
  try {
    const supabase = await createClient();
    const listed = await listOwnFactors(supabase);
    if (!listed.ok) return { ok: false, error: listed.error };
    const factor = listed.factors.find(isAuthenticatorApp);
    if (!factor) return { ok: false, error: "already_off" };

    const checked = await checkCode(supabase, factor.id, typed.data, "Authenticator removal");
    if (checked.answer === "wrong" || checked.answer === "busy") return { ok: false, error: checked.answer };
    if (checked.answer === "factor_gone") return { ok: false, error: "already_off" };
    if (checked.answer === "gone") return { ok: false, error: "signed_out" };
    if (checked.answer !== "ok") return { ok: false, error: "failed" };

    othersAsked = true;
    // The checked access token: its session is this one, renewed or not.
    const others = await signOutOtherSessions(supabase, checked.session?.access_token ?? null);
    if (others === "lost") return { ok: false, error: "failed_after_signout" };
    if (others !== "ok") return { ok: false, error: others };

    const { error } = await supabase.auth.mfa.unenroll({ factorId: factor.id });
    if (error) {
      logSecondStepFailure("Authenticator removal", error);
      return { ok: false, error: isSessionGone(error) ? "signed_out" : "failed_after_signout" };
    }
    return { ok: true };
  } catch (error) {
    logSecondStepFailure("Authenticator removal", error);
    return { ok: false, error: othersAsked ? "failed_after_signout" : "failed" };
  }
}
