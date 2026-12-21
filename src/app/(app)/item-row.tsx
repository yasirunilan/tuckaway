"use client";

import Link from "next/link";
import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { CheckCircleIcon, ClockIcon, EyeOffIcon, ImageIcon, InfoIcon, LinkIcon, NoteIcon, PauseCircleIcon } from "@/components/icons";
import {
  clearDeletedNotice,
  deletedFor,
  deletedNoticeFor,
  itemPath,
  noteOpened,
  noticeShown,
  replacementPath,
  seenFor,
  takeReturnFocus,
  watchSeen,
  withoutDeleted,
  withSeen,
  type SeenRow,
} from "@/lib/items/opened";
import { clearSeqNow, endedSeqNow, lastSent, subscribeSpell } from "@/lib/auth/busy-spell";
import { rowView, UNREADABLE_TITLE, type ListItem } from "@/lib/items/summary";
import { midSentence, relativeTime } from "@/lib/items/time";

import { ImagesPaused } from "./allowance-notice";
import { WaitingIcon } from "./budget-notice";

// One row of saved items, as the home list and the search results both draw
// it, and the label above a group of rows.

/** The ids of `owner`'s items deleted in this visit. */
export function useDeleted(owner: string): ReadonlySet<string> {
  return useSyncExternalStore(
    watchSeen,
    () => deletedFor(owner),
    () => deletedFor(owner),
  );
}

/**
 * The rows with what the item page has since seen of them (one became ready,
 * say) laid over what they were loaded with, and without those it deleted.
 * Only ever `owner`'s. `older`: what was seen of a row before the server sent
 * it again, which is not laid over it.
 */
export function useSeen<Row extends ListItem>(owner: string, rows: Row[], older?: ReadonlyMap<string, SeenRow>): Row[] {
  const seen = useSyncExternalStore(
    watchSeen,
    () => seenFor(owner),
    () => seenFor(owner),
  );
  const deleted = useDeleted(owner);
  return withoutDeleted(withSeen(rows, seen, older), deleted);
}

/** Marks what takes the focus when a deleted row leaves nothing to focus: the empty state's heading or "No matches". */
export const RETURN_FOCUS_FALLBACK = "data-return-focus";

/**
 * Coming back from an item puts the focus on the row that was opened, in the
 * list or in search results alike. Runs when the rows are drawn and again
 * each time home is shown after being left. It waits a moment, because the
 * router shows home again from inside the very history event that says the
 * person came back.
 *
 * When the item was deleted its row is gone, and focus goes to the row that
 * took its place, else the row above, else the fallback. `rows` are the rows
 * as loaded, deleted ones included, so the place can still be found.
 */
export function useReturnFocus(owner?: string, rows: readonly ListItem[] = []) {
  const latest = useRef({ owner, rows });
  useEffect(() => {
    latest.current = { owner, rows };
  });
  useEffect(() => {
    const timer = setTimeout(() => {
      const path = takeReturnFocus();
      if (!path) return;
      // A kept page is hidden, not removed: only what can be seen is focused.
      const shown = (element: Element) => (element as HTMLElement).checkVisibility?.() ?? true;
      const focusRow = (href: string) => {
        const link = [...document.querySelectorAll("main li a")].find((element) => element.getAttribute("href") === href && shown(element));
        (link as HTMLElement | undefined)?.focus({ preventScroll: true });
        return link !== undefined;
      };
      if (focusRow(path)) return;
      const { owner: who, rows: before } = latest.current;
      if (!who || !deletedFor(who).has(path.slice(path.lastIndexOf("/") + 1))) return;
      const next = replacementPath(before, path, deletedFor(who));
      if (next && focusRow(next)) return;
      const fallback = [...document.querySelectorAll(`main [${RETURN_FOCUS_FALLBACK}]`)].find(shown);
      (fallback as HTMLElement | undefined)?.focus({ preventScroll: true });
    }, 0);
    return () => clearTimeout(timer);
  }, []);
}

/**
 * Leaving home takes "Item deleted." away. For the component that stays
 * mounted for as long as home is shown, whatever it draws: a layout effect's
 * cleanup runs when the router hides home, not when the list inside swaps
 * for the empty state.
 */
export function useClearDeletedOnLeave() {
  useLayoutEffect(() => () => clearDeletedNotice(), []);
}

/**
 * "Item deleted.", under the search box or at the top of the empty state,
 * after the item page deleted an item. Not a toast: it stays until the owner
 * types a search, saves, asks for more, or leaves home. Read out once from a
 * polite status region when the owner came back through history (focus then
 * goes to a row); focused instead when home was opened in the item's place,
 * so it is heard once either way. Fixed words only.
 */
