"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { realDeleteDeps, runDeleteAccount } from "@/lib/account/delete";
import type { DeleteAccountResult } from "@/lib/account/delete-state";
import { createClient } from "@/lib/supabase/server";
import { namesBearerScheme } from "@/lib/tokens/format";

import { checkCaller, type CallerRefusal } from "./caller";
import { markerDeletions, SESSION_ENDED_COOKIE, SESSION_ENDED_COOKIE_OPTIONS, SESSION_ENDED_VALUES } from "./marker-cookies";
import { refusedForRoom } from "./no-room";
import { isSameOrigin } from "./origin";
import { reviewPair } from "./review-code";
import { reviewSignIn } from "./review-sign-in";
import { appCodePathFor, safeNextPath, signInAgainPathFor } from "./routes";
import { checkedSession, isAuthenticatorApp, listOwnFactors, renewAfterCodeCheck } from "./second-step-read";
import { APP_CODE_WINDOW_MS, appCodeSchema, isSessionGone, NEAR_LIMIT_MS, readCheckError, RETRY_ONCE, signInAge, type VerifyAppCodeState } from "./second-step-state";
import { sessionState } from "./session-ended";
import { NO_ROOM_AT_CODE_MESSAGE } from "./sign-up-state";
import {
  CODE_FORMAT_MESSAGE,
  codeSchema,
  emailSchema,
  BANNED_CODE,
  SIGN_IN_BUSY_MESSAGE,
  STOPPED_ACCOUNT_MESSAGE,
  WRONG_CODE_MESSAGE,
  type VerifyCodeState,
} from "./sign-in-state";

// No function here asks for a code: the browser asks the sign-in service
// itself (request-code.ts, threat 145). An exported server function can be
// called by a direct POST even when no page uses it.

function field(formData: FormData, name: string): unknown {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
}

// Only an error code is logged. The address and the code never are.
function logFailure(what: string, error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(`${what} failed: ${typeof code === "string" ? code : "unknown"}`);
}

/** A new session, and whether it goes on to the app-code step; or the reply that ends the check here. */
type CodeChecked = { needsAppCode: boolean } | { reply: VerifyCodeState };

export async function verifyCode(_previous: VerifyCodeState, formData: FormData): Promise<VerifyCodeState> {
  const email = emailSchema.safeParse(field(formData, "email"));
  if (!email.success) return { error: WRONG_CODE_MESSAGE };

  // USE-110: the review account's address with the review code, and only
  // that pair, signs in to the review account. With the review settings blank
  // there is no pair, and every sign-in goes on below as it always has.
  const review = reviewPair(email.data, field(formData, "code"));
  const checked = review === null ? await checkEmailCode(email.data, field(formData, "code")) : await checkReviewCode(review);
  if ("reply" in checked) return checked.reply;

  // A session has started. A marker left from an earlier one would have this
  // device cleared again in this one, so both go, whether or not this request
  // carried them (USE-389). The Google callback does the same.
  const store = await cookies();
  for (const { name, value, options } of markerDeletions()) store.set(name, value, options);

  // Checked here, at the moment of redirecting, not only where the link was built.
  const next = safeNextPath(field(formData, "next"));
  redirect(checked.needsAppCode ? appCodePathFor(next) : next);
}

/** The emailed code for `email`, checked by the sign-in service on this request's own cookie client. */
async function checkEmailCode(email: string, typed: unknown): Promise<CodeChecked> {
  const code = codeSchema.safeParse(typed);
  // Says nothing about the account: the code was never sent anywhere to be checked.
  if (!code.success) return { reply: { error: CODE_FORMAT_MESSAGE } };

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.verifyOtp({ email, token: code.data, type: "email" });
    if (error || !data.session) {
      if (error) logFailure("Sign-in code check", error);
      // Turned away before the code was looked at: the service's limit for
      // the app server's address, which every visitor's check shares (threat
      // 146). The code may be right, so this is no verdict on it.
      if (error?.code === "over_request_rate_limit") return { reply: { notice: SIGN_IN_BUSY_MESSAGE } };
      // The owner stopped this account (USE-116). The service says so only for a right code.
      // Not an error on the code, which was right: the field is not marked wrong.
      if (error?.code === BANNED_CODE) return { reply: { refusal: STOPPED_ACCOUNT_MESSAGE } };
      // Most likely a right code for a new account, refused because the last
      // place went after "Send code"; possibly a passing failure for an
      // account that already counts. The words hold for both, and are no
      // error: the field is not marked wrong.
      if (error && (await refusedForRoom(error))) return { reply: { info: NO_ROOM_AT_CODE_MESSAGE } };
      return { reply: { error: WRONG_CODE_MESSAGE } };
    }
    return { needsAppCode: await needsAppCodeFor(supabase, data.session.access_token) };
  } catch (error) {
    logFailure("Sign-in code check", error);
    return { reply: { error: WRONG_CODE_MESSAGE } };
  }
}

