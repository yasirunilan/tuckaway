"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type LiHTMLAttributes, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { TrashIcon } from "@/components/icons";
import { deletedFor, deletedNoticeFor, itemPath, noteDeleted, replacementPath } from "@/lib/items/opened";
import { NAME_HAS_TITLE, rowTitle, sheetItemOf, type SheetItem } from "@/lib/items/row-delete";
import { endTouch, goesSideways, moveTouch, revealOf, SETTLE_MS, startTouch, type Direction, type Point, type RowTouch } from "@/lib/items/row-swipe";
import type { ListItem } from "@/lib/items/summary";

import { DeleteSheet } from "./items/[id]/delete-item";
import { usePageShown } from "./page-shown";
import { DELETE_SPACE } from "./row-shape";
import { noteRowSheet } from "./sheet-over-home";

// The Delete on every row of home and of search results that is a link to
// its item (USE-214, docs/DESIGN.md "Delete from a row"). On a touch screen a
// swipe toward the row's start, or keyboard focus, brings it in over the
// row's end; with a mouse it shows while the pointer is over the row, or by
// keyboard focus. It only opens the item page's one confirmation: nothing is
// deleted from a row, and no full swipe does anything more.
//
// Nothing saved goes into an attribute or an announcement. The Delete's name
// is "Delete" and the row's title as text inside it, as "Remove baking" is.

/** Marks what takes the focus when a row that is gone leaves no row to focus: the empty state's heading or "No matches". */
export const RETURN_FOCUS_FALLBACK = "data-return-focus";
/** Marks home's heading, "Saved items", which takes the focus in place of any other control that is gone (USE-188). */
export const HOME_HEADING = "data-home-heading";

/** A mouse or trackpad: no swipe, and the Delete is an icon that shows under the pointer. Everything else is a touch screen. */
const FINE_POINTER = "(hover: hover) and (pointer: fine)";
/** The click a browser sends for a tap comes straight after the finger lifts. */
const CLICK_AFTER_LIFT_MS = 500;
/** The Delete's narrowest, in px, until it is measured. */
const DELETE_MIN_PX = 88;

/** What every row's own handlers read at the moment of a touch, without waiting for a render. */
type Live = {
  /** The open row, also while its confirmation is open. */
  open: string | null;
  /** When the page last scrolled, as event time. */
  scrolledAt: number;
  /** The touch and pen pointers down now. */
  fingers: Set<number>;
  /** Whether the confirmation is open, or was left with its delete out or its failure unseen and opens again by itself (USE-351). */
  sheet: boolean;
  /** Ends the swipe in progress, if any, and closes its row. */
  abort: (() => void) | null;
};

type Rows = {
  open: string | null;
  /** The row whose last opening or closing slides into place. Anything else moves at once. */
  sliding: string | null;
  /** `slide`: the row that slides there, or null for at once. */
  setOpen(id: string | null, slide: string | null): void;
  ask(row: ListItem): void;
  /** A row's swipe in progress: how to end it, for a second finger or a list that changed. */
  track(abort: () => void): void;
  /** Closes the open row at once, and ends a swipe in progress. */
  close(): void;
  /** Whether a delete that was out as home was left says where focus goes as home is shown again (USE-351). */
  holdsFocus(): boolean;
  live: { current: Readonly<Live> };
};

const RowsContext = createContext<Rows | null>(null);

const NO_ROWS = () => {};
const NOT_HELD = () => false;

/** Closes the open row at once, and ends a swipe in progress: for a list read again, or a search that settled. The same function for as long as the list is drawn. */
export function useCloseRows(): () => void {
  return useContext(RowsContext)?.close ?? NO_ROWS;
}

/** Tells, as home is shown again, whether a delete that was out as home was left says where focus goes (USE-351). The same function for as long as the list is drawn. */
export function useRowHoldsFocus(): () => boolean {
  return useContext(RowsContext)?.holdsFocus ?? NOT_HELD;
}

/** Whether an element can be seen: a page the router keeps is hidden, not removed. */
const shown = (element: Element) => (element as HTMLElement).checkVisibility?.() ?? true;

/** In a row that has a Delete. Only home's rows do, so this finds them while home is hidden too. */
const deletable = (element: Element) => element.closest("[data-swipe-row]") !== null;

