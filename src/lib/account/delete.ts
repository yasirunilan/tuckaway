import "server-only";

import { createClient as createPlainClient, type SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

import { checkCaller, type CallerRefusal } from "@/lib/auth/caller";
import { ACCOUNT_DELETED_COOKIE, ACCOUNT_DELETED_COOKIE_OPTIONS, ACCOUNT_DELETED_VALUES } from "@/lib/auth/ended-marker";
import { isAuthenticatorApp, listOwnFactors } from "@/lib/auth/second-step-read";
import { appCodeSchema, readCheckError, RETRY_ONCE } from "@/lib/auth/second-step-state";
import { codeSchema, emailSchema } from "@/lib/auth/sign-in-state";
import { createClient } from "@/lib/supabase/server";
import { supabaseEnv } from "@/lib/supabase/env";

import type { DeleteAccountError, DeleteAccountResult } from "./delete-state";

// "Delete account" on the server (USE-105, decision 139, threats 233 and 234).
//
// The confirmation is a new email code, checked here, and the deletion is
// one database function run with the session that code opens. In order:
//
// 1. The caller check (src/lib/auth/caller.ts): no capture token, the app's
//    own pages, a session, and the page's account.
// 2. The codes' shapes, before anything is sent: 10 digits, and 6 for the
//    authenticator app when the page asked for one.
// 3. The email code, checked by the sign-in service for the session's own
//    address, on a client of its own that keeps its session in memory. That
//    is a new session whose access token says an email code was just given.
//    The browser's own session is not changed by it, so a wrong code leaves
//    this device as it was.
// 4. On an account with an authenticator app, the app's code, on that new
//    session, as the app-code step of sign-in does: the database lets only
//    a session that has given both reach anything (USE-49).
// 5. public.delete_own_account(), with that session. It takes no argument:
//    the account is the session's. It checks again that an email code
//    opened the session within the last minute, then deletes the account and
//    everything in it in one transaction, in the worker's lock order. A
//    deadlock or serialization failure is tried once more (threat 92).
// 6. Only after `deleted`: this browser's cookies are cleared, and a
//    short-lived marker asks the sign-in page for the done line.
//
// Anything that fails after step 3 ends the new session, so no session is
// left behind that nobody holds. No service key anywhere (CLAUDE.md rule 2).
// One log line per call, with the outcome only: never an id, an address, a
// code or a database error (rule 5).

/** A session opened by checking the email code, held only by this call. */
export type CheckedSession = {
  userId: string;
  /** Whether the account needs its authenticator app's code too; null when that could not be read. */
  needsAppCode(): Promise<boolean | null>;
  checkAppCode(code: string): Promise<"ok" | "wrong" | "busy" | "failed">;
  deleteOwnAccount(): Promise<{ data: unknown; error: { code?: unknown } | null }>;
  /** Ends this session. Never throws. */
  end(): Promise<void>;
};

export type DeleteDeps = {
  checkCaller(owner: unknown): Promise<{ user: { id: string } } | { refused: CallerRefusal }>;
  /** The session's own address, from its signed token; null when it has none. */
  sessionEmail(): Promise<string | null>;
  checkEmailCode(email: string, code: string): Promise<{ session: CheckedSession } | { error: "wrong" | "busy" | "failed" }>;
  /** Clears this browser's session cookies. Never throws. */
  clearThisBrowser(): Promise<void>;
  /** Sets the done line's marker. */
  markDeleted(): Promise<void>;
  log(line: string): void;
};

const RETRYABLE = new Set(["40P01", "40001"]);

function logLine(deps: Pick<DeleteDeps, "log">, outcome: string) {
  deps.log(JSON.stringify({ source: "account", event: "delete", outcome }));
}

export async function runDeleteAccount(owner: unknown, code: unknown, appCode: unknown, deps: DeleteDeps): Promise<DeleteAccountResult> {
  const fail = (error: DeleteAccountError): DeleteAccountResult => {
    logLine(deps, error);
    return { ok: false, error };
  };

  // 1. The caller.
  const caller = await deps.checkCaller(owner);
  if ("refused" in caller) return fail(caller.refused === "forbidden" ? "failed" : caller.refused);

  // 2. The shapes. Nothing has been sent anywhere yet.
  const emailCode = codeSchema.safeParse(code);
  if (!emailCode.success) return fail("format");
  const wantsAppCode = appCode !== undefined && appCode !== null;
  const parsedAppCode = wantsAppCode ? appCodeSchema.safeParse(appCode) : null;
  if (parsedAppCode && !parsedAppCode.success) return fail("app_format");

  // 3. The email code, for the session's own address.
  const email = emailSchema.safeParse(await deps.sessionEmail());
  if (!email.success) return fail("failed");
  const checked = await deps.checkEmailCode(email.data, emailCode.data);
  if ("error" in checked) return fail(checked.error);
  const session = checked.session;

  const result = await deleteWith(session, caller.user.id, parsedAppCode?.success ? parsedAppCode.data : null);
  if (result !== "deleted") {
    await session.end();
    return fail(result);
  }

  // 6. This browser.
  await deps.clearThisBrowser();
  await deps.markDeleted();
  logLine(deps, "deleted");
  return { ok: true };
}

/** Steps 4 and 5, with the session the email code opened. */
async function deleteWith(session: CheckedSession, userId: string, appCode: string | null): Promise<"deleted" | DeleteAccountError> {
  // The address is the session's, so this holds unless the account changed between the two.
  if (session.userId !== userId) return "failed";

  // 4. The authenticator app.
  const needs = await session.needsAppCode();
  if (needs === null) return "failed";
  if (needs) {
    // The page asks for the app code whenever the account had the app when
    // it was drawn; one turned on since has signed this session out anyway.
    if (appCode === null) return "failed";
    const answer = await session.checkAppCode(appCode);
    if (answer === "wrong") return "app_wrong";
    if (answer === "busy") return "app_busy";
    if (answer !== "ok") return "failed";
  }

  // 5. The deletion, tried once more after a deadlock (threat 92).
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { data, error } = await session.deleteOwnAccount();
    // review_account: the shared review account (USE-110), which no one may delete from the app.
    if (!error) return data === "deleted" || data === "review_account" ? data : "failed";
    if (!(typeof error.code === "string" && RETRYABLE.has(error.code))) return "failed";
  }
  return "failed";
}

