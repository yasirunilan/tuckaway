"use client";

import Link from "next/link";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button } from "@/components/button";
import { CheckCircleIcon, ClockIcon, ErrorIcon, EyeOffIcon, GlobeIcon, ImageIcon, InfoIcon, LinkIcon, NoteIcon, PauseCircleIcon, SearchIcon, SpinnerIcon } from "@/components/icons";
import { canAnimate, MOTION_SAVED_MS, PICTURE_FADE } from "@/components/motion";
import {
  clearDeletedNotice,
  deletedFor,
  deletedNoticeFor,
  isItemPath,
  itemPath,
  noteOpened,
  notePictureShape,
  noticeShown,
  pictureShapeFor,
  replacementPath,
  scrolledWhenLeft,
  seenFor,
  takeReturnFocus,
  watchSeen,
  withoutDeleted,
  withSeen,
  type SeenRow,
} from "@/lib/items/opened";
import { clearSeqNow, endedSeqNow, lastSent, subscribeSpell } from "@/lib/auth/busy-spell";
import { siteCharacter } from "@/lib/items/site-tile";
import { isStored, rowView, UNREADABLE_TITLE, type ListItem } from "@/lib/items/summary";
import { midSentence, relativeTime } from "@/lib/items/time";
import { notSavedView } from "@/lib/save/not-saved";

import { ImagesPaused } from "./allowance-notice";
import { WaitingIcon } from "./budget-notice";
import { AskForItemFrame } from "./item-frame-ask";
import { HOME_HEADING, RETURN_FOCUS_FALLBACK, SwipeRow, useRowHoldsFocus } from "./row-delete";
import { ROW_SHAPE } from "./row-shape";
import { useSave } from "./save-provider";
import { shownSaveButton } from "./save-buttons";
import { focusShowsWholeRow } from "./whole-row";

export { RETURN_FOCUS_FALLBACK };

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

/** Home's heading. Hidden from view, and focused by script only, with no outline. */
export function HomeHeading() {
  return (
    <h1 {...{ [HOME_HEADING]: "" }} tabIndex={-1} className="sr-only outline-none">
      Saved items
    </h1>
  );
}

/** A kept page is hidden, not removed: only what can be seen takes the focus. */
const shown = (element: Element) => (element as HTMLElement).checkVisibility?.() ?? true;

/** The first element on screen that matches `selector`. */
const onScreen = (selector: string) => [...document.querySelectorAll(selector)].find(shown);

/** The link on home's screen to `href`: a row's for an item's address, and the top bar's or the page's for any other. */
const linkTo = (href: string) => [...document.querySelectorAll(isItemPath(href) ? "main li a" : "header a, main a")].find((link) => link.getAttribute("href") === href && shown(link));

/** Focus goes to `element`, if there is one, and the page does not move. */
function focusOn(element: Element | undefined): boolean {
  (element as HTMLElement | undefined)?.focus({ preventScroll: true });
  return element !== undefined;
}

/**
 * The control that led to `href` is gone (USE-188). A row's place goes to the
 * row that took it, else the row above, else the empty state's heading or
 * "No matches"; any other control's to home's heading. `rows` are the rows as
 * they were, the gone one included. Focus never stays on the page itself.
 */
function focusInPlaceOf(href: string, rows: readonly { id: string }[]) {
  if (isItemPath(href)) {
    const drawn = new Set([...document.querySelectorAll("main li a")].filter(shown).map((link) => link.getAttribute("href")));
    const gone = new Set(rows.filter((row) => !drawn.has(itemPath(row.id))).map((row) => row.id));
    const next = replacementPath(rows, href, gone);
    if (next && focusOn(linkTo(next))) return;
    if (focusOn(onScreen(`main [${RETURN_FOCUS_FALLBACK}]`))) return;
  }
  focusOn(onScreen(`main [${HOME_HEADING}]`));
}

