import type { Metadata } from "next";
import { Suspense } from "react";

import { googleSignInEnabled } from "@/lib/auth/google-flow";
import { SIGN_IN_AGAIN_PARAM } from "@/lib/auth/routes";
import { turnstileSiteKey } from "@/lib/auth/turnstile-key";
import { readPolicyLinks, readSignUpSettings } from "@/lib/auth/sign-up-settings";

import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in · Tuckaway" };

// Reads no cookies: the proxy sends a visitor who is already signed in to the
// home page.
export default function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  return (
    <main className="mx-auto w-full px-6 pt-24 pb-10 md:w-[400px] md:px-0 md:pt-[20vh]">
      <p className="font-serif text-display font-medium">Tuckaway</p>
      <p className="mt-2 text-body-sm text-muted">Save it now, find it later.</p>
      <Suspense fallback={null}>
        <Form searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

// Reading the address on the server keeps this page from being fully static,
// and that is deliberate. Sign-out redirects here, and Next.js labels the reply
// to an action with the cache lifetime of the page it redirects to. For a
// static page that is a year, on a reply that clears the session cookie.
async function Form({ searchParams }: Pick<PageProps<"/sign-in">, "searchParams">) {
  const { next, [SIGN_IN_AGAIN_PARAM]: again } = await searchParams;
  // Passed through as typed; the server checks it before redirecting. After
  // "Use a different account" or "Start again" the email field takes focus.
  // "Continue with Google" shows only where the deployment turned it on, and
  // "Create an account" only while sign-ups are open (USE-106). Both are read
  // from the settings: nothing is asked of the database. So is the security
  // check's site key (USE-103), which the proxy read for this request's policy,
  // and the policy pages' addresses (USE-169), whatever SIGN_UPS says.
  return (
    <SignInForm
      next={typeof next === "string" ? next : ""}
      focusEmail={again === "1"}
      google={googleSignInEnabled()}
      signUps={readSignUpSettings().open}
      checkSiteKey={turnstileSiteKey(process.env.TURNSTILE_SITE_KEY)}
      policyLinks={readPolicyLinks()}
    />
  );
}
