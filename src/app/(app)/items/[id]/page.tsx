import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { backupsKept } from "@/lib/backups-kept";
import { loadItemPage } from "@/lib/items/deps";

import { PageChange } from "../../page-change";
import { SessionWatch } from "../../session-watch";
import { ItemTopBar } from "../../top-bar";
import { ItemLoadError, ItemScreen } from "./item-view";

// A fixed title, the same for every item. The item's own title is saved
// content: it stays out of the tab, and so out of the browser's history.
// There is deliberately no generateMetadata here.
export const metadata: Metadata = { title: "Saved item · Tuckaway" };

export default function ItemPage({ params }: PageProps<"/items/[id]">) {
  return (
    <>
      <ItemTopBar />
      <PageChange>
        <main className="mx-auto w-full grow pb-16 md:w-[640px]">
          {/* The id and the session both need the request, so the item sits inside a boundary. */}
          <Suspense fallback={<ItemSkeleton />}>{params.then(({ id }) => <SavedItem id={id} />)}</Suspense>
        </main>
      </PageChange>
    </>
  );
}

// Read for each request and never cached: one person's private data.
async function SavedItem({ id }: { id: string }) {
  // Checks the session itself before it reads anything.
  const loaded = await loadItemPage(id);
  // One screen for every way of not having the item: an id that is not well
  // formed, one that never existed, a deleted item, another account's item.
  if (loaded.result === "not_found") notFound();
  return (
    <>
      {/* Loads the page again if the session stops being this account's. */}
      <SessionWatch owner={loaded.owner} />
      {loaded.result === "failed" ? (
        <ItemLoadError />
      ) : (
        // Keyed by the account and the item: another account's item, or
        // another item, is a new screen and never this one updated.
        <ItemScreen key={`${loaded.owner}:${loaded.result.id}`} owner={loaded.owner} initial={loaded.result} retryPaused={loaded.retryPaused} budget={loaded.budget} dataBudget={loaded.dataBudget} serverNow={loaded.loadedAt} backups={backupsKept()} />
      )}
    </>
  );
}

function ItemSkeleton() {
  return (
    <section aria-busy="true" className="px-4 pt-6 md:px-0">
      <p role="status" className="sr-only">
        Loading this item…
      </p>
      <div aria-hidden="true" className="flex flex-col">
        <span className="h-[22px] w-[70%] bg-sunken" />
        <span className="mt-3 h-2.5 w-2/5 bg-sunken" />
        <span className="mt-8 h-3.5 w-full bg-sunken" />
        <span className="mt-2.5 h-3.5 w-3/5 bg-sunken" />
      </div>
    </section>
  );
}
