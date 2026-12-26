"use client";

import { useParams } from "next/navigation";
import { Suspense, useDeferredValue, useEffect, useState, type ReactNode } from "react";

import { dropHandOff, handOffFor, type HandOff } from "@/lib/items/opened";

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

/** The value `ItemArrival` stands for its first frame with. */
const FIRST = Symbol("the first frame");
/** What `ItemArrival` has drawn before it has drawn the item. */
const NOTHING = Symbol("nothing drawn yet");

/**
 * The item, inside the page's boundary (USE-313). After a tap with the frame
 * kept, with a heading handed over, the first frame is drawn here as the
 * page's content, and the item takes its place in a deferred render as soon
 * as it has arrived. React holds content that replaces a boundary's fallback
 * until 300ms after the fallback first showed, so a first frame drawn as the
 * fallback would hold up an item that arrives sooner. On a tap before the
 * frame has arrived the router can draw the fallback instead, which draws
 * the same first frame, and the item then waits for that hold, as before.
 * With nothing handed over, the item is drawn as before: the boundary's
 * fallback, then the item.
 *
 * Once the item is drawn, the page has had its first frame, and a page the
 * router keeps is shown again as it was (USE-201; S3). A tap on its row after
 * Back shows the kept page with the server's new answer, still on its way,
 * and React draws a hidden page shown with a new value as if it were new,
 * with the value for a first drawing. That value is the item as last drawn,
 * so the kept page is whole at the tap, as by Forward, with any sheet or save
 * still out in it, and its answer updates it in place once it is in. Without
 * it, the answer would suspend and the boundary's fallback would hide the
 * kept page until 300ms after it first showed.
 */
export function ItemArrival({ children }: { children: ReactNode }) {
  const given = useHandOff();
  const [drawn, setDrawn] = useState<ReactNode | typeof NOTHING>(NOTHING);
  const before = drawn !== NOTHING ? drawn : given !== null ? FIRST : undefined;
  // What was there before first, then the item when it has arrived; until
  // then what was there stays, and the boundary's fallback is never drawn.
  const shown = useDeferredValue<ReactNode | typeof FIRST>(children, before);
  // Set as the item is drawn, so a drawing that is thrown away leaves it as it was.
  if (shown !== FIRST && shown !== drawn) setDrawn(shown);
  if (shown === FIRST) return given ? <FrameDrawing given={given} /> : children;
  return shown;
}

/** What the tapped row handed this page, read once, for this drawing; then used up, so a later drawing of this page (a refresh, say) has the title bar. */
function useHandOff(): HandOff | null {
  const { id } = useParams<{ id: string }>();
  const [given] = useState(() => (typeof id === "string" ? handOffFor(id) : null));
  useEffect(() => {
    if (typeof id === "string") dropHandOff(id);
  }, [id]);
  return given;
}

function FirstFrame() {
  const given = useHandOff();
  if (!given) return <ItemSkeleton />;
  return <FrameDrawing given={given} />;
}

/**
 * The heading the row handed over, over the loading shape: the same drawing
 * whether `ItemArrival` or the boundary's fallback draws it. Moment 9's band
 * (USE-312) crosses the three bars, never the heading.
 */
function FrameDrawing({ given }: { given: HandOff }) {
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
            <span className="loading-bar h-[10px] w-2/5 bg-sunken" />
          </span>
          <span className="loading-bar mt-[calc(32px_-_(1lh_-_10px)/2)] h-[14px] w-full bg-sunken" />
          <span className="loading-bar mt-[10px] h-[14px] w-3/5 bg-sunken" />
        </div>
      </div>
    </section>
  );
}
