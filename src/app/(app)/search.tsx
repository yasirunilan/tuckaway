"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button, FOCUS, PRESS, TEXT_LINK } from "@/components/button";
import { CloseIcon, ErrorIcon, SearchIcon } from "@/components/icons";
import { BUSY_HEADING, BUSY_PARAGRAPH } from "@/lib/auth/busy-words";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { searchSlowDownView } from "@/lib/limits/slow-down";
import { fetchSearch } from "@/lib/search/client";
import { setHomeAction, takeListWanted } from "@/lib/search/home-action";
import { heldRefusal, noteRefusal, refusalSince } from "@/lib/search/refusal";
import { MAX_QUERY_LENGTH } from "@/lib/search/query";
import { reasonLine } from "@/lib/search/reason";
import {
  isSearching,
  keptSearch,
  queryToRetry,
  queryToSearch,
  queryToSubmit,
  resultsLabel,
  retryFromButton,
  searchFor,
  SEARCHING_LABEL,
  SEARCHING_LABEL_MS,
  SEARCH_PAUSE_MS,
  searchFromKept,
  searchReducer,
  startSearch,
  type KeptSearch,
  type SearchAction,
  type SearchState,
} from "@/lib/search/state";

import { clearDeletedNotice } from "@/lib/items/opened";
import type { SearchItem } from "@/lib/search/types";

import { DeletedLine, ItemRow, RETURN_FOCUS_FALLBACK, SectionLabel, useReturnFocus, useSeen } from "./item-row";
import { useCloseRows } from "./row-delete";
import { useSave } from "./save-provider";

const BOX_ID = "search-box";
const LABEL = "Search everything you've saved";
const NO_ITEMS: SearchItem[] = [];

type Search = {
  state: SearchState;
  type(text: string): void;
  /** Search for what is in the box now, without waiting for a pause in typing. */
  submit(): void;
  /** Send the query that failed once more. */
  retry(): void;
  clear(): void;
  /** `count` of `results` are drawn, once rows deleted in this visit have left them. */
  drawn(results: SearchItem[], count: number): void;
};

/**
 * The search of one account: what is typed, what is on screen, and the one
 * request in flight. The rules are in src/lib/search/state.ts; this adds the
 * two clocks (the pause after typing, the wait before "Searching…") and the
 * request itself. Everything is held in memory, for `owner` only.
 */
