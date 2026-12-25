"use client";

import { useParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

import { dropHandOff, handOffFor } from "@/lib/items/opened";

import { ItemHeading } from "./heading";
import { ItemSkeleton } from "./skeleton";

/**
 * The item page until the server answers (USE-313; docs/DESIGN.md, A5's
 * "Item page, first frame"). After a tap on a row on home or in search, the
 * heading that row handed over, as the loaded page draws it, over the
 * loading shape. Every other way in (a reload, a typed address, Forward, the
 * share page's row) draws today's loading state, with the title bar.
 *
 * The router keeps this, the page's empty frame, and draws it at the tap
 * before anything else arrives, so it reads nothing on the server: the
 * heading comes only from this tab's memory. Where reading the address
 * suspends (Cache Components), today's loading state shows meanwhile, never
 * nothing.
 */
export function ItemFirstFrame() {
  return (
    <Suspense fallback={<ItemSkeleton />}>
      <FirstFrame />
    </Suspense>
  );
}

function FirstFrame() {
  const { id } = useParams<{ id: string }>();
  // Read once, for this drawing; then used up, so a later drawing of this
  // page (a refresh, say) has the title bar.
  const [given] = useState(() => (typeof id === "string" ? handOffFor(id) : null));
  useEffect(() => {
    if (typeof id === "string") dropHandOff(id);
  }, [id]);
  if (!given) return <ItemSkeleton />;
  return (
    <section className="px-4 pt-6 md:px-0">
      {/* Outside the busy part, and takes no focus: the tab's title is what is read out. */}
      <ItemHeading kind={given.kind} words={given.heading} unreadable={given.unreadable} />
      <div aria-busy="true">
        <p role="status" className="sr-only">
          Loading this item…
        </p>
        {/* The bars keep their heights in px, at any text size. The metadata
            bar sits in a box one `meta` line tall, where the metadata line
            will be, and the next bar starts 32px below it. */}
        <div aria-hidden="true" className="flex flex-col text-meta">
          <span className="mt-2 flex h-[1lh] items-center">
            <span className="h-[10px] w-2/5 bg-sunken" />
          </span>
          <span className="mt-[calc(32px_-_(1lh_-_10px)/2)] h-[14px] w-full bg-sunken" />
          <span className="mt-[10px] h-[14px] w-3/5 bg-sunken" />
        </div>
      </div>
    </section>
  );
}
