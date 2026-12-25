import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { DELETE_ACCOUNT_PATH, emailCodeSignedInAt } from "@/lib/account/delete-state";
import { readReviewAccount } from "@/lib/auth/review-account";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { readSecondStepStatus } from "@/lib/auth/second-step-read";
import { requireUser } from "@/lib/auth/session";
import { signInIfEnded } from "@/lib/auth/session-live";
import { turnstileSiteKey } from "@/lib/auth/turnstile-key";
import { backupsKept } from "@/lib/backups-kept";
import { readMyLimits } from "@/lib/limits/read";
import { createClient } from "@/lib/supabase/server";
import { namesBearerScheme } from "@/lib/tokens/format";

import { PageChange } from "../page-change";
import { SessionWatch } from "../session-watch";
import { DeleteAccountTopBar } from "../top-bar";
import { DeleteAccountIntro, DeleteAccountScreen } from "./delete-account-screen";

export const metadata: Metadata = { title: "Delete account · Tuckaway" };

export default function DeleteAccountPage() {
  return (
    <>
      <DeleteAccountTopBar />
      <PageChange>
        <main className="mx-auto w-full grow pb-[calc(2.5rem+env(safe-area-inset-bottom))] md:w-[640px]">
          {/* Reading the session needs the request, so the page sits inside a boundary. */}
          {/* The loading view is made when the app is built, and the settings change only with a new deployment, so it agrees with the page. */}
          <Suspense fallback={<DeleteAccountIntro backups={backupsKept()} />}>
            <DeleteAccount />
          </Suspense>
        </main>
      </PageChange>
    </>
  );
}

// Read for each request and never cached. The page is drawn with the
// account's address, its item count, whether it has an authenticator app
// (docs/DESIGN.md "Delete your account", A7), and how long ago this session
// signed in with an email code, on this server's clock, for "Email me a
// code" in the minute after (the designer's B2), the security check's site
// key (USE-103), read here so the widget and the proxy's policy come from one
// value, and whether this deployment keeps backups (USE-47). Nothing is deleted from here: that is the server function
// `deleteAccount`, which checks a new code. The shared review account
// (USE-110), which the database refuses its own deletion, gets the same
// explanation with a line in place of the form.
async function DeleteAccount() {
  // A capture token never reaches a session's page, even beside a cookie.
  if (namesBearerScheme((await headers()).get("authorization"))) redirect(SIGN_IN_PATH);
  // Checks the session itself before it reads anything.
  const user = await requireUser();
  const supabase = await createClient();
  const [claims, limits, secondStep, reviewAccount] = await Promise.all([
    supabase.auth.getClaims(),
    readMyLimits(supabase),
    readSecondStepStatus(supabase),
    // Asked only while the review sign-in is on. Never throws.
    readReviewAccount(supabase),
  ]);
  // A read that failed because the session ended goes to sign-in.
  if (limits === null || secondStep === null) await signInIfEnded(DELETE_ACCOUNT_PATH);
  const email = claims.data?.claims.email;
  return (
    <>
      {/* Loads the page again if the session stops being this account's. */}
      <SessionWatch owner={user.id} />
      {/* Keyed by the account: another account's page is a new screen, never this one updated. */}
      <DeleteAccountScreen
        key={user.id}
        owner={user.id}
        email={typeof email === "string" && email.length > 0 ? email : null}
        items={limits?.items ?? null}
        authenticator={secondStep?.on ?? false}
        emailSignInAge={emailSignInAge(claims.data?.claims.amr)}
        checkSiteKey={turnstileSiteKey(process.env.TURNSTILE_SITE_KEY)}
        reviewAccount={reviewAccount === true}
        backups={backupsKept()}
      />
    </>
  );
}

/** How long ago this session signed in with an email code, on this server's clock, or null when it did not. */
function emailSignInAge(amr: unknown): number | null {
  const at = emailCodeSignedInAt(amr);
  return at === null ? null : Math.max(0, Date.now() - at);
}
