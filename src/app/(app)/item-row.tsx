"use client";

import Link from "next/link";
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";

import { Button } from "@/components/button";
import { CheckCircleIcon, ClockIcon, ErrorIcon, EyeOffIcon, ImageIcon, InfoIcon, LinkIcon, NoteIcon, PauseCircleIcon, SpinnerIcon } from "@/components/icons";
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
import { isStored, rowView, UNREADABLE_TITLE, type ListItem } from "@/lib/items/summary";
import { midSentence, relativeTime } from "@/lib/items/time";
import { notSavedView } from "@/lib/save/not-saved";

import { ImagesPaused } from "./allowance-notice";
import { WaitingIcon } from "./budget-notice";
import { useSave } from "./save-provider";
import { shownSaveButton } from "./save-buttons";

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

function Thumbnail({ item }: { item: ListItem }) {
  const [broken, setBroken] = useState(false);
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
    if (element?.complete && element.naturalWidth === 0) setBroken(true);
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

// A row that is focused itself, which only "Try again" does (USE-172).
const ROW_FOCUS = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent";

/** "Saving…"'s spinner. A reading pause doesn't hold a save, so it is never the pause's still clock; with reduced motion, the clock, as for every spinner. */
function SavingIcon() {
  return (
    <>
      <SpinnerIcon className="animate-spin motion-reduce:hidden" />
      <ClockIcon className="hidden motion-reduce:block" />
    </>
  );
}

export function ItemRow({ item, now, timeZone, reason }: ItemRowProps) {
  const imagesPaused = useContext(ImagesPaused);
  const row = useRef<HTMLLIElement>(null);
  const link = useRef<HTMLAnchorElement>(null);
  // While the row itself has focus it stays focusable, so the moment it is
  // saved doesn't drop the focus before it can move to the link.
  const [hasFocus, setHasFocus] = useState(false);
  const stored = isStored(item.status);
  // Where the row leads: the item's own page, by an id of the fixed shape and
  // nothing else from the item. A row the server hasn't stored has no page yet.
  const href = stored ? itemPath(item.id) : null;
  // "Try again" puts focus on the row; once it is saved, the focus that is
  // still there moves to its link (USE-172).
  useLayoutEffect(() => {
    if (href && row.current !== null && document.activeElement === row.current) link.current?.focus();
  }, [href]);
  if (item.unreadable) return <UnreadableRow item={item} now={now} timeZone={timeZone} />;
  const view = rowView(item);
  const Icon = KIND_ICON[item.kind];
  const time = stored ? relativeTime(item.createdAt, now, timeZone) : "";
  // A waiting image is not read while the image allowance is reached
  // (USE-166): the still clock, as under the AI's pauses. Links and notes are
  // still read, and keep the spinner.
  const imageHeld = imagesPaused && item.kind === "image" && item.status === "pending";
  const tone = view.status?.tone ?? null;
  // Saved and still read, or saved and couldn't be read: the line of a saved
  // item, "Saved" and when, then the state (USE-172's R1, USE-207).
  const saidSaved = tone === "pending" || tone === "calm";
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
    <li
      ref={row}
      tabIndex={stored && !hasFocus ? undefined : -1}
      onFocus={(event) => {
        if (event.target === event.currentTarget) setHasFocus(true);
      }}
      onBlur={(event) => {
        if (event.target === event.currentTarget) setHasFocus(false);
      }}
      className={`relative flex min-h-16 gap-3 border-b border-border px-4 py-3.5 md:px-3 ${tone === "not_saved" ? "items-start" : "items-center"} ${ROW_FOCUS} ${href ? ROW_LINK : ""}`}
    >
      {tone === "not_saved" ? (
        <NotSaved item={item} now={now} timeZone={timeZone} row={row} />
      ) : (
        <div className="min-w-0 flex-1">
          <p className={`line-clamp-2 font-serif text-title font-medium wrap-anywhere ${view.titleMuted ? "text-muted" : ""}`}>
            {href ? (
              // The title is the link, and its hit area is stretched over the
              // whole row, above the thumbnail. Not prefetched: no item is read
              // and no picture link is signed until the row is pressed. The
              // same in the home list and in search results.
              <Link ref={link} href={href} prefetch={false} onNavigate={() => noteOpened(item.id)} className="outline-none after:absolute after:inset-0 after:z-1">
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
                <bdi className="truncate">{view.source}</bdi>
              </MetaPart>
              {tone === "saving" ? (
                // No time: nothing is saved yet.
                <MetaPart className="text-pending">
                  <SavingIcon />
                  {view.status?.text}
                </MetaPart>
              ) : saidSaved ? (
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
              {tone === "pending" ? (
                <MetaPart className="text-pending">
                  {imageHeld ? <ClockIcon /> : <WaitingIcon />}
                  {view.status?.text}
                </MetaPart>
              ) : null}
              {tone === "calm" ? (
                <MetaPart top>
                  <InfoIcon className="mt-px" />
                  <span>{view.status?.text}</span>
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
      )}
      {item.kind === "note" ? null : <Thumbnail item={item} />}
    </li>
  );
}

/**
 * Where focus goes when a row that isn't saved is discarded: the next row's
 * link, else the previous row's, else the Save button on screen. A row with
 * no link, saving or not saved, takes it itself.
 */
function focusAfterDiscard(row: HTMLLIElement | null): HTMLElement | undefined {
  const takes = (element: Element | null | undefined) =>
    element instanceof HTMLElement ? (element.querySelector<HTMLElement>("a[href]") ?? (element.hasAttribute("tabindex") ? element : null)) : null;
  return takes(row?.nextElementSibling) ?? takes(row?.previousElementSibling) ?? shownSaveButton();
}

/**
 * The inside of a row whose save failed (USE-172, N2): what is known of it,
 * "Not saved" and why, "Try again" where another try could work, and
 * "Discard". Not a link: nothing was saved. The reason is fixed words, or a
 * limit's words with the reply's numbers and time. Neither button is ever
 * busy: "Try again" turns the row back to "Saving…" at once, and "Discard"
 * removes it.
 */
function NotSaved({ item, now, timeZone, row }: Pick<ItemRowProps, "item" | "now" | "timeZone"> & { row: RefObject<HTMLLIElement | null> }) {
  const { state, dispatch, previews, send } = useSave();
  const titleId = useId();
  const attempt = state.attempts.get(item.id);
  if (!attempt || attempt.error === null) return <div className="min-w-0 flex-1" />;
  const { error, sending, draft } = attempt;
  const why = notSavedView(error, now, { timeZone });

  function tryAgain() {
    if (state.stale) return;
    // Focus waits on the row while it saves again, with "Saving…" said.
    row.current?.focus();
    dispatch({ type: "retry", id: item.id });
    // The same save, with the same id: it can only ever save once.
    send(item.id, sending, state.owner);
  }

  function discard() {
    const next = focusAfterDiscard(row.current);
    dispatch({ type: "discard", id: item.id });
    // Nothing was saved, so nothing is deleted: only what this page held goes.
    if (draft.image) previews.release(draft.image.previewUrl);
    next?.focus();
  }

  return (
    <div className="min-w-0 flex-1">
      <p id={titleId} className="line-clamp-2 font-serif text-title font-medium wrap-anywhere text-muted">
        <span className="sr-only">{rowView(item).kindLabel}: </span>
        <bdi>{item.title}</bdi>
      </p>
      <p className={`mt-1 flex items-center gap-1.5 text-meta font-medium ${why.icon === "error" ? "text-danger" : "text-foreground"}`}>
        {why.icon === "error" ? <ErrorIcon /> : why.icon === "pause" ? <PauseCircleIcon className="text-pending" /> : <InfoIcon />}
        Not saved
      </p>
      <p className="mt-0.5 text-meta text-foreground">{why.reason}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {why.retry ? (
          <Button variant="outlined" onClick={tryAgain} aria-describedby={titleId} className="min-h-11! w-auto! text-label!">
            Try again
          </Button>
        ) : null}
        <Button variant="text" onClick={discard} aria-describedby={titleId}>
          Discard
        </Button>
      </div>
    </div>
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