/**
 * Focus on home, in the list or in search results alike (USE-188). `rows` are
 * the rows as loaded, gone ones included, so a gone row's place can be found.
 *
 * A step back through history onto home puts the focus on the control that
 * led away from it: the row that was opened, "Settings", the import row or a
 * link in the guide. It runs when the rows are drawn and again each time home
 * is shown after being left, and waits a moment, because the router shows
 * home again from inside the very history event that says the person came
 * back.
 *
 * And when home's answer, as it is shown again (USE-154), takes away the
 * control that has focus, such as a row that folds into the import row, the
 * focus moves at once, as it does when that control is gone on the way back,
 * and never falls to the page itself. `answers` counts the answers taken.
 * So does a delete that an item page left hidden finished while home is
 * shown, taking away the row that had focus (USE-201). Nothing else that
 * takes a control away moves the focus: after "Show more" goes with its last
 * page, the next Tab carries on from where it was.
 *
 * An empty library shows a skeleton until its answer is in (`skeleton`), so
 * a link in its guide is not on screen yet: focus waits on home's heading,
 * and goes to that link once the guide is back, unless the person has moved
 * it meanwhile. If the answer brings rows instead, it stays on the heading.
 * The skeleton is shorter than the guide, so the browser can't put the page
 * back where it was: it goes back there with that focus, and from there just
 * as far as keeps the link clear of the floating Save button (USE-397). With
 * the line that home was turned away above the guide, only the second
 * (USE-303). `guide` says which of the two is drawn, if any.
 *
 * Home left with a row's delete out says itself where focus goes as it is
 * shown again: to the confirmation, or to the row in the deleted one's place
 * (USE-351, `useRowHoldsFocus`).
 */
