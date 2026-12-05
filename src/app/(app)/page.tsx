import { Suspense } from "react";

import { loadFirstPage } from "@/lib/items/deps";

import { AddControl } from "./add-control";
import { ItemList, LoadError } from "./item-list";
import { SectionLabel } from "./item-row";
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
      {first.page ? (
        // Keyed by the account: another account's list is a new list, never
        // this one updated, so nothing it holds can carry over.
        <ItemList key={first.owner} owner={first.owner} initial={first.page} serverNow={first.loadedAt} />
      ) : (
        <LoadError key={first.owner} owner={first.owner} serverNow={first.loadedAt} />
      )}
    </>
  );
}

function ListSkeleton() {
  return (
    <section aria-busy="true">
      <p role="status" className="sr-only">
        Loading your items…
      </p>
      {/* Stands in for the search box, so the list does not move when the box arrives. Sized in rem, as the box is. */}
      <div aria-hidden="true" className="px-4 pt-3 md:px-0">
        <div className="h-[3.25rem] rounded-control bg-sunken" />
      </div>
      <SectionLabel />
      <ul aria-hidden="true">
        {Array.from({ length: 6 }, (_unused, row) => (
          <li key={row} className="flex min-h-16 items-center gap-3 border-b border-border px-4 py-3.5 md:px-0">
            <div className="flex flex-1 flex-col gap-2.5">
              <span className="h-3.5 w-3/5 bg-sunken" />
              <span className="h-2.5 w-[35%] bg-sunken" />
            </div>
            <span className="size-[56px] shrink-0 rounded-control bg-sunken" />
          </li>
        ))}
      </ul>
    </section>
  );
}