/** The links of the rows on screen, in order, or of those that `which` picks. */
function rowLinks(which = shown): HTMLAnchorElement[] {
  return [...document.querySelectorAll<HTMLAnchorElement>("main li a[href^='/items/']")].filter(which);
}

/** Home's heading, as for any control that had focus and is gone (USE-188), or the one with `mark`. Moving focus into the search box could raise the phone's keyboard. */
export function focusHomeHeading(mark: typeof HOME_HEADING | typeof RETURN_FOCUS_FALLBACK = HOME_HEADING) {
  [...document.querySelectorAll<HTMLElement>(`main [${mark}]`)].find(shown)?.focus({ preventScroll: true });
}

/** The row Delete of `id` on screen, if its row is still there. */
function rowDeleteOf(id: string): HTMLButtonElement | null {
  const path = itemPath(id);
  const link = rowLinks().find((element) => element.getAttribute("href") === path);
  return link?.closest("li")?.querySelector<HTMLButtonElement>("[data-row-delete]") ?? null;
}

/**
 * Where focus goes once the row of `id` is deleted. The rows are read while
 * it is still one of them, on screen or on a home that is hidden: the row
 * that takes its place, else the row above, else the empty state's heading or
 * "No matches", else home's heading. Home's heading too when the row had
 * already left the screen (a search settled behind the sheet). Called once
 * the delete is noted: a home shown again later may have lost more rows.
 */
function focusAfterDelete(owner: string, id: string, which = shown): () => void {
  const path = itemPath(id);
  const paths = rowLinks(which).map((link) => link.getAttribute("href") ?? "");
  if (!path || !paths.includes(path)) return focusHomeHeading;
  const rows = paths.map((href) => ({ id: href.slice(href.lastIndexOf("/") + 1) }));
  return () => {
    const next = replacementPath(rows, path, deletedFor(owner));
    const link = next ? rowLinks().find((element) => element.getAttribute("href") === next) : undefined;
    if (link) return link.focus({ preventScroll: true });
    const fallback = [...document.querySelectorAll<HTMLElement>(`main [${RETURN_FOCUS_FALLBACK}]`)].find(shown);
    if (fallback) return fallback.focus({ preventScroll: true });
    focusHomeHeading();
  };
}

type RowDeletesProps = {
  /** Whose rows these are, from the server. */
  owner: string;
  /** Whether this deployment keeps backups (USE-47), for the confirmation. */
  backups: boolean;
  /** The session is another account's now. Nothing was deleted. */
  onAccountChanged(): void;
  children?: ReactNode;
};

/**
 * Holds which row is open, one at a time, and the confirmation a row's
 * Delete opens. Around home's list, its search results, and the rows saved in
 * this visit when the list could not load.
 */
