import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { backupsKept } from "@/lib/backups-kept";
import { loadItemPage } from "@/lib/items/deps";

import { PageChange } from "../../page-change";
import { SessionWatch } from "../../session-watch";
import { ItemTopBar } from "../../top-bar";
import { ItemArrival, ItemFirstFrame } from "./first-frame";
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
          {/* The id and the session both need the request, so the item sits
              inside a boundary. The boundary and ItemArrival are the page's
              empty frame, the same for every item, which the router keeps and
              draws at a tap (USE-313): ItemArrival draws the tapped row's
              heading there, and the fallback is the loading state for every
              other way in. */}
          <Suspense fallback={<ItemFirstFrame />}>
            <ItemArrival>
              <SavedItem params={params} />
            </ItemArrival>
          </Suspense>
        </main>
      </PageChange>
    </>
  );
}

// Read for each request and never cached: one person's private data. It
// reads the address itself, so the page's own drawing reads nothing of the
// request, and the empty frame holds ItemArrival.
async function SavedItem({ params }: { params: PageProps<"/items/[id]">["params"] }) {
  const { id } = await params;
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