// ---------------------------------------------------------------------------
// The real dependencies
// ---------------------------------------------------------------------------

/** Only an error code is logged. The address and the codes never are. */
function logFailure(what: string, error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(`${what} failed: ${typeof code === "string" ? code : "unknown"}`);
}

/** A client with no cookies, whose session lives in its memory and goes with it. */
function plainClient(): SupabaseClient {
  const { url, publishableKey } = supabaseEnv();
  return createPlainClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

function checkedSessionOf(client: SupabaseClient, userId: string, accessToken: string): CheckedSession {
  return {
    userId,
    async needsAppCode() {
      try {
        const level = await client.auth.mfa.getAuthenticatorAssuranceLevel(accessToken);
        if (level.error || !level.data) {
          logFailure("Delete account, level", level.error);
          return null;
        }
        return level.data.currentLevel === "aal1" && level.data.nextLevel === "aal2";
      } catch (error) {
        logFailure("Delete account, level", error);
        return null;
      }
    },
    async checkAppCode(code) {
      try {
        const listed = await listOwnFactors(client);
        if (!listed.ok) return "failed";
        const factor = listed.factors.find(isAuthenticatorApp);
        if (!factor) return "failed";
        // The challenge and the check in one call, so both leave from the
        // same address, as the service requires; tried once more if not.
        for (let attempt = 0; ; attempt += 1) {
          const { error } = await client.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
          if (!error) return "ok";
          if (attempt === 0 && typeof error.code === "string" && RETRY_ONCE.has(error.code)) continue;
          logFailure("Delete account, app code", error);
          const answer = readCheckError(error);
          return answer === "wrong" || answer === "busy" ? answer : "failed";
        }
      } catch (error) {
        logFailure("Delete account, app code", error);
        return "failed";
      }
    },
    async deleteOwnAccount() {
      try {
        const { data, error } = await client.rpc("delete_own_account");
        if (error) logFailure("Delete account", error);
        return { data, error };
      } catch (error) {
        logFailure("Delete account", error);
        return { data: null, error: {} };
      }
    },
    async end() {
      try {
        // "local": this one session, which only this call holds.
        const { error } = await client.auth.signOut({ scope: "local" });
        if (error) logFailure("Delete account, end session", error);
      } catch (error) {
        logFailure("Delete account, end session", error);
      }
    },
  };
}

export const realDeleteDeps: DeleteDeps = {
  checkCaller,
  async sessionEmail() {
    const supabase = await createClient();
    const { data } = await supabase.auth.getClaims();
    const email = data?.claims.email;
    return typeof email === "string" && email.length > 0 ? email : null;
  },
  async checkEmailCode(email, code) {
    try {
      const client = plainClient();
      const { data, error } = await client.auth.verifyOtp({ email, token: code, type: "email" });
      if (error || !data.session || !data.user) {
        if (error) logFailure("Delete account, code check", error);
        // Turned away before the code was looked at (threat 146): the code may be right.
        if (error?.code === "over_request_rate_limit") return { error: "busy" };
        // A stopped account (USE-116) gets no session; a right code is no help here.
        if (error?.code === "user_banned") return { error: "failed" };
        return { error: error && typeof error.status === "number" && error.status >= 500 ? "failed" : "wrong" };
      }
      return { session: checkedSessionOf(client, data.user.id, data.session.access_token) };
    } catch (error) {
      logFailure("Delete account, code check", error);
      return { error: "failed" };
    }
  },
  async clearThisBrowser() {
    try {
      const supabase = await createClient();
      // "local": the service has nothing left to end; this clears the cookies.
      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error && error.name !== "AuthSessionMissingError") logFailure("Delete account, this browser", error);
    } catch (error) {
      logFailure("Delete account, this browser", error);
    }
  },
  async markDeleted() {
    (await cookies()).set(ACCOUNT_DELETED_COOKIE, ACCOUNT_DELETED_VALUES.deleted, ACCOUNT_DELETED_COOKIE_OPTIONS);
  },
  log: (line) => console.log(line),
};