export function RowDeletes({ owner, backups, onAccountChanged, children }: RowDeletesProps) {
  const [opened, setOpened] = useState<{ id: string | null; sliding: string | null }>({ id: null, sliding: null });
  const [sheet, setSheet] = useState<{ item: SheetItem; open: boolean } | null>(null);
  const live = useRef<Live>({ open: null, scrolledAt: -Infinity, fingers: new Set(), sheet: false, abort: null });
  // Set when the sheet closes because its item was deleted: focus then goes elsewhere.
  const deleted = useRef(false);
  // Its delete is out, or its failure unseen (`DeleteSheet`).
  const waitingRef = useRef(false);
  const pageShown = usePageShown();
  // A row's delete that was answered once home was left (USE-351): the item,
  // and where focus goes, until home is shown again.
  const late = useRef<{ id: string; focus: () => void } | null>(null);

  const setOpen = useCallback((id: string | null, slide: string | null) => {
    // A row let go after a short swipe was never open, and still slides back.
    if (live.current.open === id && slide === null) return;
    live.current.open = id;
    setOpened((now) => (now.id === id && now.sliding === slide ? now : { id, sliding: slide }));
  }, []);

  // A row slides only as it settles after a touch. After that, keyboard
  // focus opens and closes it at once.
  useEffect(() => {
    if (opened.sliding === null) return;
    const timer = setTimeout(() => setOpened((now) => ({ ...now, sliding: null })), SETTLE_MS + 50);
    return () => clearTimeout(timer);
  }, [opened]);

  useEffect(() => {
    const state = live.current;
    const onScroll = (event: Event) => {
      state.scrolledAt = event.timeStamp;
      // The row behind the confirmation stays open until the sheet closes.
      if (state.open !== null && !state.sheet) setOpen(null, state.open);
    };
    const onDown = (event: globalThis.PointerEvent) => {
      if (event.pointerType !== "mouse") {
        state.fingers.add(event.pointerId);
        // A second finger ends a swipe, and its row closes.
        if (state.fingers.size > 1) state.abort?.();
      }
      if (state.open === null || state.sheet) return;
      // A touch on a row is the row's own to handle: there a tap only closes the open row.
      if (event.target instanceof Element && event.target.closest("[data-swipe-row]")) return;
      // Anything else closes it, and still does what it does.
      setOpen(null, state.open);
    };
    const onUp = (event: globalThis.PointerEvent) => {
      state.fingers.delete(event.pointerId);
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden" && !state.sheet) setOpen(null, null);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("pointercancel", onUp, true);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", onUp, true);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [setOpen]);

  // Home's live regions wait while the sheet is open (USE-359).
  const sheetOpen = sheet?.open === true;
  useLayoutEffect(() => {
    noteRowSheet(sheetOpen);
    return () => noteRowSheet(false);
  }, [sheetOpen]);

  // Leaving home (the router keeps it, hidden) closes the row.
  useLayoutEffect(() => {
    const state = live.current;
    return () => {
      state.open = null;
      // Nothing is set when nothing changes. As the list gives way to the
      // out-of-date notice, an update here would make React draw again at
      // once, and run the page's waiting effects in the same task: the add
      // sheet coming back would take focus before the notice's heading has
      // had it (USE-248).
      setOpened((now) => (now.id === null && now.sliding === null ? now : { id: null, sliding: null }));
    };
  }, []);
  // And the sheet, unless its delete is out or its failure unseen: that one
  // is kept, and opens by itself once home is shown (USE-351). Its row stays
  // closed then, as home closes it anyway when it reads its list again.
  useLayoutEffect(
    () => () => {
      if (waitingRef.current) return;
      live.current.sheet = false;
      setSheet(null);
    },
    [],
  );

  // Home shown again after a row's delete was answered while it was hidden
  // (USE-351): the row is gone, and "Item deleted." is drawn with it, here
  // and not as the answer came, as only the home that asked says it. Strict
  // Mode clears the line as home is shown (`useClearDeletedOnLeave`) and runs
  // this again, so the answer is held until the task below. A line already
  // there is a later delete's, whose own rules then hold.
  useLayoutEffect(() => {
    if (!late.current) return;
    if (deletedNoticeFor(owner)) late.current = null;
    else noteDeleted(owner, late.current.id, "announce");
  }, [owner]);
  // Focus goes as after any delete from a row, once every listener of the
  // step that showed home has run, as home's own does (`useReturnFocus`).
  useEffect(() => {
    const timer = setTimeout(() => {
      const answered = late.current;
      late.current = null;
      answered?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  const ask = useCallback(
    (row: ListItem) => {
      // Kept through the hide, a sheet is on its way open by itself.
      if (live.current.sheet) return;
      // Fixed as it opens, from what the row knows now.
      const item = sheetItemOf(row);
      if (!item) return;
      live.current.sheet = true;
      deleted.current = false;
      // The row stays open behind the scrim, so the owner sees which row the sheet is about.
      setOpen(row.id, null);
      setSheet({ item, open: true });
    },
    [setOpen],
  );

  const track = useCallback((abort: () => void) => {
    live.current.abort = abort;
  }, []);

  const close = useCallback(() => {
    live.current.abort?.();
    setOpen(null, null);
  }, [setOpen]);

  const holdsFocus = useCallback(() => live.current.sheet || late.current !== null, []);

  const rows = useMemo(
    () => ({ open: opened.id, sliding: opened.sliding, setOpen, ask, track, close, holdsFocus, live }),
    [opened, setOpen, ask, track, close, holdsFocus],
  );

  function closeSheet() {
    live.current.sheet = false;
    setSheet((now) => (now ? { ...now, open: false } : now));
  }

  return (
    <RowsContext value={rows}>
      {children}
      {sheet ? (
        <DeleteSheet
          item={sheet.item}
          owner={owner}
          backups={backups}
          open={sheet.open}
          waitingRef={waitingRef}
          onCancel={closeSheet}
          onDeleted={() => {
            const id = sheet.item.id;
            deleted.current = true;
            // Home was left meanwhile (USE-351): the row goes, and the rest waits for home to be shown.
            if (!pageShown()) {
              late.current = { id, focus: focusAfterDelete(owner, id, deletable) };
              noteDeleted(owner, id, null);
              closeSheet();
              return;
            }
            const focus = focusAfterDelete(owner, id);
            // The row goes at once, and home says "Item deleted." under the
            // search box, read out once. Drawn in this task, with the sheet's
            // effects, its dialog's close() among them, so focus moves straight
            // after: until it does, the sheet is closed and inert and the row's
            // Delete is gone, and a later task would find focus on the page
            // (USE-240).
            flushSync(() => {
              noteDeleted(owner, id, "announce");
              closeSheet();
              setOpen(null, null);
            });
            focus();
          }}
          onAccountChanged={() => {
            live.current.sheet = false;
            onAccountChanged();
          }}
          onClosed={(options) => {
            if (deleted.current) return;
            // Closed without deleting: the row closes, and focus goes back to
            // its Delete, which shows the row open again for a keyboard.
            const id = sheet.item.id;
            setOpen(null, id);
            const button = rowDeleteOf(id);
            if (button) button.focus(options);
            else focusHomeHeading();
          }}
        />
      ) : null}
    </RowsContext>
  );
}

/** Filled on hover and outlined just inside its own edges when its link has keyboard focus. */
const ROW_LINK = "hover:bg-sunken has-[a:focus-visible]:outline-2 has-[a:focus-visible]:-outline-offset-2 has-[a:focus-visible]:outline-accent";
/** Filled at once while pressed, fading after release (USE-309), except while it is swiped or open. */
const ROW_PRESS = "press-row";

/** The row's own focus, which only "Try again" gives it (USE-172). */
type RowFocus = Pick<LiHTMLAttributes<HTMLLIElement>, "tabIndex" | "onFocus" | "onBlur">;

type SwipeRowProps = RowFocus & {
  item: ListItem;
  /** Whether the row is a link to its item. A row still saving, or not saved, is not (USE-172). */
  link: boolean;
  /** The row's own layout. */
  className: string;
  /** Given the row's element as it is put in and taken away: its arrival tint (USE-312), and its focus for "Try again" (USE-172). */
  attach?: (row: HTMLLIElement | null) => void;
  children: ReactNode;
};

/**
 * The space a Delete takes with a mouse or trackpad, left empty at the end of
 * a row that has none in a list whose rows do: a row still saving or not
 * saved (USE-172), and home's import row. Every thumbnail then lines up, and
 * an image's stays put when its row is saved and gains its Delete. Nothing in
 * it is focused or read out. Outside such a list (the share screen) there is
 * none.
 */
export function DeleteSpace() {
  const rows = useContext(RowsContext);
  return rows ? <span aria-hidden="true" data-delete-space="" className={DELETE_SPACE} /> : null;
}

/**
 * One row of saved items. A row that is a link gets its Delete, after
 * everything else in it, when it is drawn in a list that deletes. Elsewhere
 * (the share screen) it is the row it always was.
 */
export function SwipeRow({ item, link, className, attach, children, ...focus }: SwipeRowProps) {
  const rows = useContext(RowsContext);
  if (!rows)
    return (
      <li ref={attach} {...focus} className={link ? `${className} ${ROW_LINK} ${ROW_PRESS}` : className}>
        {children}
      </li>
    );
  // Drawn by the same component whether or not it is a link yet: a row that
  // is saved while it shows keeps its element, and so its focus, its tint and
  // its picture, as it gains its Delete (USE-172).
  return (
    <LiveRow rows={rows} item={item} link={link} className={className} attach={attach} focus={focus}>
      {children}
    </LiveRow>
  );
}

type Tracked = {
  pointer: number;
  touch: RowTouch;
  direction: Direction;
  /** The Delete's full width, in px. */
  full: number;
  /** A row was open as the touch started. */
  anyOpen: boolean;
  /** The touch started on this row's Delete while it showed. */
  onShownDelete: boolean;
};

function LiveRow({
  rows,
  item,
  link,
  className,
  attach,
  focus,
  children,
}: {
  rows: Rows;
  item: ListItem;
  link: boolean;
  className: string;
  attach?: (row: HTMLLIElement | null) => void;
  focus: RowFocus;
  children: ReactNode;
}) {
  const row = useRef<HTMLLIElement>(null);
  // The one element is the row's own and the arrival tint's.
  const putIn = useCallback(
    (element: HTMLLIElement | null) => {
      row.current = element;
      attach?.(element);
    },
    [attach],
  );
  const button = useRef<HTMLButtonElement>(null);
  const tracked = useRef<Tracked | null>(null);
  // Where the only finger down came down, and whether it goes sideways, once
  // it has moved. Not part of `tracked`, which is over as soon as a swipe is
  // ended early, by home reading its list again, while the finger still moves.
  const heading = useRef<{ from: Point; sideways: boolean | null } | null>(null);
  // Until then, a click from a touch does not reach the row's link.
  const holdClicksUntil = useRef(-Infinity);
  // The part of the Delete that moves, and whether a finger moves it now and
  // any of it shows.
  const panel = useRef<HTMLSpanElement>(null);
  const [moving, setMoving] = useState(false);
  const [shown, setShown] = useState(false);
  // How many swipes of this row are over.
  const [lifts, setLifts] = useState(0);
  const open = rows.open === item.id;
  const sliding = rows.sliding === item.id;
  const title = rowTitle(item);

  // An open row that goes leaves no row open: a delete that an item page left
  // running can take it away, and the next tap then opens the item it is on.
  const { live, setOpen } = rows;
  useLayoutEffect(
    () => () => {
      if (live.current.open === item.id) setOpen(null, null);
    },
    [live, setOpen, item.id],
  );

  const point = (event: { clientX: number; clientY: number; timeStamp: number }): Point => ({ x: event.clientX, y: event.clientY, t: event.timeStamp });

  /**
   * While a finger moves it, the Delete's leading edge follows the finger;
   * null hands it back to its classes. Set through the CSSOM: the content
   * security policy refuses style attributes in the markup, and not this
   * (src/lib/security/headers.ts, docs/ARCHITECTURE.md).
   */
  function follow(reveal: number | null, direction: Direction = "ltr") {
    const style = panel.current?.style;
    if (!style) return;
    if (reveal === null) {
      style.removeProperty("translate");
      style.removeProperty("transition");
      return;
    }
    style.setProperty("translate", direction === "rtl" ? `calc(-100% + ${reveal}px) 0` : `calc(100% - ${reveal}px) 0`);
    style.setProperty("transition", "none");
  }

  // The finger's place is taken off the Delete in the same commit that gives
  // it the classes it settles with, and never before: anything that measures
  // the page in between, as `KeepFocusClearOfSave` does while something has
  // focus, would have the slide start from the row's old resting place and
  // not from the finger (USE-318). Not while a new swipe already moves it.
  useLayoutEffect(() => {
    if (tracked.current?.touch.phase !== "swiping") follow(null);
  }, [lifts]);

  // After a quick sideways move Chrome glides on, even here where nothing
  // scrolls sideways, and on Linux and Android it spends the next tap on
  // stopping that glide: the first tap on the Delete did nothing (USE-318,
  // measured on Linux and on an Android emulator). It never glides after a
  // move that the page has cancelled. Only a touch that sets off more
  // sideways than up or down is cancelled, which `touch-pan-y` keeps from
  // scrolling anyway: up and down stay the page's. React listens for
  // `touchmove` without being able to cancel it, so this is the row's own
  // listener.
  useEffect(() => {
    const element = row.current;
    if (!link || !element) return;
    const onTouchMove = (event: TouchEvent) => {
      const finger = heading.current;
      if (!finger || event.touches.length !== 1) return;
      if (tracked.current?.touch.phase === "swiping") finger.sideways = true;
      else finger.sideways ??= goesSideways(finger.from, { x: event.touches[0].clientX, y: event.touches[0].clientY });
      if (finger.sideways && event.cancelable) event.preventDefault();
    };
    element.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => element.removeEventListener("touchmove", onTouchMove);
  }, [link]);

  /** The touch is over: the row opens, closes, or (for a tap while a row was open) only closes the open row. */
  function finish(outcome: "open" | "close" | null, at: number) {
    const current = tracked.current;
    tracked.current = null;
    if (!current) return;
    if (holdClicksUntil.current === Infinity) holdClicksUntil.current = at + CLICK_AFTER_LIFT_MS;
    if (current.touch.phase === "swiping") setLifts((count) => count + 1);
    setMoving(false);
    setShown(false);
    if (outcome === "open") rows.setOpen(item.id, item.id);
    else if (outcome === "close") rows.setOpen(null, item.id);
    else if (current.anyOpen && !current.onShownDelete) rows.setOpen(null, rows.live.current.open);
  }

  function abort() {
    const current = tracked.current;
    finish(current?.touch.phase === "swiping" ? "close" : null, performance.now());
  }

  function onPointerDown(event: PointerEvent<HTMLLIElement>) {
    const live = rows.live.current;
    if (event.pointerType !== "mouse") heading.current = null;
    // A mouse never swipes, nor does anything where the main pointer is a mouse or trackpad.
    if (event.pointerType === "mouse" || window.matchMedia(FINE_POINTER).matches) return;
    // A second finger never starts a swipe. A touch whose finger is up is over.
    if (live.fingers.size > 1 || (tracked.current && live.fingers.has(tracked.current.pointer))) return;
    // Read now, not from the last render: another row's touch may have just closed this one.
    const isOpen = live.open === item.id;
    const onShownDelete = isOpen && button.current?.contains(event.target as Node) === true;
    // While a row is open, a tap on a row only closes it, this one included, except on its Delete.
    holdClicksUntil.current = live.open !== null && !onShownDelete ? Infinity : -Infinity;
    tracked.current = {
      pointer: event.pointerId,
      touch: startTouch(point(event), { width: window.innerWidth, scrolledAt: live.scrolledAt, open: isOpen }),
      direction: directionOf(row.current),
      full: button.current?.offsetWidth || DELETE_MIN_PX,
      anyOpen: live.open !== null,
      onShownDelete,
    };
    heading.current = { from: point(event), sideways: null };
    rows.track(abort);
  }

  function onPointerMove(event: PointerEvent<HTMLLIElement>) {
    const current = tracked.current;
    if (!current || event.pointerId !== current.pointer) return;
    const before = current.touch.phase;
    current.touch = moveTouch(current.touch, point(event), current.direction);
    if (current.touch.phase !== "swiping") return;
    if (before !== "swiping") {
      // It became a swipe: it never opens the item, and this row keeps the
      // finger even when it strays off it.
      holdClicksUntil.current = Infinity;
      if (row.current?.setPointerCapture) row.current.setPointerCapture(event.pointerId);
      // One row open at a time: another one closes at once.
      if (rows.live.current.open !== null && rows.live.current.open !== item.id) rows.setOpen(null, null);
      current.full = button.current?.offsetWidth || current.full;
    }
    const reveal = revealOf(current.touch, point(event), current.full, current.direction);
    follow(reveal, current.direction);
    setMoving(true);
    setShown(reveal > 0);
  }

  function onPointerUp(event: PointerEvent<HTMLLIElement>) {
    heading.current = null;
    const current = tracked.current;
    if (!current || event.pointerId !== current.pointer) return;
    finish(endTouch(current.touch, point(event), current.full, current.direction), event.timeStamp);
  }

  function onPointerCancel(event: PointerEvent<HTMLLIElement>) {
    heading.current = null;
    const current = tracked.current;
    if (!current || event.pointerId !== current.pointer) return;
    // The system took the touch: a swipe ends, and the row closes.
    finish(current.touch.phase === "swiping" ? "close" : null, event.timeStamp);
  }

  function onClickCapture(event: MouseEvent<HTMLLIElement>) {
    // A click from the keyboard has no detail, and always goes through.
    if (event.detail === 0 || event.timeStamp >= holdClicksUntil.current) return;
    holdClicksUntil.current = -Infinity;
    event.preventDefault();
    event.stopPropagation();
  }

  // Not a link yet: no Delete and nothing to swipe, only the space the Delete
  // takes with a mouse.
  if (!link)
    return (
      <li ref={putIn} {...focus} className={className}>
        {children}
        <DeleteSpace />
      </li>
    );

  return (
    <li
      ref={putIn}
      {...focus}
      data-swipe-row=""
      // Read by the floating Save button, which is not shown while any part of a Delete is.
      data-row-open={open || shown ? "" : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onClickCapture={onClickCapture}
      // Up and down stay the page's scroll and pinching its zoom; sideways is the row's.
      className={`group/row ${className} ${ROW_LINK} ${moving || open ? "" : ROW_PRESS} touch:touch-pan-y touch:touch-pinch-zoom`}
    >
      {children}
      <button
        ref={button}
        type="button"
        data-row-delete=""
        onClick={() => rows.ask(item)}
        className={[
          // On a touch screen the ring is the red panel's, inside it, and the
          // button draws none. Not `outline-none` on every device: it also
          // sets the outline style that the mouse's ring below reads, and
          // that ring never showed (USE-214, design review).
          "group/del z-2 shrink-0 touch:outline-none",
          // A touch screen: over the row's end, the row's full height, over
          // the end of its hairline. Closed, it stays there for a screen reader or a
          // switch to find, but shows nothing and takes no tap.
          "touch:absolute touch:inset-y-0 touch:end-0 touch:min-w-[88px] touch:overflow-hidden",
          open || moving ? "" : "touch:pointer-events-none touch:focus-visible:pointer-events-auto",
          // A mouse or trackpad: the row's last part, in a space kept on
          // every row, shown under the pointer or with keyboard focus.
          "fine:relative fine:flex fine:size-[48px] fine:items-center fine:justify-center fine:rounded-control fine:text-muted fine:opacity-0 fine:group-hover/row:opacity-100 fine:hover:text-danger fine:focus-visible:opacity-100 fine:focus-visible:outline-2 fine:focus-visible:outline-offset-2 fine:focus-visible:outline-accent fine:active:text-danger",
        ].join(" ")}
      >
        <span
          ref={panel}
          className={[
            "flex items-center justify-center",
            "touch:h-full touch:w-full touch:flex-col touch:gap-1 touch:bg-danger touch:px-4 touch:text-background touch:group-active/del:bg-[color-mix(in_srgb,var(--danger)_88%,var(--foreground))]",
            open ? "touch:translate-x-0" : "touch:translate-x-full touch:rtl:-translate-x-full",
            // Only while motion is welcome. A `motion-reduce:transition-none`
            // beside them lost to them, as it came first in the built CSS.
            sliding ? "touch:motion-safe:transition-[translate] touch:motion-safe:duration-(--motion-base) touch:motion-safe:ease-arrive" : "",
            // Keyboard focus opens the row at once, with a ring inside the
            // red: the usual ring can't be seen on it.
            "touch:group-focus-visible/del:translate-x-0 touch:group-focus-visible/del:transition-none touch:group-focus-visible/del:outline-2 touch:group-focus-visible/del:-outline-offset-4 touch:group-focus-visible/del:outline-background",
          ].join(" ")}
        >
          <TrashIcon size={20} />
          <span aria-hidden="true" className="text-label font-medium whitespace-nowrap fine:hidden">
            Delete
          </span>
        </span>
        <span className="sr-only">
          {/* The word and its space are one text node, as "Remove" is on the
              edit sheet. As two, the server's render puts a comment between
              them, and Chrome leaves the space out of the name. */}
          {NAME_HAS_TITLE ? (
            <>
              {"Delete "}
              <bdi>{title}</bdi>
            </>
          ) : (
            "Delete"
          )}
        </span>
      </button>
    </li>
  );
}

/** The page's direction at the row: a row's start and end follow it, never a title's. */
function directionOf(element: Element | null): Direction {
  return element && getComputedStyle(element).direction === "rtl" ? "rtl" : "ltr";
}
