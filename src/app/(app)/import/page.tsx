import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { requireUser } from "@/lib/auth/session";
import { signInIfEnded } from "@/lib/auth/session-live";
import { readOwnBudgetStatus } from "@/lib/budget/status";
import { readImportBacklog } from "@/lib/import/backlog";
import { readDataBudget } from "@/lib/limits/data-budget";
import { readMyLimits } from "@/lib/limits/read";
import { readSkipAiByDefault } from "@/lib/settings/read";
import { createClient } from "@/lib/supabase/server";
import { namesBearerScheme } from "@/lib/tokens/format";

import { PageChange } from "../page-change";
import { ImportTopBar } from "../top-bar";
import { ImportScreen } from "./import-screen";

export const metadata: Metadata = { title: "Import · Tuckaway" };

export default function ImportPage() {
  return (
    <>
      <ImportTopBar />
      <PageChange>
        <main className="mx-auto w-full grow md:w-[640px]">
          {/* Reading the session needs the request, so the page sits inside a boundary. */}
          <Suspense fallback={<ImportLoading />}>
            <Import />
          </Suspense>
        </main>
      </PageChange>
    </>
  );
}

/** The fixed text, while the page is read. */
function ImportLoading() {
  return (
    <div className="px-4 md:px-0">
      <h1 className="mt-6 font-serif text-heading font-medium">Import screenshots</h1>
      <div aria-hidden="true" className="mt-6 h-14 rounded-control bg-sunken" />
    </div>
  );
}

// Read for each request and never cached. The import itself runs in the
// browser; the server only says what the switch starts at and how many
// imported images of earlier imports are still being read.
async function Import() {
  // A capture token never reaches a session's page, even beside a cookie.
  if (namesBearerScheme((await headers()).get("authorization"))) redirect(SIGN_IN_PATH);
  // Checks the session itself before it reads anything.
  const user = await requireUser();
  const { setting, backlog, budget, limits, dataBudget, loadedAt } = await readImportState(await createClient(), user.id);
  // A read that failed because the session ended goes to sign-in, not to a page that cannot save.
  if (setting === null) await signInIfEnded();
  return (
    // Keyed by the account: another account's import is a new screen, never this one updated.
    <ImportScreen
      key={user.id}
      owner={user.id}
      skipAiByDefault={setting?.skipAiByDefault ?? null}
      backlogWaiting={backlog?.waiting ?? null}
      budget={budget}
      dataBudget={dataBudget}
      limits={limits}
      serverNow={loadedAt}
    />
  );
}

/** What the page starts from, read with the owner's own client, and when (the paused notice's first render needs the time). */
async function readImportState(supabase: Awaited<ReturnType<typeof createClient>>, userId: string) {
  const [setting, backlog, budget, limits, dataBudget] = await Promise.all([
    readSkipAiByDefault(supabase, userId),
    readImportBacklog(supabase),
    // The daily AI ceiling (USE-38): the owner's own use and whether reading
    // is paused, and the import pace for the estimate before starting (USE-56).
    readOwnBudgetStatus(supabase, Date.now(), { userId }),
    // How many images fit now (USE-102). Read again when images are chosen.
    readMyLimits(supabase),
    // The image allowance (USE-166): while it is reached, imported images wait to be read.
    readDataBudget(supabase),
  ]);
  return { setting, backlog, budget, limits, dataBudget, loadedAt: Date.now() };
}
