import { Suspense } from "react";

import { loadFirstPage } from "@/lib/items/deps";

import { AddControl, SkipAiSetting } from "./add-control";
import { ImportRecordGuard } from "./import-guard";
import { ItemList, LoadError } from "./item-list";
import { ListSkeleton } from "./list-skeleton";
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
    <main className="mx-auto w-full md:w-[640px]">
      <h1 className="sr-only">Saved items</h1>
      {/* Reading the session needs the request, so the list sits inside a boundary. */}
      <Suspense fallback={<ListSkeleton />}>
        <SavedItems />
      </Suspense>
      {/* Outside the boundary, so Save works while the list is still loading.
          After it, so the floating Save button follows the search box and the
          list in the tab order. */}
      <AddControl />
    </main>
  );
}

// Read for each request and never cached: the list is one person's private
// data and must show an item the moment after it is saved.
async function SavedItems() {
  // Checks the session itself before it reads anything.
  const first = await loadFirstPage();
  return (
    <>
      {/* Loads the page again if the session stops being this account's. */}
      <SessionWatch owner={first.owner} />
      {/* Another account's import records on this device go (threat 106). */}
      <ImportRecordGuard owner={first.owner} />
      {first.page ? (
        // Keyed by the account: another account's list is a new list, never
        // this one updated, so nothing it holds can carry over.
        <ItemList key={first.owner} owner={first.owner} initial={first.page} importBacklog={first.importBacklog} budget={first.budget} dataBudget={first.dataBudget} serverNow={first.loadedAt} />
      ) : (
        <LoadError key={first.owner} owner={first.owner} serverNow={first.loadedAt} />
      )}
      {/* After the list, which claims the shared state for this account first. */}
      <SkipAiSetting owner={first.owner} value={first.skipAi} />
    </>
  );
}
