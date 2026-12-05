"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import { ClockIcon, ErrorIcon, EyeOffIcon, ImageIcon, LinkIcon, NoteIcon, SpinnerIcon } from "@/components/icons";
import { itemPath, noteOpened, seenFor, takeReturnFocus, watchSeen, withSeen } from "@/lib/items/opened";
import { rowView, type ListItem } from "@/lib/items/summary";
import { relativeTime } from "@/lib/items/time";

// One row of saved items, as the home list and the search results both draw
// it, and the label above a group of rows.

/**
 * Coming back from an item puts the focus on the row that was opened, in the
 * list or in search results alike. Runs when the rows are drawn and again
 * each time home is shown after being left. It waits a moment, because the
 * router shows home again from inside the very history event that says the
 * person came back.
 */
/**
 * The rows with what the item page has since seen of them (one became ready,
 * say) laid over what they were loaded with. Only ever `owner`'s.
 */
export function useSeen<Row extends ListItem>(owner: string, rows: Row[]): Row[] {
  const seen = useSyncExternalStore(
    watchSeen,
    () => seenFor(owner),
    () => seenFor(owner),
  );
  return withSeen(rows, seen);
}

export function useReturnFocus() {
  useEffect(() => {
    const timer = setTimeout(() => {
      const path = takeReturnFocus();
      if (!path) return;
      for (const link of document.querySelectorAll("main li a")) {
        if (link.getAttribute("href") === path) (link as HTMLElement).focus({ preventScroll: true });
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);
}

const KIND_ICON = { link: LinkIcon, image: ImageIcon, note: NoteIcon } as const;

function Thumbnail({ item }: { item: ListItem }) {
  const [broken, setBroken] = useState(false);
  const Icon = KIND_ICON[item.kind];
  return (
    // Sized in px: a thumbnail does not grow with the text size.
    <span className="relative flex size-[56px] shrink-0 items-center justify-center overflow-hidden rounded-control bg-sunken text-muted">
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

/**
 * One part of the metadata line. Each part carries the " · " that comes
 * before it inside its own left padding, and the line is pulled left by the
 * same amount and clipped. So the dot of whichever part starts a line falls
 * outside the line, and no line can start or end with a separator.
 */
export function MetaPart({ className = "", children }: { className?: string; children: ReactNode }) {
  return (
    <span className={`relative flex max-w-full min-w-0 items-center gap-1.5 pl-4 ${className}`}>
      <span aria-hidden="true" className="absolute left-0 w-4 text-center text-muted">
        ·
      </span>
      {children}
    </span>
  );
}

type ItemRowProps = {
  item: ListItem;
  now: number;
  timeZone: string | undefined;
  /** In search results: why the row matched, in the app's own fixed words. Never text from the item or the query. */
  reason?: string | null;
};

// A row that is a link: filled on hover and press, and outlined just inside
// its own edges when its link has keyboard focus.
const ROW_LINK = "hover:bg-sunken active:bg-sunken has-[a:focus-visible]:outline-2 has-[a:focus-visible]:-outline-offset-2 has-[a:focus-visible]:outline-accent";

export function ItemRow({ item, now, timeZone, reason }: ItemRowProps) {
  const view = rowView(item);
  const Icon = KIND_ICON[item.kind];
  const time = item.status === "uploading" ? "" : relativeTime(item.createdAt, now, timeZone);
  // Where the row leads: the item's own page, by an id of the fixed shape and
  // nothing else from the item. An image still on its way has no page yet.
  const href = item.status === "uploading" ? null : itemPath(item.id);
  const title = (
    <>
      <span className="sr-only">{view.kindLabel}: </span>
      <bdi>{item.title}</bdi>
    </>
  );

  // Everything saved is drawn as text. Nothing from an item becomes markup,
  // a class name, a style or an address. Saved text sits in <bdi>, so the
  // direction of its letters cannot reorder the text around it.
  return (
    <li className={`relative flex min-h-16 items-center gap-3 border-b border-border px-4 py-3.5 md:px-0 ${href ? ROW_LINK : ""}`}>
      <div className="min-w-0 flex-1">
        <p className={`line-clamp-2 font-serif text-title font-medium wrap-anywhere ${view.titleMuted ? "text-muted" : ""}`}>
          {href ? (
            // The title is the link, and its hit area is stretched over the
            // whole row, above the thumbnail. Not prefetched: no item is read
            // and no picture link is signed until the row is pressed. The
            // same in the home list and in search results.
            <Link href={href} prefetch={false} onNavigate={() => noteOpened(item.id)} className="outline-none after:absolute after:inset-0 after:z-1">
              {title}
            </Link>
          ) : (
            title
          )}
        </p>
        <p className="mt-1 overflow-hidden text-meta text-muted">
          <span className="-ml-4 flex flex-wrap items-center">
            {view.status ? (
              <MetaPart className={view.status.tone === "danger" ? "text-danger" : "text-pending"}>
                {view.status.tone === "danger" ? (
                  <ErrorIcon />
                ) : (
                  <>
                    <SpinnerIcon className="animate-spin motion-reduce:hidden" />
                    <ClockIcon className="hidden motion-reduce:block" />
                  </>
                )}
                {view.status.text}
              </MetaPart>
            ) : (
              <MetaPart>
                <Icon />
                <bdi className="truncate">{view.source}</bdi>
              </MetaPart>
            )}
            {time ? (
              <MetaPart>
                <time dateTime={item.createdAt}>{time}</time>
              </MetaPart>
            ) : null}
            {item.notAnalyzed ? (
              <MetaPart>
                <EyeOffIcon />
                Not analyzed
              </MetaPart>
            ) : null}
          </span>
        </p>
        {/* Words only, after the metadata, so a screen reader reads it last. */}
        {reason ? <p className="mt-0.5 text-meta text-muted">{reason}</p> : null}
      </div>
      {item.kind === "note" ? null : <Thumbnail item={item} />}
    </li>
  );
}

export function SectionLabel({ children = "Recent" }: { children?: string }) {
  return <h2 className="mt-4 border-b border-border px-4 pb-2 text-caps font-medium tracking-[0.06em] text-muted uppercase md:px-0">{children}</h2>;
}
