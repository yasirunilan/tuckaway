import type { Metadata } from "next";
import { Suspense } from "react";

import { readSignUpSettings } from "@/lib/auth/sign-up-settings";
import { turnstileSiteKey } from "@/lib/auth/turnstile-key";

import { ClosedView } from "./closed-view";
import { CreateAccountForm } from "./create-account-form";

export const metadata: Metadata = { title: "Create an account · Tuckaway" };

// The create-account step (USE-106), in the sign-in page's column. Reads no
// cookies: the proxy sends a visitor who is already signed in home. Whether
// sign-ups are open comes from the settings alone; nothing per address is
// known before a code is entered.
export default function CreateAccountPage({ searchParams }: PageProps<"/sign-in/create">) {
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

async function Step({ searchParams }: Pick<PageProps<"/sign-in/create">, "searchParams">) {
  const { next } = await searchParams;
  // Passed through as typed; every link and redirect checks it first.
  const nextValue = typeof next === "string" ? next : "";
  const settings = readSignUpSettings();
  if (!settings.open) return <ClosedView next={nextValue} />;
  return (
    <CreateAccountForm
      next={nextValue}
      termsUrl={settings.termsUrl}
      privacyUrl={settings.privacyUrl}
      termsVersion={settings.termsVersion}
      // The security check's site key (USE-103), read with the request as the proxy reads it.
      checkSiteKey={turnstileSiteKey(process.env.TURNSTILE_SITE_KEY)}
    />
  );
}
