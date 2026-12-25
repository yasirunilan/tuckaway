import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { requireUser } from "@/lib/auth/session";
import { signInIfEnded } from "@/lib/auth/session-live";
import { readPolicyLinks } from "@/lib/auth/sign-up-settings";
import { searchSendsQueries } from "@/lib/search/meaning";
import { readSkipAiByDefault } from "@/lib/settings/read";
import { createClient } from "@/lib/supabase/server";
import { namesBearerScheme } from "@/lib/tokens/format";

import { PageChange } from "../page-change";
import { GuideTopBar } from "../top-bar";
import { WaysToSave } from "../ways-to-save";

// The guide again, from Settings' "All the ways to save" (USE-107): what home
// shows while the library is empty, under its own heading, and with no add
// sheet. docs/DESIGN.md, "First screen: ways to save (USE-107)", section 5.

export const metadata: Metadata = { title: "Ways to save · Tuckaway" };

export default function GuidePage() {
  return (
    <>
      <GuideTopBar />
      {/* The import page's layout: 16px side margins on a phone, the 640px column from 768px. */}
      <PageChange>
        <main className="mx-auto w-full grow px-4 pb-[calc(2.5rem+env(safe-area-inset-bottom))] md:w-[640px] md:px-0">
          <h1 className="mt-6 font-serif text-heading font-medium">Ways to save</h1>
          {/* Reading the session needs the request, so the rest sits inside a boundary. */}
          <Suspense fallback={<div aria-hidden="true" className="mt-6 h-14 rounded-control bg-sunken" />}>
            <Guide />
          </Suspense>
        </main>
      </PageChange>
    </>
  );
}

// Read for each request and never cached: the AI note follows the owner's own setting.
async function Guide() {
  // A capture token never reaches a session's page, even beside a cookie.
  if (namesBearerScheme((await headers()).get("authorization"))) redirect(SIGN_IN_PATH);
  // Checks the session itself before it reads anything.
  const user = await requireUser();
  const setting = await readSkipAiByDefault(await createClient(), user.id);
  // A read that failed because the session ended goes to sign-in; any other failure leaves the setting "not known".
  if (setting === null) await signInIfEnded("/guide");
  return <WaysToSave place="page" facts={{ skipAi: setting?.skipAiByDefault ?? null, searchSendsQueries: searchSendsQueries(), privacyUrl: readPolicyLinks().privacyUrl }} />;
}