/**
 * USE-110: the review pair, for the review account at `address`, the review
 * settings' address. The review sign-in module makes the account's one-time
 * sign-in, and this request's own cookie client exchanges it, so the session
 * reaches the browser only as cookies, as with an emailed code. Every other
 * answer is one of today's replies: an address the database doesn't mark gets
 * the format message, as if the path were off; a stopped account the stopped
 * message; anything else, the limit included, the busy notice. One log line
 * holds the outcome, and an error code when there is one: never the address,
 * the code, a token or an id.
 */
async function checkReviewCode(address: string): Promise<CodeChecked> {
  const link = await reviewSignIn(address);
  if (!link.ok) {
    logReview(link.outcome, link.code);
    if (link.outcome === "not_review") return { reply: { error: CODE_FORMAT_MESSAGE } };
    if (link.outcome === "stopped") return { reply: { refusal: STOPPED_ACCOUNT_MESSAGE } };
    return { reply: { notice: SIGN_IN_BUSY_MESSAGE } };
  }
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.verifyOtp({ token_hash: link.tokenHash, type: "recovery" });
    if (error || !data.session) {
      // The owner stopped the account after review_sign_in answered.
      if (error?.code === BANNED_CODE) {
        logReview("stopped", error.code);
        return { reply: { refusal: STOPPED_ACCOUNT_MESSAGE } };
      }
      logReview(error?.code === "over_request_rate_limit" ? "busy" : "failed", error?.code);
      return { reply: { notice: SIGN_IN_BUSY_MESSAGE } };
    }
    const needsAppCode = await needsAppCodeFor(supabase, data.session.access_token);
    logReview("signed_in");
    return { needsAppCode };
  } catch (error) {
    logReview("failed", (error as { code?: unknown } | null)?.code);
    return { reply: { notice: SIGN_IN_BUSY_MESSAGE } };
  }
}

/** The review sign-in's one line: its outcome, and a plain error code when there is one. */
function logReview(outcome: string, code?: unknown) {
  const plain = typeof code === "string" && /^[A-Za-z0-9_]{1,64}$/.test(code) ? code : undefined;
  console.error(JSON.stringify(plain ? { source: "auth", event: "review_sign_in", outcome, code: plain } : { source: "auth", event: "review_sign_in", outcome }));
}

/**
 * Which level the account needs, asked with the new access token: the
 * service then reads the account's authenticators itself, not the cookie's
 * copy of the user (USE-49). If it cannot say, the proxy sends the session to
 * the app-code step anyway.
 */
async function needsAppCodeFor(supabase: Awaited<ReturnType<typeof createClient>>, accessToken: string): Promise<boolean> {
  const level = await supabase.auth.mfa.getAuthenticatorAssuranceLevel(accessToken);
  if (level.error) logFailure("Sign-in level check", level.error);
  return level.data?.currentLevel === "aal1" && level.data.nextLevel === "aal2";
}

/**
 * The app-code step of sign-in (USE-49): the code from the owner's
 * authenticator app, after the email code. Success is a redirect to `next`,
 * as it is when the sign-in turns out to be complete already or the account
 * no longer has an authenticator. Anything else is one of the answers in
 * `AppCodeAnswer`, which the page words.
 *
 * Reachable by a direct POST, so it checks for itself: no capture token, the
 * app's own pages, a session that has given only the email code (asked of the
 * database), within 15 minutes of the email code (by the token's `amr`; the
 * database's trigger is the final rule), and six digits.
 */
export async function verifyAppCode(_previous: VerifyAppCodeState, formData: FormData): Promise<VerifyAppCodeState> {
  const request = { headers: await headers() };
  if (namesBearerScheme(request.headers.get("authorization")) || !isSameOrigin(request)) return { answer: "failed" };
  const code = appCodeSchema.safeParse(field(formData, "code"));
  if (!code.success) return { answer: "format" };
  const next = safeNextPath(field(formData, "next"));

  let done = false;
  try {
    const supabase = await createClient();
    const { data: claimed, error: claimError } = await supabase.auth.getClaims();
    if (!claimed?.claims) {
      if (claimError) logFailure("App-code sign-in, session", claimError);
      return { answer: !claimError || isSessionGone(claimError) ? "ended" : "failed" };
    }
    const state = await sessionState(supabase);
    // A stopped account's session (USE-265) is over too; sign-in then says why.
    if (state === "ended" || state === "stopped") return { answer: "ended" };
    if (state === null) return { answer: "failed" };
    if (state === "live") {
      // Complete already (another tab), or the authenticator was removed.
      done = true;
    } else {
      const age = signInAge(claimed.claims.amr, Date.now());
      // Checked here first: the database's refusal would come back as a server error.
      if (age !== null && age > APP_CODE_WINDOW_MS) return { answer: "too_late" };
      const listed = await listOwnFactors(supabase);
      if (!listed.ok) return { answer: listed.error === "signed_out" ? "ended" : "failed" };
      const factor = listed.factors.find(isAuthenticatorApp);
      if (!factor) {
        done = true;
      } else {
        // The challenge and the check in this one call, so both leave from the
        // same address, as the service requires; tried once more if not.
        for (let attempt = 0; !done; attempt += 1) {
          const { data, error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: code.data });
          if (!error) {
            // The sign-in stands even if this fails.
            await renewAfterCodeCheck(supabase, checkedSession(data), "App-code sign-in");
            done = true;
            break;
          }
          if (attempt === 0 && typeof error.code === "string" && RETRY_ONCE.has(error.code)) continue;
          logFailure("App-code sign-in", error);
          const answer = readCheckError(error);
          if (answer === "wrong" || answer === "busy") return { answer };
          if (answer === "gone" || answer === "factor_gone") return { answer: "ended" };
          // The database refused the session as too late; the service only says it failed.
          return { answer: answer === "server_error" && (age === null || age >= NEAR_LIMIT_MS) ? "too_late" : "failed" };
        }
      }
    }
  } catch (error) {
    logFailure("App-code sign-in", error);
    return { answer: "failed" };
  }

  // The library has stored the session that gave both codes in the cookies.
  if (done) redirect(next);
  return { answer: "failed" };
}