function useSearch(owner: string, initial?: SearchState, kept?: KeptSearch): Search {
  const { dispatch: tellPage } = useSave();
  // A refusal met before leaving home holds when it is drawn again (USE-116).
  // A home that the router let go of, made again by Back, starts from the
  // search it held (USE-249), in its first render, so that the browser puts
  // the view back as it does for a kept home.
  const [held, setHeld] = useState(() => {
    if (initial) return initial;
    const refused = heldRefusal(owner, Date.now());
    if (!kept) return { ...startSearch(owner), slowed: refused };
    return searchFromKept(owner, kept, refused ?? (kept.leftAt === undefined ? null : refusalSince(owner, kept.leftAt)));
  });
  // Not `held` as it is: if it was filled for another account, it is not used.
  const state = searchFor(held, owner);
  const dispatch = useCallback((action: SearchAction) => setHeld((current) => searchReducer(searchFor(current, owner), action)), [owner]);
  const flight = useRef<{ clock: ReturnType<typeof setTimeout> } | null>(null);

  // A search given up is not cut off: its reply is still read, because a
  // refusal for the account's request limits (USE-116) must hold even when it
  // answers a query typed over since. Only its rows are dropped, by the rules:
  // `leave`, or a newer text, has cleared `pending`, and `settle` needs it.
  const cancel = useCallback(() => {
    if (!flight.current) return;
    clearTimeout(flight.current.clock);
    flight.current = null;
  }, []);

  const run = useCallback(
    (query: string) => {
      // A refusal that has arrived holds at once, before the screen has caught
      // up with it: a search already due to go is not sent.
      const refused = heldRefusal(owner, Date.now());
      if (refused) {
        dispatch({ type: "refused", slowDown: refused });
        return;
      }
      // One search on screen at a time: a newer search gives the earlier one up.
      cancel();
      const clock = setTimeout(() => dispatch({ type: "slow", query }), SEARCHING_LABEL_MS);
      const own = { clock };
      flight.current = own;
      dispatch({ type: "start", query });
      void fetchSearch((input, init) => fetch(input, init), query, owner, new AbortController().signal).then((result) => {
        clearTimeout(clock);
        if (flight.current === own) flight.current = null;
        if (result !== null && typeof result === "object" && "slowDown" in result) {
          // Kept beyond this page too, so coming back home sends nothing more while it holds.
          noteRefusal(owner, result.slowDown);
          dispatch({ type: "refused", slowDown: result.slowDown });
          return;
        }
        if (result === "aborted") return;
        if (result === "account_changed") {
          // Nothing from the reply is kept, and everything on screen goes.
          tellPage({ type: "account_changed" });
          return;
        }
        // The rules drop an answer to a query that is no longer in the box.
        dispatch({ type: "settle", query, outcome: result });
      });
    },
    [cancel, dispatch, owner, tellPage],
  );

  // Typing searches by itself, after a pause.
  const waiting = queryToSearch(state);
  useEffect(() => {
    if (waiting === null) return;
    const pause = setTimeout(() => run(waiting), SEARCH_PAUSE_MS);
    return () => clearTimeout(pause);
  }, [waiting, run]);

  // The box no longer holds the query that is in flight: that request is given up.
  const inFlight = state.pending?.query ?? null;
  useEffect(() => {
    if (inFlight === null) cancel();
  }, [inFlight, cancel]);

  useEffect(() => cancel, [cancel]);

  // Home is hidden, or let go of: the search is given up (USE-249), so that it
  // comes back as a home made again brings it back. Its answer isn't drawn,
  // and the typing pause sends nothing when home is shown again. Not through
  // `dispatch`, whose `searchFor` could swap the state held for another
  // account's empty one.
  useEffect(() => () => setHeld((current) => searchReducer(current, { type: "leave" })), []);

  // A minute's refusal (USE-116) ends by itself at its Retry-After: then the
  // box's text is searched once more. Nothing is sent before it.
  const slowed = state.slowed;
  useEffect(() => {
    if (!slowed || slowed.forTheDay) return;
    const left = Math.max(0, slowed.at + slowed.retryAfter * 1000 - Date.now());
    const timer = setTimeout(() => dispatch({ type: "resume" }), left);
    return () => clearTimeout(timer);
  }, [slowed, dispatch]);

  const type = useCallback((text: string) => dispatch({ type: "type", text }), [dispatch]);
  const clear = useCallback(() => dispatch({ type: "clear" }), [dispatch]);
  const drawn = useCallback((results: SearchItem[], count: number) => dispatch({ type: "drawn", results, count }), [dispatch]);
  const submit = () => {
    const query = queryToSubmit(state);
    if (query !== null) run(query);
  };
  const retry = () => {
    const query = queryToRetry(state);
    if (query !== null) run(query);
  };
  return { state, type, submit, retry, clear, drawn };
}

/**
 * Hands home what its copy keeps of the search (USE-249) each time the text,
 * what is below the box or the refusal changes while home is shown, and tells
 * it when home is left (USE-326). In layout effects, never during render.
 */
function useKeepSearch({ text, view, slowed }: SearchState, onKeep: SearchAreaProps["onKeep"], onLeave: SearchAreaProps["onLeave"]) {
  useLayoutEffect(() => onKeep?.(keptSearch({ text, view, slowed })), [onKeep, text, view, slowed]);
  useLayoutEffect(() => () => onLeave?.(Date.now()), [onLeave]);
}

type SearchAreaProps = {
  /** Whose search this is, from the server. */
  owner: string;
  now: number;
  timeZone: string | undefined;
  /**
   * What home shows when no search is: the list. It is told when a search has
   * been running long enough to say so, and puts "Searching…" in its label.
   */
  children(searching: boolean): ReactNode;
  /** For tests, which have no other way to start from results. */
  initial?: SearchState;
  /** What home's copy held of the search, for a home made again by Back (USE-249). */
  kept?: KeptSearch;
  /** Told what home's copy is to keep of the search, each time that changes (USE-249). */
  onKeep?(search: KeptSearch): void;
  /** Told when home is hidden or let go of, with the time (USE-326). */
  onLeave?(at: number): void;
  /** Shown under the box whatever is below it, so it does not move while a query is typed: the paused notice (USE-38). */
  notice?: ReactNode;
  /**
   * Shown after the notices while the box is empty, and hidden, never
   * unmounted, while it holds a query, so it comes back as it was: the
   * invitation to the Play test (USE-174).
   */
  invitation?: ReactNode;
};

/**
 * The search box, and below it either home's own content or the search
 * results in its place. The content is not unmounted by typing: whatever was
 * on screen stays, at full strength, until its replacement arrives.
 */
