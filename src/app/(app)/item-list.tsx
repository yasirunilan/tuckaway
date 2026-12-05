"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";

import { Button } from "@/components/button";
import { ClockIcon, ErrorIcon, EyeOffIcon, ImageIcon, LinkIcon, NoteIcon, PadlockIcon, SpinnerIcon } from "@/components/icons";
import { fetchMore } from "@/lib/items/client";
import { rowView, type ItemsPage, type ListItem } from "@/lib/items/summary";
import { relativeTime } from "@/lib/items/time";

import { useSave } from "./save-provider";

const STORAGE_BASE = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const KIND_ICON = { link: LinkIcon, image: ImageIcon, note: NoteIcon } as const;

// The times on screen are refreshed twice a minute. The first render in the
// browser repeats the server's clock and time zone, so the two agree, and the
// device's own take over straight after.
const TICK_MS = 30_000;
function everyTick(onTick: () => void) {
  const timer = setInterval(onTick, TICK_MS);
  return () => clearInterval(timer);
}
const never = () => () => {};

function useClock(serverNow: number): { now: number; timeZone: string | undefined } {
  const now = useSyncExternalStore(
    everyTick,
    () => Math.floor(Date.now() / TICK_MS) * TICK_MS,
    () => serverNow,
  );
  const inBrowser = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  return { now, timeZone: inBrowser ? undefined : "UTC" };
}

function Thumbnail({ item }: { item: ListItem }) {
  const [broken, setBroken] = useState(false);
  const Icon = KIND_ICON[item.kind];
  return (
    <span className="relative flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-control bg-sunken text-muted">
      <Icon size={20} />
      {item.thumbUrl && !broken ? (
        // Not next/image: that would pull a private, signed image through the
        // app server's image cache. The address is a signed link to this
        // app's own storage, or a preview made on this device.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={item.thumbUrl}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : null}
    </span>
  );
}

function ItemRow({ item, now, timeZone }: { item: ListItem; now: number; timeZone: string | undefined }) {
  const view = rowView(item);
  const Icon = KIND_ICON[item.kind];
  const time = item.status === "uploading" ? "" : relativeTime(item.createdAt, now, timeZone);
  const separator = <span aria-hidden="true">·</span>;

  // Everything saved is drawn as text. Nothing from an item becomes markup,
  // a class name, a style or a link.
  return (
    <li className="flex min-h-16 items-center gap-3 border-b border-border px-4 py-3.5 md:px-0">
      <div className="min-w-0 flex-1">
        <p className={`line-clamp-2 font-serif text-title font-medium wrap-anywhere ${view.titleMuted ? "text-muted" : ""}`}>
          <span className="sr-only">{view.kindLabel}: </span>
          {item.title}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-meta text-muted">
          {view.status ? (
            <span className={`flex items-center gap-1.5 ${view.status.tone === "danger" ? "text-danger" : "text-pending"}`}>
              {view.status.tone === "danger" ? (
                <ErrorIcon />
              ) : (
                <>
                  <SpinnerIcon className="animate-spin motion-reduce:hidden" />
                  <ClockIcon className="hidden motion-reduce:block" />
                </>
              )}
              {view.status.text}
            </span>
          ) : (
            <span className="flex min-w-0 items-center gap-1.5">
              <Icon />
              <span className="truncate">{view.source}</span>
            </span>
          )}
          {time ? (
            <>
              {separator}
              <time dateTime={item.createdAt}>{time}</time>
            </>
          ) : null}
          {item.notAnalyzed ? (
            <>
              {separator}
              <span className="flex items-center gap-1.5">
                <EyeOffIcon />
                Not analyzed
              </span>
            </>
          ) : null}
        </p>
      </div>
      {item.kind === "note" ? null : <Thumbnail item={item} />}
    </li>
  );
}

function EmptyState() {
  return (
    <section className="px-6 pt-[120px] md:px-0">
      <h2 className="font-serif text-heading font-medium">Nothing saved yet</h2>
      <p className="mt-3 text-body-sm text-muted">
        <span className="md:hidden">Tap Save</span>
        <span className="hidden md:inline">Use Save</span> to keep a link, a note or an image. It will be here when you need it.
      </p>
      <p className="mt-6 flex items-start gap-2 text-meta text-muted">
        <PadlockIcon className="mt-px" />
        <span>Only you can see what you save.</span>
      </p>
    </section>
  );
}

export function SectionLabel() {
  return <h2 className="mt-4 border-b border-border px-4 pb-2 text-caps font-medium tracking-[0.06em] text-muted uppercase md:px-0">Recent</h2>;
}

/** The home list: what was saved in this visit, then what the server sent, newest first. */
export function ItemList({ initial, serverNow }: { initial: ItemsPage; serverNow: number }) {
  const { added } = useSave();
  const { now, timeZone } = useClock(serverNow);
  const [loaded, setLoaded] = useState(initial.items);
  const [nextCursor, setNextCursor] = useState(initial.nextCursor);
  const [more, setMore] = useState<"idle" | "loading" | "failed">("idle");

  // An item saved here can also arrive from the server; it is shown once.
  const loadedIds = new Set(loaded.map((item) => item.id));
  const items = [...added.filter((item) => !loadedIds.has(item.id)), ...loaded];

  async function showMore() {
    if (!nextCursor || more === "loading") return;
    setMore("loading");
    const page = await fetchMore((input, init) => fetch(input, init), nextCursor, STORAGE_BASE);
    if (!page) {
      setMore("failed");
      return;
    }
    setLoaded((current) => {
      const seen = new Set(current.map((item) => item.id));
      return [...current, ...page.items.filter((item) => !seen.has(item.id))];
    });
    setNextCursor(page.nextCursor);
    setMore("idle");
  }

  if (items.length === 0) return <EmptyState />;

  return (
    // The bottom space keeps the floating Save button off the last row.
    <section className="pb-24 md:pb-10">
      <SectionLabel />
      <ul>
        {items.map((item) => (
          <ItemRow key={item.id} item={item} now={now} timeZone={timeZone} />
        ))}
      </ul>
      {nextCursor ? (
        <div className="px-4 pt-4 md:px-0">
          {/* Always present, so a screen reader announces the failure when it appears. */}
          <div role="alert" className="mb-3 empty:hidden">
            {more === "failed" ? (
              <p className="flex items-center gap-2 text-label text-danger">
                <ErrorIcon />
                <span>Couldn&apos;t load more.</span>
              </p>
            ) : null}
          </div>
          {/* A button, never loading on scroll: the page does not move on its own. */}
          <Button variant="outlined" onClick={showMore} disabled={more === "loading"}>
            {more === "loading" ? "Loading…" : more === "failed" ? "Try again" : "Show more"}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** Shown in place of the list when the first page could not be read. */
export function LoadError() {
  const router = useRouter();
  return (
    <section className="px-6 pt-[120px] md:px-0" role="alert">
      <h2 className="font-serif text-heading font-medium">Couldn&apos;t load your items</h2>
      <p className="mt-3 text-body-sm text-muted">Check your connection and try again.</p>
      <Button variant="outlined" onClick={() => router.refresh()} className="mt-6">
        Try again
      </Button>
    </section>
  );
}
