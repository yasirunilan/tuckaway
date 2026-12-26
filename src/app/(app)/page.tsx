import { Suspense } from "react";

import { readPolicyLinks } from "@/lib/auth/sign-up-settings";
import { backupsKept } from "@/lib/backups-kept";
import { loadFirstPage } from "@/lib/items/deps";
import { searchSendsQueries } from "@/lib/search/meaning";

import { AddControl, SkipAiSetting } from "./add-control";
import { ImportRecordGuard } from "./import-guard";
import { ItemFrameAsk } from "./item-frame-ask";
import { ItemList, LoadError } from "./item-list";
import { HomeHeading } from "./item-row";
import { ListSkeleton } from "./list-skeleton";
import { PageChange } from "./page-change";
import { RowsArrive } from "./rows-arrive";
import { SessionWatch } from "./session-watch";
import { HomeTopBar } from "./top-bar";

export default function Home() {
  return (
    <>
      <HomeTopBar />
      <HomeMain />
    </>
  );
}

function HomeMain() {
  return (
    <PageChange>
      <main className="mx-auto w-full grow md:w-[640px]">
        {/* Hidden from view. Focus goes to it when the control that led away is gone (USE-188). */}
        <HomeHeading />
        {/* Reading the session needs the request, so the list sits inside a
            boundary. A touch on a row, in the list or in search results, asks
            for the item page's empty frame (USE-313). */}
        <ItemFrameAsk>
          <Suspense fallback={<ListSkeleton />}>
            {/* The list, the guide or the error replaces the loading rows with a fade (look A, moment 9). */}
            <RowsArrive>
              <SavedItems />
            </RowsArrive>
          </Suspense>
        </ItemFrameAsk>
        {/* Outside the boundary, so Save works while the list is still loading.
            After it, so the floating Save button follows the search box and the
            list in the tab order. */}
        <AddControl />
      </main>
    </PageChange>
  );
}

// Read for each request and never cached: the list is one person's private
// data and must show an item the moment after it is saved.
async function SavedItems() {
  // Checks the session itself before it reads anything.
  const first = await loadFirstPage();
  // For the guide's AI note (USE-107): the setting as it stands, and two deployment settings that hold nothing of the account.
  const guide = { skipAi: first.skipAi?.skipAiByDefault ?? null, searchSendsQueries: searchSendsQueries(), privacyUrl: readPolicyLinks().privacyUrl };
  return (
    <>
      {/* Loads the page again if the session stops being this account's. */}
      <SessionWatch owner={first.owner} />
      {/* Another account's import records on this device go (threat 106). */}
      <ImportRecordGuard owner={first.owner} />
      {first.page ? (
        // Keyed by the account: another account's list is a new list, never
        // this one updated, so nothing it holds can carry over.
        <ItemList
          key={first.owner}
          owner={first.owner}
          initial={first.page}
          importBacklog={first.importBacklog}
          budget={first.budget}
          dataBudget={first.dataBudget}
          guide={guide}
          playTest={first.playTest}
          reviewAccount={first.reviewAccount}
          // For the confirmation a row's Delete opens, as the item page has it (USE-214).
          backups={backupsKept()}
          serverNow={first.loadedAt}
        />
      ) : (
        <LoadError key={first.owner} owner={first.owner} serverNow={first.loadedAt} backups={backupsKept()} />
      )}
      {/* After the list, which claims the shared state for this account first. */}
      <SkipAiSetting owner={first.owner} value={first.skipAi} />
    </>
  );
}