export function useReturnFocus(owner: string, rows: readonly ListItem[] = [], answers = 0, skeleton = false, guide: "alone" | "under a line" | null = null) {
  const deleted = useDeleted(owner);
  const drawn = useRef({ rows, answers, skeleton, deleted });
  // What has focus on home, outside the add sheet. Only home is on screen while this listens.
  const focused = useRef<Element | null>(null);
  // The control to go back to once the skeleton is gone.
  const awaited = useRef<string | null>(null);
  const rowHoldsFocus = useRowHoldsFocus();

  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = { rows, answers, skeleton, deleted };
    const href = awaited.current;
    if (href !== null && !skeleton) {
      awaited.current = null;
      if (document.activeElement !== onScreen(`main [${HOME_HEADING}]`)) return;
      const link = linkTo(href);
      if (!focusOn(link)) return focusInPlaceOf(href, rows);
      if (guide === null) return;
      const scrolled = guide === "alone" ? scrolledWhenLeft() : null;
      if (scrolled !== null) window.scrollTo({ top: scrolled, behavior: "instant" });
      link?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      return;
    }
    const lost = focused.current;
    if ((answers === before.answers && deleted === before.deleted) || !lost || lost.isConnected) return;
    focused.current = null;
    // Focus has moved on already, as the person pressed something.
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    // In a row, the row's link says which: its Delete may be what had focus (USE-214).
    const link = lost.closest("[data-swipe-row]")?.querySelector("a") ?? lost;
    focusInPlaceOf((link instanceof HTMLAnchorElement && link.getAttribute("href")) || "", before.rows);
  });

  useLayoutEffect(() => {
    const onFocus = (event: FocusEvent) => {
      focused.current = event.target instanceof Element && !event.target.closest("dialog") ? event.target : null;
    };
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("focusin", onFocus);
      focused.current = null;
      awaited.current = null;
    };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      const href = takeReturnFocus();
      if (!href || rowHoldsFocus() || focusOn(linkTo(href))) return;
      if (drawn.current.skeleton) {
        awaited.current = href;
        focusOn(onScreen(`main [${HOME_HEADING}]`));
        return;
      }
      focusInPlaceOf(href, drawn.current.rows);
    }, 0);
    return () => clearTimeout(timer);
  }, [rowHoldsFocus]);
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
  // Focused in the task that shows home (USE-251). Noted as focused later: a
  // state set in a layout effect would cut the change between pages short.
  useLayoutEffect(() => {
    if (mode === "focus") line.current?.focus({ preventScroll: true });
  }, [mode]);
  useEffect(() => {
    if (mode === "focus") return noticeShown(owner);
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
        <p ref={line} tabIndex={-1} data-fade-in className={`flex items-start gap-2 text-label font-medium text-foreground outline-none ${className}`}>
          <BesideLine>
            <CheckCircleIcon />
          </BesideLine>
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

/**
 * A link's site tile (USE-323; docs/DESIGN.md, A3 "Site tile"): its site's
 * first letter or digit, or a globe. It is drawn from the saved address alone,
 * so nothing is loaded for it, and it is there from the row's first paint in
 * every status. Decoration: the metadata already names the site. Its size and
 * its letter's are in px, so neither grows with the text size.
 */
function SiteTile({ site }: { site: string | null }) {
  const character = siteCharacter(site);
  return (
    <span aria-hidden="true" className="flex size-[64px] shrink-0 items-center justify-center rounded-control bg-tile text-muted">
      {character === null ? <GlobeIcon size={20} /> : <span className="font-serif text-[24px] leading-none font-medium">{character}</span>}
    </span>
  );
}

/** What stands at the end of a row: an image's picture, a link's site tile, and nothing for a note. */
function RowPicture({ item }: { item: ListItem }) {
  if (item.kind === "note") return null;
  return item.kind === "link" ? <SiteTile site={item.site} /> : <Thumbnail item={item} />;
}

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
  // Look A's moment 8 (docs/DESIGN.md, A6): a picture that arrives while its
  // box is on screen fades in over the placeholder. One the browser already
  // has when the box is drawn, as on a Back, shows at once. "waiting" hides a
  // picture not yet drawn, at once, and "arriving" shows it with the fade.
  const [arrival, setArrival] = useState<"drawn" | "waiting" | "arriving">("drawn");
  // While the image allowance is reached (USE-166), a picture's placeholder
  // reads "on hold", not "missing". The picture is still asked for, and one
  // the browser already holds is drawn over it. A row with no picture to ask
  // for keeps the image icon.
  const onHold = useContext(ImagesPaused) && item.thumbUrl !== null;
  const Icon = onHold ? PauseCircleIcon : ImageIcon;

  useEffect(() => {
    // The server-drawn picture can fail before the page's script is running,
    // for example on a quick 429 from the image route (USE-130), and then no
    // error event arrives here: without this the browser's broken-image icon
    // would show instead of the placeholder. A lazy picture not yet asked for
    // is not `complete`, and is left to its own events.
    const element = image.current;
    if (element?.complete && element.naturalWidth === 0) setFailed(failedNow);
  }, []);

  // Before the first paint of a row drawn here, so its picture is never seen
  // drawn and then hidden. Again when a failed picture is drawn for its one
  // more try (USE-226): that try arrives while its box is on screen.
  useLayoutEffect(() => {
    const element = image.current;
    if (element && !element.complete) setArrival("waiting");
  }, [broken]);

  return (
    // Sized in px: a thumbnail does not grow with the text size.
    <span className="relative flex size-[64px] shrink-0 items-center justify-center overflow-hidden rounded-control bg-sunken text-muted">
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
          onLoad={() => setArrival((now) => (now === "waiting" ? "arriving" : now))}
          onError={() => setFailed(failedNow)}
          // The `after:` layer covers a picture that failed before the
          // effect above can run, in CSS alone (USE-148): Chromium draws an
          // image's ::after only once the image has failed, so the plain
          // `sunken` box shows rather than the browser's broken-image icon
          // and border. A picture loading or loaded is drawn as before.
          className={`absolute inset-0 size-full object-cover after:absolute after:inset-0 after:bg-sunken ${PICTURE_ARRIVAL[arrival]}`}
        />
      ) : null}
    </span>
  );
}

/** How a picture is drawn as it arrives: at once, hidden until it is drawn, or fading in. */
const PICTURE_ARRIVAL = { drawn: "", waiting: "opacity-0", arriving: PICTURE_FADE } as const;

/**
 * One part of the metadata line. Each part carries the " · " that comes
 * before it inside its own left padding, and the line is pulled left by the
 * same amount and clipped. So the dot of whichever part starts a line falls
 * outside the line, and no line can start or end with a separator. Its icon
 * and dot stay on its first line when its words wrap.
 */
