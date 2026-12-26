import type { Metadata } from "next";
import { Suspense } from "react";

import { readContactEmail } from "@/lib/auth/contact-email";
import { readPolicyLinks, type PolicyLinks } from "@/lib/auth/sign-up-settings";
import { loadSettings } from "@/lib/tokens/settings";

import { ImportRecordGuard } from "../import-guard";
import { PageChange } from "../page-change";
import { SessionWatch } from "../session-watch";
import { SettingsTopBar } from "../top-bar";
import { SettingsLoading, SettingsScreen } from "./settings-screen";

export const metadata: Metadata = { title: "Settings · Tuckaway" };

export default function SettingsPage() {
  // The footer's links (USE-169) read nothing from the account, so the
  // loading state shows them too. Read once, so both draw the same links.
  const policyLinks = readPolicyLinks();
  return (
    <>
      <SettingsTopBar />
      {/* No side padding here: hairlines run to the screen's edges on a phone, as on home, and each block keeps its own margins. */}
      <PageChange>
        <main className="mx-auto w-full grow pb-[calc(2.5rem+env(safe-area-inset-bottom))] md:w-[640px]">
          {/* Reading the session needs the request, so the page sits inside a boundary. */}
          <Suspense fallback={<SettingsLoading policyLinks={policyLinks} />}>
            <Settings policyLinks={policyLinks} />
          </Suspense>
        </main>
      </PageChange>
    </>
  );
}

// Read for each request and never cached: one person's tokens. A plain token
// is never part of this render; see loadSettings.
async function Settings({ policyLinks }: { policyLinks: PolicyLinks }) {
  // Checks the session itself before it reads anything.
  const page = await loadSettings();
  return (
    <>
      {/* Loads the page again if the session stops being this account's. */}
      <SessionWatch owner={page.owner} />
      {/* Another account's import records on this device go (threat 106). */}
      <ImportRecordGuard owner={page.owner} />
      {/* Keyed by the account: another account's settings are a new screen, never this one updated. */}
      <SettingsScreen
        key={page.owner}
        owner={page.owner}
        email={page.email}
        initial={page.tokens}
        skipAiByDefault={page.skipAiByDefault}
        searchSendsQueries={page.searchSendsQueries}
        secondStep={page.secondStep}
        signedInAt={page.signedInAt}
        limits={page.limits}
        serverNow={page.loadedAt}
        budget={page.budget}
        dataBudget={page.dataBudget}
        reviewAccount={page.reviewAccount}
        policyLinks={policyLinks}
        contactEmail={readContactEmail()}
      />
    </>
  );
}
