"use client";

import { useState, type ReactNode } from "react";

import { ClockIcon, ErrorIcon, EyeOffIcon, ImageIcon, LinkIcon, NoteIcon, SpinnerIcon } from "@/components/icons";
import { rowView, type ListItem } from "@/lib/items/summary";
import { relativeTime } from "@/lib/items/time";

// One row of saved items, as the home list and the search results both draw
// it, and the label above a group of rows.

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
function MetaPart({ className = "", children }: { className?: string; children: ReactNode }) {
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

export function ItemRow({ item, now, timeZone, reason }: ItemRowProps) {
  const view = rowView(item);
  const Icon = KIND_ICON[item.kind];
  const time = item.status === "uploading" ? "" : relativeTime(item.createdAt, now, timeZone);

  // Everything saved is drawn as text. Nothing from an item becomes markup,
  // a class name, a style or a link. Saved text sits in <bdi>, so the
  // direction of its letters cannot reorder the text around it.
  return (
    <li className="flex min-h-16 items-center gap-3 border-b border-border px-4 py-3.5 md:px-0">
      <div className="min-w-0 flex-1">
        <p className={`line-clamp-2 font-serif text-title font-medium wrap-anywhere ${view.titleMuted ? "text-muted" : ""}`}>
          <span className="sr-only">{view.kindLabel}: </span>
          <bdi>{item.title}</bdi>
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