export function SearchArea({ owner, now, timeZone, children, initial, kept, onKeep, onLeave, notice, invitation }: SearchAreaProps) {
  const search = useSearch(owner, initial, kept);
  const { state, clear } = search;
  useKeepSearch(state, onKeep, onLeave);
  const box = useRef<HTMLInputElement>(null);

  // A search settling, or the list coming back, closes an open row at once (USE-214).
  const closeRows = useCloseRows();
  useEffect(() => closeRows(), [state.view, closeRows]);

  // Every way of clearing ends the same: the list is back, the page is at
  // the top and the box has the focus.
  const clearAndFocus = useCallback(() => {
    clear();
    window.scrollTo({ top: 0 });
    box.current?.focus();
  }, [clear]);

  // While a search is showing, the wordmark in the top bar clears it.
  const showing = isSearching(state);
  useEffect(() => (showing ? setHomeAction(clearAndFocus) : undefined), [showing, clearAndFocus]);

  // Runs when home is drawn and each time it is shown again after another
  // page: if the wordmark was pressed there, home shows its list, from the top.
  useEffect(() => {
    if (!takeListWanted()) return;
    clear();
    window.scrollTo({ top: 0 });
  }, [clear]);

  // "/" puts the focus in the box, unless something is being typed into or a dialog is open.
  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable]") || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      box.current?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Not while a word is being composed: that Enter or Escape belongs to the keyboard.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      search.submit();
      // On a touch screen the keyboard closes, so the results can be seen.
      if (window.matchMedia("(pointer: coarse)").matches) box.current?.blur();
    } else if (event.key === "Escape" && state.text !== "") {
      event.preventDefault();
      clear();
    }
  }

  const slow = state.searching;
  const hasText = state.text !== "";

  // "Try again" is disabled and then removed once it is pressed, so the
  // focus goes to the box at once and is never left on a button that is going.
  const retryAndFocus = () => retryFromButton(box.current, search.retry);

  return (
    <>
      <div role="search" className="px-4 pt-3 md:px-0">
        <label htmlFor={BOX_ID} className="sr-only">
          {LABEL}
        </label>
        {/* A container, so the box can tell when its placeholder fits (USE-185). */}
        <div className="relative @container">
          <SearchIcon size={20} className="pointer-events-none absolute top-1/2 left-[16px] -translate-y-1/2 text-muted" />
          <input
            ref={box}
            id={BOX_ID}
            type="text"
            value={state.text}
            onChange={(event) => {
              clearDeletedNotice();
              search.type(event.target.value);
            }}
            onKeyDown={onKeyDown}
            placeholder={LABEL}
            maxLength={MAX_QUERY_LENGTH}
            enterKeyHint="search"
            // The query is personal: the browser is asked not to keep it or offer it again.
            autoComplete="off"
            autoCapitalize="none"
            // The side padding is in px, like the icons it makes room for,
            // so the room for typing does not shrink at a larger text size.
            // One pixel less with the 2px focus border, so the text does not move.
            // The placeholder a size below the typed text, so it shows whole at
            // 320px; where it still doesn't fit it ends in an ellipsis (USE-185).
            // Chrome draws no ellipsis while the box has focus, so then a
            // placeholder that doesn't fit isn't shown: a container query
            // hides it while the box is narrower than the placeholder's
            // 13.5rem in `body-sm`, plus the box's 66px of padding and border
            // and 2px to spare. 13.5rem changes if the words do.
            // What is typed stays `body`, so phones don't zoom in on focus.
            className={`min-h-14 w-full rounded-full border border-border-strong bg-surface pl-[48px] text-body text-ellipsis text-foreground outline-none placeholder:text-body-sm placeholder:text-muted focus:border-2 focus:border-accent focus:pl-[47px] @max-[calc(13.5rem+68px)]:focus:placeholder:text-transparent ${hasText ? "pr-[52px] focus:pr-[51px]" : "pr-[16px] focus:pr-[15px]"}`}
          />
          {hasText ? (
            // Round, so its pressed fill stays inside the pill's end.
            <button
              type="button"
              aria-label="Clear search"
              onClick={clearAndFocus}
              className={`absolute top-1/2 right-[4px] flex size-[48px] -translate-y-1/2 items-center justify-center rounded-full text-muted ${PRESS} ${FOCUS}`}
            >
              <CloseIcon size={20} />
            </button>
          ) : null}
        </div>
      </div>

      <DeletedLine owner={owner} className="px-4 pt-3 md:px-0" />
      {notice}
      {invitation ? <div hidden={hasText}>{invitation}</div> : null}

      {/* Written once each time a search settles. Never the query, never while typing. */}
      <p role="status" className="sr-only">
        {state.announcement}
      </p>

      <div aria-busy={state.pending ? true : undefined}>
        {state.view.kind === "recent" ? children(slow) : <SearchView owner={owner} search={search} slow={slow} now={now} timeZone={timeZone} onClear={clearAndFocus} onRetry={retryAndFocus} />}
      </div>
    </>
  );
}