export function DeletedLine({ owner, className }: { owner: string; className: string }) {
  // The same on the server, where nothing is ever noted: only the item page,
  // in the browser, notes a delete.
  const notice = useSyncExternalStore(
    watchSeen,
    () => deletedNoticeFor(owner),
    () => deletedNoticeFor(owner),
  );
  const line = useRef<HTMLParagraphElement>(null);

  // Not cleared when this unmounts: deleting the last item swaps the list for
  // the empty state as home is shown again, and the line must survive that.
  // Leaving home clears it (`useClearDeletedOnLeave`).

  const mode = notice?.mode ?? null;
  useEffect(() => {
    if (mode === "focus") {
      line.current?.focus({ preventScroll: true });
      noticeShown(owner);
      return;
    }
    if (mode !== "announce") return;
    // Filled a moment after the region is in the page, so it is read out.
    const timer = setTimeout(() => noticeShown(owner), 100);
    return () => clearTimeout(timer);
  }, [mode, owner]);

  return (
    <>
      <p role="status" className="sr-only">
        {mode === "announced" ? "Item deleted." : ""}
      </p>
      {notice ? (
        <p ref={line} tabIndex={-1} className={`flex items-start gap-2 text-label font-medium text-foreground outline-none ${className}`}>
          <CheckCircleIcon className="mt-0.5" />
          <span>Item deleted.</span>
        </p>
      ) : null}
    </>
  );
}

const KIND_ICON = { link: LinkIcon, image: ImageIcon, note: NoteIcon } as const;

/**
 * A thumbnail that failed (USE-226): `at`, the requests sent before it
 * failed; `tried`, whether that was its one more try.
 */
type Failed = { at: number; tried: boolean };
const failedNow = (was: Failed | null): Failed => ({ at: lastSent(), tried: was !== null });
// A thumbnail that hasn't failed doesn't listen, so an answer redraws only the failed ones.
const none = () => 0;
const notListening = () => () => {};

