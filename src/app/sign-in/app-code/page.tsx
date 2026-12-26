import type { Metadata } from "next";
import { io } from "next/cache";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { readContactEmail } from "@/lib/auth/contact-email";
import { safeNextPath, signInPathFor } from "@/lib/auth/routes";
import { appCodeTimedOut } from "@/lib/auth/second-step-state";
import { createClient } from "@/lib/supabase/server";

import { AppCodeForm } from "./app-code-form";

export const metadata: Metadata = { title: "Sign in · Tuckaway" };

// The second step of sign-in (USE-49). The proxy lets only a session that has
// given the email code, and not yet the app code, in here: a finished sign-in
// goes on to `next`, and a visitor with no session to the email step. Under
// the sign-in root layout, so nothing of the signed-in area is in it.
export default function AppCodePage({ searchParams }: PageProps<"/sign-in/app-code">) {
  return (
    <main className="mx-auto w-full px-6 pt-24 pb-10 md:w-[400px] md:px-0 md:pt-[20vh]">
      <p className="font-serif text-display font-medium">Tuckaway</p>
      <p className="mt-2 text-body-sm text-muted">Save it now, find it later.</p>
      <Suspense fallback={null}>
        <Step searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Step({ searchParams }: Pick<PageProps<"/sign-in/app-code">, "searchParams">) {
  // Reading the session and the time limit compares times with the clock, so
  // they belong to a real request. Without this, Next.js also runs them while
  // prerendering, where the cookies are already known, and logs the clock
  // read as an error on every load (tests/built/prerender.test.ts).
  await io();
  const { next } = await searchParams;
  // Passed through as typed; the server checks it before redirecting.
  const leadsTo = typeof next === "string" ? next : "";
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  // The proxy's gate missed: nothing is drawn for a request with no session.
  if (!claims) redirect(signInPathFor(safeNextPath(leadsTo)));
  // The address that was just typed and confirmed with its code, and nothing
  // else about the account. The time limit is read once, as the page loads.
  const email = typeof claims.email === "string" && claims.email.length > 0 ? claims.email : null;
  // This Tuckaway's contact address, for "Lost your authenticator app?" (USE-221): a deployment setting, read with the request.
  return <AppCodeForm next={leadsTo} email={email} timedOut={appCodeTimedOut(claims.amr)} contactEmail={readContactEmail()} />;
}
