import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { DELETE_ACCOUNT_PATH } from "@/lib/account/delete-state";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { readSecondStepStatus } from "@/lib/auth/second-step-read";
import { requireUser } from "@/lib/auth/session";
import { signInIfEnded } from "@/lib/auth/session-live";
import { readMyLimits } from "@/lib/limits/read";
import { createClient } from "@/lib/supabase/server";
import { namesBearerScheme } from "@/lib/tokens/format";

import { SessionWatch } from "../session-watch";
import { DeleteAccountTopBar } from "../top-bar";
import { DeleteAccountIntro, DeleteAccountScreen } from "./delete-account-screen";

export const metadata: Metadata = { title: "Delete account · Tuckaway" };

export default function DeleteAccountPage() {
  return (
    <>
      <DeleteAccountTopBar />
      <main className="mx-auto w-full pb-[calc(2.5rem+env(safe-area-inset-bottom))] md:w-[640px]">
        {/* Reading the session needs the request, so the page sits inside a boundary. */}
        <Suspense fallback={<DeleteAccountIntro />}>
          <DeleteAccount />
        </Suspense>
      </main>
    </>
  );
}

// Read for each request and never cached. The page is drawn with the
// account's address, its item count and whether it has an authenticator app
// (docs/DESIGN.md "Delete your account", A7). Nothing is deleted from here:
// that is the server function `deleteAccount`, which checks a new code.
async function DeleteAccount() {
  // A capture token never reaches a session's page, even beside a cookie.
  if (namesBearerScheme((await headers()).get("authorization"))) redirect(SIGN_IN_PATH);
  // Checks the session itself before it reads anything.
  const user = await requireUser();
  const supabase = await createClient();
  const [claims, limits, secondStep] = await Promise.all([supabase.auth.getClaims(), readMyLimits(supabase), readSecondStepStatus(supabase)]);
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
      />
    </>
  );
}