function Thumbnail({ item }: { item: ListItem }) {
  const [failed, setFailed] = useState<Failed | null>(null);
  // A failed picture doesn't say why, so each one tries once more at the
  // first answer that isn't busy to a request sent after it failed, still
  // lazily, and never on a timer (docs/DESIGN.md "Tuckaway is busy in the
  // other places", section 4). One that fails that try too waits until a
  // later request is answered busy and a request after that isn't, so
  // nothing loops.
  const passed = useSyncExternalStore(failed ? subscribeSpell : notListening, failed === null ? none : failed.tried ? endedSeqNow : clearSeqNow, none);
  const broken = failed !== null && passed <= failed.at;
  const image = useRef<HTMLImageElement>(null);
  // While the image allowance is reached (USE-166), a picture's placeholder
  // reads "on hold", not "missing". The picture is still asked for, and one
  // the browser already holds is drawn over it. A row with no picture to ask
  // for keeps its kind's icon.
  const onHold = useContext(ImagesPaused) && item.kind === "image" && item.thumbUrl !== null;
  const Icon = onHold ? PauseCircleIcon : KIND_ICON[item.kind];

  useEffect(() => {
    // The server-drawn picture can fail before the page's script is running,
    // for example on a quick 429 from the image route (USE-130), and then no
    // error event arrives here: without this the browser's broken-image icon
    // would show instead of the placeholder. A lazy picture not yet asked for
    // is not `complete`, and is left to its own events.
    const element = image.current;
    if (element?.complete && element.naturalWidth === 0) setFailed(failedNow);
  }, []);

  return (
    // Sized in px: a thumbnail does not grow with the text size.
    <span className="relative flex size-[56px] shrink-0 items-center justify-center overflow-hidden rounded-control bg-sunken text-muted">
      <Icon size={20} />
      {item.thumbUrl && !broken ? (
        // Not next/image: that would pull a private picture through the app
        // server's image cache. The address is the item's own image route in
        // this app (USE-130), or a preview made on this device.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={image}
          src={item.thumbUrl}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(failedNow)}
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
 * outside the line, and no line can start or end with a separator. `top`:
 * its icon and dot sit on its first line when its words wrap.
 */
export function MetaPart({ className = "", top = false, children }: { className?: string; top?: boolean; children: ReactNode }) {
  return (
    <span className={`relative flex max-w-full min-w-0 ${top ? "items-start" : "items-center"} gap-1.5 pl-4 ${className}`}>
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
  const imagesPaused = useContext(ImagesPaused);
  if (item.unreadable) return <UnreadableRow item={item} now={now} timeZone={timeZone} />;
  const view = rowView(item);
  const Icon = KIND_ICON[item.kind];
  const time = item.status === "uploading" ? "" : relativeTime(item.createdAt, now, timeZone);
  // Where the row leads: the item's own page, by an id of the fixed shape and
  // nothing else from the item. An image still on its way has no page yet.
  const href = item.status === "uploading" ? null : itemPath(item.id);
  // A waiting image is not read while the image allowance is reached
  // (USE-166): the still clock, as under the AI's pauses. Links and notes are
  // still read, and keep the spinner.
  const imageHeld = imagesPaused && item.kind === "image" && item.status === "pending";
  // A waiting item's status takes the source's place. A failed item is saved
  // (USE-207): its line is a saved item's, then a quiet note, never in red.
  const waiting = view.status?.tone === "pending" ? view.status.text : null;
  const failed = view.status?.tone === "calm" ? view.status.text : null;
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
    <li className={`relative flex min-h-16 items-center gap-3 border-b border-border px-4 py-3.5 md:px-3 ${href ? ROW_LINK : ""}`}>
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
            {waiting ? (
              <MetaPart className="text-pending">
                {imageHeld ? <ClockIcon /> : <WaitingIcon />}
                {waiting}
              </MetaPart>
            ) : (
              <MetaPart>
                <Icon />
                <bdi className="truncate">{view.source}</bdi>
              </MetaPart>
            )}
            {failed ? (
              <MetaPart>
                {/* One run of words, so it wraps inside its own part. Only the time is in the time element. */}
                <span>
                  Saved
                  {time ? (
                    <>
                      {" "}
                      <time dateTime={item.createdAt}>{midSentence(time)}</time>
                    </>
                  ) : null}
                </span>
              </MetaPart>
            ) : time ? (
              <MetaPart>
                <time dateTime={item.createdAt}>{time}</time>
              </MetaPart>
            ) : null}
            {failed ? (
              <MetaPart top>
                <InfoIcon className="mt-px" />
                <span>{failed}</span>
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

/**
 * The row of an item whose saved content can't be read (USE-136,
 * docs/DESIGN.md "This item can't be read (USE-136)"): the fixed words in
 * place of the title, then its kind and when it was saved. Fixed words only,
 * and nothing saved: no site, no picture, no status words, and in search
 * results no reason line. It stays a link to the item page, where Delete is.
 *
 * The words are the app's, so they are in the app's sans and never in the
 * serif of saved titles, where they could pass for a title someone saved.
 * They are never cut: at large text sizes they wrap whole and the row grows.
 */
function UnreadableRow({ item, now, timeZone }: Pick<ItemRowProps, "item" | "now" | "timeZone">) {
  const Icon = KIND_ICON[item.kind];
  const kindLabel = rowView(item).kindLabel;
  const time = relativeTime(item.createdAt, now, timeZone);
  const href = itemPath(item.id);
  const title = (
    <>
      <span className="sr-only">{kindLabel}: </span>
      {UNREADABLE_TITLE}
    </>
  );
  return (
    <li className={`relative flex min-h-16 items-center gap-3 border-b border-border px-4 py-3.5 md:px-3 ${href ? ROW_LINK : ""}`}>
      <div className="min-w-0 flex-1">
        <p className="text-body-sm font-medium text-muted">
          {href ? (
            <Link href={href} prefetch={false} onNavigate={() => noteOpened(item.id)} className="outline-none after:absolute after:inset-0 after:z-1">
              {title}
            </Link>
          ) : (
            title
          )}
        </p>
        <p className="mt-1 overflow-hidden text-meta text-muted">
          <span className="-ml-4 flex flex-wrap items-center">
            <MetaPart>
              <Icon />
              {kindLabel}
            </MetaPart>
            {time ? (
              <MetaPart>
                <time dateTime={item.createdAt}>{time}</time>
              </MetaPart>
            ) : null}
          </span>
        </p>
      </div>
      {/* The kind's placeholder, never the picture. */}
      {item.kind === "note" ? null : <Thumbnail item={{ ...item, thumbUrl: null }} />}
    </li>
  );
}

export function SectionLabel({ children = "Recent" }: { children?: string }) {
  return <h2 className="mt-4 border-b border-border px-4 pb-2 text-caps font-medium tracking-[0.06em] text-muted uppercase md:px-3">{children}</h2>;
}