/**
 * "Sign in again" in Settings, and "Use a different account" and "Start
 * again" on the app-code step: this browser's session, if anything is left of
 * it, ends ("local", as "Sign out" does), and the email step loads leading to
 * `next`. A form post, never a link: a link can be prefetched or opened from
 * another site.
 */
export async function signInAgain(formData: FormData): Promise<void> {
  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.signOut({ scope: "local" });
    if (error && error.name !== "AuthSessionMissingError") logFailure("Sign-in again", error);
  } catch (error) {
    logFailure("Sign-in again", error);
  }
  redirect(signInAgainPathFor(safeNextPath(field(formData, "next"))));
}

export type SignOutEverywhereResult = { ok: true } | { ok: false; error: CallerRefusal | "failed" };

/**
 * End every session of the signed-in owner: every browser and the installed
 * app, this one included (USE-48). Capture tokens are not sessions and keep
 * working. `owner` is the account the calling page was drawn for.
 *
 * `ok` only when the sign-in service answered the global logout without an
 * error. The library's own `signOut` counts a 401, 403 or 404 as success,
 * which here would mean nothing was ended while the page says it was, so the
 * logout is called directly and its answer read as it is: a refusal means
 * this browser's session was already gone (`signed_out`), anything else is
 * `failed`, and in both cases no session was ended.
 *
 * It does not redirect: the page clears this device's import records after
 * `ok` and before it leaves (threat 106). With `ok` the reply also sets the
 * sign-out marker, as "Sign out" does, in case the page is closed before it
 * has cleared this device (USE-389).
 */
export async function signOutEverywhere(owner: unknown): Promise<SignOutEverywhereResult> {
  const caller = await checkCaller(owner);
  if ("refused" in caller) return { ok: false, error: caller.refused };
  try {
    const supabase = await createClient();
    // The cookie's own access token, whose signature checkCaller has just checked.
    const { data } = await supabase.auth.getSession();
    const accessToken = data.session?.access_token;
    if (!accessToken) return { ok: false, error: "signed_out" };

    // The user's own token, not the service key: the service ends the
    // sessions of whoever the token belongs to, and no one else's.
    const { error } = await supabase.auth.admin.signOut(accessToken, "global");
    if (error) {
      logFailure("Sign-out everywhere", error);
      return { ok: false, error: error.status === 401 || error.status === 403 || error.status === 404 ? "signed_out" : "failed" };
    }

    // Every session is gone on the server; this clears this browser's
    // cookies. "local", so nothing more is asked of the service.
    const local = await supabase.auth.signOut({ scope: "local" });
    if (local.error) logFailure("Sign-out everywhere, this browser", local.error);
    (await cookies()).set(SESSION_ENDED_COOKIE, SESSION_ENDED_VALUES.signed_out, SESSION_ENDED_COOKIE_OPTIONS);
    return { ok: true };
  } catch (error) {
    logFailure("Sign-out everywhere", error);
    return { ok: false, error: "failed" };
  }
}

/**
 * "Delete account" on its page (USE-105): checks a new email code (and, on
 * an account with an authenticator app, the app's code) and deletes the
 * signed-in account and everything in it. `owner` is the account the page
 * was drawn for. The steps are in src/lib/account/delete.ts.
 *
 * It does not redirect: the page clears this device's import records after
 * `ok` and before it leaves (threat 106).
 */
export async function deleteAccount(owner: unknown, code: unknown, appCode: unknown): Promise<DeleteAccountResult> {
  return runDeleteAccount(owner, code, appCode, realDeleteDeps);
}