type SearchViewProps = { owner: string; search: Search; slow: boolean; now: number; timeZone: string | undefined; onClear(): void; onRetry(): void };

/** What shows in place of the home list while a search is on screen. */
function SearchView({ owner, search, slow, now, timeZone, onClear, onRetry }: SearchViewProps) {
  const { view, pending } = search.state;
  const results = view.kind === "results" ? view.items : NO_ITEMS;
  // A result is a row of home: what the item page has since seen of it shows
  // here too, and a row it deleted is gone, without searching again.
  const found = useSeen(owner, results);
  useReturnFocus(owner, results);
  // A delete empties the status rather than counting again (USE-214).
  const { drawn } = search;
  useEffect(() => {
    drawn(results, found.length);
  }, [drawn, results, found.length]);
  if (view.kind === "recent") return null;

  if (view.kind === "results" && found.length > 0) {
    return (
      // The bottom space keeps the floating Save button off the last row.
      <section className="pb-24 md:pb-10">
        <SectionLabel>{slow ? SEARCHING_LABEL : (resultsLabel({ ...view, items: found }) ?? "")}</SectionLabel>
        {/* The server's order, best first. Not sorted again here. */}
        <ul>
          {found.map((item) => (
            <ItemRow key={item.id} item={item} now={now} timeZone={timeZone} reason={reasonLine(item)} firstFrame />
          ))}
        </ul>
        {view.more ? <p className="px-4 pt-4 text-body-sm text-muted md:px-0">These are the 50 best matches. More items matched, so add a word to narrow it down.</p> : null}
      </section>
    );
  }

  // Too many searches (USE-116) is the error block with its own words, and
  // for the day it has no "Try again".
  // Tuckaway is busy (USE-162) is the same block with the busy words, and "Try again".
  const failed =
    view.kind === "error" && view.slowDown
      ? searchSlowDownView(view.slowDown, { timeZone })
      : view.kind === "error" && view.busy
        ? { heading: BUSY_HEADING, paragraph: BUSY_PARAGRAPH, retry: true }
        : { heading: "Search didn't work", paragraph: "Check your connection and try again.", retry: true };

  return (
    <>
      {slow ? <SectionLabel>{SEARCHING_LABEL}</SectionLabel> : null}
      <section className="px-4 pt-8 pb-24 md:px-0 md:pb-10">
        {/* Results whose only match was deleted in this visit are "No matches" too. */}
        {view.kind === "none" || view.kind === "results" ? (
          <>
            {/* Focused, without an outline, when the only match was deleted. */}
            <h2 {...{ [RETURN_FOCUS_FALLBACK]: "" }} tabIndex={-1} className="font-serif text-heading font-medium outline-none">
              No matches
            </h2>
            <p className="mt-3 text-body-sm text-muted">Try fewer words or a different spelling. Search doesn&apos;t fix typing mistakes.</p>
            <p className="mt-3 text-body-sm text-muted">
              Pictures saved without a note can only be found once they&apos;ve been described. A picture marked &quot;Not analyzed&quot; is never described, so add a note when you
              save one.
            </p>
            <Button variant="text" onClick={onClear} className="mt-2">
              Clear search
            </Button>
          </>
        ) : view.kind === "error" ? (
          <>
            <h2 className="font-serif text-heading font-medium">{failed.heading}</h2>
            <p className="mt-3 text-body-sm text-muted">{failed.paragraph}</p>
            <div className="mt-5 flex flex-col items-start gap-1">
              {/* As wide as its label, as the design gives it here. */}
              {!failed.retry ? null : (
                <Button variant="outlined" onClick={onRetry} disabled={pending !== null || search.state.slowed !== null} className="w-auto!">
                  Try again
                </Button>
              )}
              <Button variant="text" onClick={onClear}>
                Clear search
              </Button>
            </div>
          </>
        ) : (
          <>
            <p data-fade-in className="flex items-start gap-2 text-label text-danger">
              <BesideLine>
                <ErrorIcon />
              </BesideLine>
              <span>You&apos;ve been signed out. Sign in again to search.</span>
            </p>
            {/* A plain link, so the sign-in page loads as a new document. */}
            <a href={SIGN_IN_PATH} className={TEXT_LINK}>
              Sign in again
            </a>
          </>
        )}
      </section>
    </>
  );
}