export function MetaPart({ icon, className = "", children }: { icon?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <span className={`relative flex max-w-full min-w-0 items-start gap-1.5 pl-4 ${className}`}>
      <span aria-hidden="true" className="absolute left-0 w-4 text-center text-muted">
        ·
      </span>
      {icon ? <BesideLine>{icon}</BesideLine> : null}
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
  /** Whether the row has just arrived at the top of home (`arrivalsOf`): it then starts on the tint. Read as the row is first drawn. */
  arrived?: boolean;
  /**
   * A tap opens the item page at once, with the heading this row carries
   * (USE-313): home and search. The share page's row doesn't.
   */
  firstFrame?: boolean;
};

/**
 * Look A's moment 6 (docs/DESIGN.md, A6): a row that has just arrived at the
 * top of home starts on `accent-tint`, which fades to nothing over 600ms
 * (`.arrive-tint` in src/app/globals.css). The fade is started from script
 * as the row is put in, once: the router keeps home, hidden, and showing it
 * again on Back restarts a fade written in CSS, but not this one. The tint
 * goes when its fade has run, or when the row is gone. Returns the row's
 * class and what to attach to it.
 */
function useArrivalTint(id: string, arrived: boolean): readonly [string, ((row: HTMLLIElement | null) => void) | undefined] {
  const [tinted, setTinted] = useState(() => arrived && canAnimate());
  const attach = useCallback(
    (row: HTMLLIElement | null) => {
      // React takes the row away and gives the same element back as it hides
      // and shows the page, and twice in Strict Mode: one fade per row.
      if (!row || TINTED_ROWS.has(row)) return;
      TINTED_ROWS.add(row);
      // An item's row drawn again, as when a search is cleared, has not just arrived.
      if (TINTED_ITEMS.has(id)) {
        setTinted(false);
        return;
      }
      TINTED_ITEMS.add(id);
      const end = () => setTinted(false);
      row.animate([{ opacity: 1, offset: 0 }], { duration: MOTION_SAVED_MS, easing: "linear", pseudoElement: "::before" }).finished.then(end, end);
    },
    [id],
  );
  return tinted ? ["arrive-tint", attach] : ["", undefined];
}

/** The rows whose tint has started, each let go with its row, and the items whose rows have had it in this visit. */
const TINTED_ROWS = new WeakSet<Element>();
const TINTED_ITEMS = new Set<string>();

/**
 * What a row's link does for the item page's first frame (USE-313), when
 * `firstFrame` is set: a touch asks for the page's empty frame, which holds
 * no item, where home provides the ask, and the tap hands the page this
 * row's heading. Without it the row only notes that it was opened, as
 * before. Any row's tap also notes the shape of the picture it shows, for
 * the picture's box on the item page (USE-338): nothing about a picture is
 * read before the tap.
 */
function useFirstFrame(item: ListItem, href: string | null, firstFrame: boolean, row: RefObject<HTMLLIElement | null>) {
  const ask = useContext(AskForItemFrame);
  return {
    onPointerDown: firstFrame && href && ask ? () => ask(href) : undefined,
    onNavigate: () => {
      const picture = row.current?.querySelector("img");
      // One not loaded, or failed, has no size, and is not noted. The item
      // page's own note is the exact shape, not this small copy's: it stays.
      if (picture && !pictureShapeFor(item.id)) notePictureShape(item.id, picture.naturalWidth, picture.naturalHeight);
      noteOpened(item.id, firstFrame ? item : undefined);
    },
  };
}

// The row's own layout, but for how its parts line up: a row that isn't
// saved lines them up at the top (USE-172). A row that is a link is filled
// on hover and press, outlined just inside its own edges when its link has
// keyboard focus, and has its Delete after everything else in it
// (`SwipeRow`, USE-214).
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

export function ItemRow({ item, now, timeZone, reason, arrived = false, firstFrame = false }: ItemRowProps) {
  const imagesPaused = useContext(ImagesPaused);
  const [tintClass, tintRow] = useArrivalTint(item.id, arrived);
  const row = useRef<HTMLLIElement>(null);
  // The row itself, for "Try again" and "Discard" (USE-172), and for its arrival tint (look A's moment 6).
  const rowRef = useCallback(
    (element: HTMLLIElement | null) => {
      row.current = element;
      tintRow?.(element);
    },
    [tintRow],
  );
  const link = useRef<HTMLAnchorElement>(null);
  // The link that takes the focus from the row once it is saved (USE-172), and
  // whose focus shows the whole row (whole-row.ts).
  const linkRef = useCallback((element: HTMLAnchorElement | null) => {
    link.current = element;
    const forget = focusShowsWholeRow(element);
    return () => {
      link.current = null;
      forget?.();
    };
  }, []);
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
  const opens = useFirstFrame(item, href, firstFrame, row);
  // Its text is called, not drawn as its own component: a row that turns
  // "can't be shown" by itself keeps its `li` and its link, and so focus (USE-336).
  if (item.unreadable) {
    // Its own page even while it uploads, as this row has always had.
    const page = itemPath(item.id);
    return (
      <SwipeRow item={item} link={page !== null} className={`${ROW_SHAPE} items-center ${tintClass}`} attach={tintRow}>
        {unreadableText({ item, page, now, timeZone, opens })}
        {/* An image's placeholder, never the picture, and a link's globe, never its site's letter. */}
        <RowPicture item={{ ...item, thumbUrl: null, site: null }} />
      </SwipeRow>
    );
  }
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
    <SwipeRow
      item={item}
      link={href !== null}
      // The grid's rows are for a very narrow row alone, which is a grid (src/app/globals.css): the picture's is then no taller than the picture.
      className={`${ROW_SHAPE} ${tone === "not_saved" ? "grid-rows-[auto_1fr] items-start" : "items-center"} ${ROW_FOCUS} ${tintClass}`}
      attach={rowRef}
      tabIndex={stored && !hasFocus ? undefined : -1}
      onFocus={(event) => {
        if (event.target === event.currentTarget) setHasFocus(true);
      }}
      onBlur={(event) => {
        if (event.target === event.currentTarget) setHasFocus(false);
      }}
    >
      {tone === "not_saved" ? (
        <NotSaved item={item} now={now} timeZone={timeZone} row={row} />
      ) : (
        <div className="min-w-0 flex-1">
          <p className={`${href ? "" : "line-clamp-2 "}font-serif text-title font-medium wrap-anywhere ${view.titleMuted ? "text-muted" : ""}`}>
            {href ? (
              // The title is the link, and its hit area is stretched over the
              // whole row, above the thumbnail. Not prefetched: no item is read
              // until the row is tapped. A touch asks only for the item page's
              // empty frame, which holds no item (USE-313). The same in the
              // home list and in search results. The link itself is cut at two
              // lines, so that its box holds only the lines shown
              // (whole-row.ts).
              <Link ref={linkRef} href={href} prefetch={false} {...opens} className="line-clamp-2 outline-none after:absolute after:inset-0 after:z-1">
                {title}
              </Link>
            ) : (
              title
            )}
          </p>
          <p className="mt-1 overflow-hidden text-meta text-muted">
            <span className="-ml-4 flex flex-wrap items-center">
              <MetaPart icon={<Icon />}>
                <bdi className="truncate">{view.source}</bdi>
              </MetaPart>
              {tone === "saving" ? (
                // No time: nothing is saved yet.
                <MetaPart icon={<SavingIcon />} className="text-pending">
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
                <MetaPart icon={imageHeld ? <ClockIcon /> : <WaitingIcon />} className="text-pending">
                  {view.status?.text}
                </MetaPart>
              ) : null}
              {tone === "calm" ? (
                <MetaPart icon={<InfoIcon />}>{view.status?.text}</MetaPart>
              ) : null}
              {item.notAnalyzed ? (
                <MetaPart icon={<EyeOffIcon />}>Not analyzed</MetaPart>
              ) : null}
            </span>
          </p>
          {/* After the metadata, so a screen reader reads it last. The same
              magnifier for every reason, only for the eye (USE-317): centred on
              the first line at any text size, and the words wrap beside it. It
              is placed, not a flex item, so the line stays one paragraph to a
              screen reader. */}
          {reason ? (
            <p className="relative mt-1 pl-[calc(16px_+_0.375rem)] text-meta wrap-anywhere text-muted">
              <BesideLine className="absolute top-0 left-0">
                <SearchIcon />
              </BesideLine>
              {reason}
            </p>
          ) : null}
        </div>
      )}
      <RowPicture item={item} />
    </SwipeRow>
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
      {/* Fades in as the row turns, as a message does; the title doesn't (look A's moment 14). */}
      <div data-fade-in>
        <p className={`mt-1 flex items-start gap-1.5 text-meta font-medium ${why.icon === "error" ? "text-danger" : "text-foreground"}`}>
          <BesideLine>
            {why.icon === "error" ? <ErrorIcon /> : why.icon === "pause" ? <PauseCircleIcon className="text-pending" /> : why.icon === "clock" ? <ClockIcon className="text-pending" /> : <InfoIcon />}
          </BesideLine>
          <span>Not saved</span>
        </p>
        <p className="mt-0.5 text-meta text-foreground">{why.reason}</p>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
          {why.retry ? (
            <Button variant="outlined" onClick={tryAgain} aria-describedby={titleId} className="min-h-12! w-auto! text-label!">
              Try again
            </Button>
          ) : null}
          <Button variant="text" onClick={discard} aria-describedby={titleId}>
            Discard
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * The row of an item whose saved content can't be read (USE-136,
 * docs/DESIGN.md "This item can't be read (USE-136)"): the fixed words in
 * place of the title, then its kind and when it was saved. Fixed words only,
 * and nothing saved: no site, no picture, no status words, and in search
 * results no reason line. It stays a link to the item page, where "Delete
 * item" is, and it has the Delete every row has (USE-214).
 *
 * The words are the app's, so they are in the app's sans and never in the
 * serif of saved titles, where they could pass for a title someone saved.
 * They are never cut: at large text sizes they wrap whole and the row grows.
 *
 * Its elements are the other rows' in the same places (the `li`, then the
 * text's `div`, its `p` and the link). `ItemRow` draws its row, a `SwipeRow`
 * with its Delete (USE-214), with the arrival tint from `ItemRow`'s own
 * `useArrivalTint`, and calls this for its text as a plain function, which
 * uses no hooks, with what its link does for the first frame from
 * `ItemRow`'s own `useFirstFrame`.
 */
function unreadableText({ item, page, now, timeZone, opens }: Pick<ItemRowProps, "item" | "now" | "timeZone"> & { page: string | null; opens: ReturnType<typeof useFirstFrame> }) {
  const Icon = KIND_ICON[item.kind];
  const kindLabel = rowView(item).kindLabel;
  const time = relativeTime(item.createdAt, now, timeZone);
  const title = (
    <>
      <span className="sr-only">{kindLabel}: </span>
      {UNREADABLE_TITLE}
    </>
  );
  return (
    <div className="min-w-0 flex-1">
      <p className="text-body-sm font-medium text-muted">
        {page ? (
          <Link ref={focusShowsWholeRow} href={page} prefetch={false} {...opens} className="outline-none after:absolute after:inset-0 after:z-1">
            {title}
          </Link>
        ) : (
          title
        )}
      </p>
      <p className="mt-1 overflow-hidden text-meta text-muted">
        <span className="-ml-4 flex flex-wrap items-center">
          <MetaPart icon={<Icon />}>{kindLabel}</MetaPart>
          {time ? (
            <MetaPart>
              <time dateTime={item.createdAt}>{time}</time>
            </MetaPart>
          ) : null}
        </span>
      </p>
    </div>
  );
}

export function SectionLabel({ children = "Recent" }: { children?: string }) {
  return <h2 className="mt-4 px-4 pb-2 text-label font-medium text-muted md:px-3">{children}</h2>;
}
