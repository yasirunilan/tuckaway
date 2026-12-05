import { Suspense } from "react";

import { loadFirstPage } from "@/lib/items/deps";
import { ItemsBackendError } from "@/lib/items/list";
import type { ItemsPage } from "@/lib/items/summary";

import { AddControl } from "./add-control";
import { ItemList, LoadError, SectionLabel } from "./item-list";

export default function Home() {
  return (
    <main className="mx-auto w-full md:w-[640px]">
      <h1 className="sr-only">Saved items</h1>
      {/* Outside the boundary, so Save works while the list is still loading. */}
      <AddControl />
      {/* Reading the session needs the request, so the list sits inside a boundary. */}
      <Suspense fallback={<ListSkeleton />}>
        <SavedItems />
      </Suspense>
    </main>
  );
}

// Read for each request and never cached: the list is one person's private
// data and must show an item the moment after it is saved.
async function SavedItems() {
  let first: { page: ItemsPage; loadedAt: number };
  try {
    // Checks the session itself before it reads anything.
    first = await loadFirstPage();
  } catch (error) {
    // Only a failed read becomes the error screen. A redirect to sign-in and
    // the framework's own signals must pass through.
    if (!(error instanceof ItemsBackendError)) throw error;
    return <LoadError />;
  }
  return <ItemList initial={first.page} serverNow={first.loadedAt} />;
}

function ListSkeleton() {
  return (
    <section aria-busy="true">
      <p role="status" className="sr-only">
        Loading your items…
      </p>
      <SectionLabel />
      <ul aria-hidden="true">
        {Array.from({ length: 6 }, (_unused, row) => (
          <li key={row} className="flex min-h-16 items-center gap-3 border-b border-border px-4 py-3.5 md:px-0">
            <div className="flex flex-1 flex-col gap-2.5">
              <span className="h-3.5 w-3/5 bg-sunken" />
              <span className="h-2.5 w-[35%] bg-sunken" />
            </div>
            <span className="size-14 shrink-0 rounded-control bg-sunken" />
          </li>
        ))}
      </ul>
    </section>
  );
}
