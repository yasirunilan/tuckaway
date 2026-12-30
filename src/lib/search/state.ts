import { BUSY_HEADING } from "@/lib/auth/busy-words";
import type { SlowDown } from "@/lib/limits/slow-down";

import { cleanQuery } from "./query";
import type { SearchItem, SearchPage } from "./types";

// What the search box and its results hold in the browser, as one value
// changed by one pure function. Like the list, it is held for one account:
// `searchFor` is asked on every render and answers with an empty search the
// moment the account changes. It lives in memory only. The query is never
// written to the address, to storage or into an announcement.

/** A search starts this long after the last keystroke. */
export const SEARCH_PAUSE_MS = 400;
/** A request that takes longer than this says "Searching…". A faster one changes nothing until its answer. */
export const SEARCHING_LABEL_MS = 300;
/** Typing searches from this many characters. Enter searches from one. */
export const MIN_TYPED_LENGTH = 2;

export const SEARCHING_LABEL = "Searching…";
const CLEARED = "Search cleared. Showing recent items.";

export type SearchView =
  /** No search is showing: the home list is. */
  | { kind: "recent" }
  | { kind: "results"; query: string; items: SearchItem[]; more: boolean }
  | { kind: "none"; query: string }
  /**
   * It did not work. `slowDown`: it was turned away for the account's request limits (USE-116).
   * `busy`: Tuckaway is busy (USE-162); "Try again" sends the same query, and nothing is held back.
   */
  | { kind: "error"; query: string; slowDown?: SlowDown; busy?: true }
  | { kind: "signed_out"; query: string };

export type SearchState = {
  /** Whose search this is. */
  owner: string;
  /** What the box holds, exactly as typed. */
  text: string;
  /** What is on screen below the box. It stays while a newer search is on its way. */
  view: SearchView;
  /** The search in flight, and whether it has taken long enough to say so. */
  pending: { query: string; slow: boolean } | null;
  /**
   * Whether the label reads "Searching…". It starts when a request has been
   * slow and lasts until a reply for the newest query settles, across the
   * pauses between one request and the next while typing goes on.
   */
  searching: boolean;
  /** Read out by screen readers when it changes. Never holds the query. */
  announcement: string;
  /**
   * Search was turned away for the account's request limits (USE-116), and
   * nothing is sent until this ends: for a minute until `resume`, for the day
   * until the page is loaded again. Each refused search would still count
   * towards the day.
   */
  slowed: SlowDown | null;
  /**
   * The text the box held when home was left with this search (`leave`,
   * USE-249). While the box still holds it, the pause after typing doesn't
   * search it: coming back sends nothing by itself. Null once it is typed over
   * or cleared.
   */
  leftWith: string | null;
};

/** What a finished request hands over: rows, or why there are none to show. */
export type SearchOutcome = SearchPage | "signed_out" | "session_busy" | { slowDown: SlowDown } | null;

export type SearchAction =
  | { type: "type"; text: string }
  | { type: "start"; query: string }
  | { type: "slow"; query: string }
  | { type: "settle"; query: string; outcome: SearchOutcome }
  /**
   * A reply, to this query or to one given up since, turned search away for
   * the account's request limits. It holds whatever was asked.
   */
  | { type: "refused"; slowDown: SlowDown }
  /** A minute's refusal is over: the text in the box is searched once more. */
  | { type: "resume" }
  | { type: "clear" }
  /**
   * `count` of `results` are drawn: rows deleted in this visit leave the
   * results without searching again (USE-214).
   */
  | { type: "drawn"; results: SearchItem[]; count: number }
  /**
   * Home is left, or made again from its copy (USE-249): the search on its
   * way is given up, its rows are never drawn, and the text in the box is
   * not searched again by itself.
   */
  | { type: "leave" };

export function startSearch(owner: string): SearchState {
  return { owner, text: "", view: { kind: "recent" }, pending: null, searching: false, announcement: "", slowed: null, leftWith: null };
}

/** The state to use for `owner`: what is held if it is theirs, otherwise an empty search. */
export function searchFor(held: SearchState, owner: string): SearchState {
  return held.owner === owner ? held : startSearch(owner);
}

/**
 * The same words twice in a row would not be read out the second time,
 * because nothing changed. A trailing no-break space makes the second one a
 * change that cannot be seen or heard.
 */
function announce(now: string, text: string): string {
  return now === text ? `${text} ` : text;
}

const length = (query: string) => Array.from(query).length;

/** The query the view on screen answers, or null for the home list. */
function viewQuery(view: SearchView): string | null {
  return view.kind === "recent" ? null : view.query;
}

function settled(query: string, outcome: SearchOutcome): { view: SearchView; say: string } {
  if (outcome === "signed_out") return { view: { kind: "signed_out", query }, say: "You've been signed out" };
  if (outcome === null) return { view: { kind: "error", query }, say: "Search didn't work" };
  if (outcome === "session_busy") return { view: { kind: "error", query, busy: true }, say: BUSY_HEADING };
  if ("slowDown" in outcome) {
    return { view: { kind: "error", query, slowDown: outcome.slowDown }, say: outcome.slowDown.forTheDay ? "Too many searches today" : "Too many searches" };
  }
  if (outcome.items.length === 0) return { view: { kind: "none", query }, say: "No matches" };
  const view: SearchView = { kind: "results", query, items: outcome.items, more: outcome.more };
  if (outcome.more) return { view, say: "Best 50 matches shown. More items matched." };
  const count = outcome.items.length;
  if (allLoose(outcome.items)) return { view, say: `${NO_CLOSE_MATCHES}. ${count === 1 ? "1 item" : `${count} items`} might be similar in meaning.` };
  return { view, say: matches(count) };
}

const matches = (count: number) => (count === 1 ? "1 match" : `${count} matches`);

const NO_CLOSE_MATCHES = "No close matches";

/** Every row was found by meaning alone, and only just (USE-92): the rows are shown, and not called matches. */
const allLoose = (items: SearchItem[]) => items.length > 0 && items.every((item) => item.match.loose);

export function searchReducer(now: SearchState, action: SearchAction): SearchState {
  switch (action.type) {
    case "type": {
      const query = cleanQuery(action.text);
      if (query === "") {
        // Deleting the text is one of the ways of clearing a search.
        const cleared = now.view.kind !== "recent";
        return { ...now, text: action.text, view: { kind: "recent" }, pending: null, searching: false, announcement: cleared ? announce(now.announcement, CLEARED) : now.announcement, leftWith: null };
      }
      // While search is turned away, nothing is sent: what is typed shows the
      // same refusal at once, for the text now in the box.
      if (now.slowed) return { ...now, text: action.text, view: { kind: "error", query, slowDown: now.slowed }, pending: null, searching: false, leftWith: null };
      // What is on screen stays until its replacement arrives, unless no
      // replacement is coming: one character is not searched until Enter.
      const keep = viewQuery(now.view) === query || length(query) >= MIN_TYPED_LENGTH;
      const next = {
        ...now,
        text: action.text,
        view: keep ? now.view : { kind: "recent" as const },
        // An answer to a query that is no longer in the box is thrown away.
        pending: now.pending?.query === query ? now.pending : null,
        // Typing, even back to the same text, is a search asked for.
        leftWith: null,
      };
      // Once "Searching…" is showing it stays while a reply is still to come:
      // for the query in flight, or for the one typing is about to send. It
      // does not drop back to the old label in the pause between the two.
      return { ...next, searching: now.searching && (next.pending !== null || queryToSearch(next) !== null) };
    }
    case "start":
      if (now.slowed || action.query === "" || action.query !== cleanQuery(now.text)) return now;
      // A search that follows one already said to be slow is slow from the start.
      return { ...now, pending: { query: action.query, slow: now.searching } };
    case "slow":
      return now.pending?.query === action.query && !now.pending.slow ? { ...now, pending: { ...now.pending, slow: true }, searching: true } : now;
    case "settle": {
      if (now.pending?.query !== action.query) return now;
      const { view, say } = settled(action.query, action.outcome);
      const slowed = action.outcome !== null && typeof action.outcome === "object" && "slowDown" in action.outcome ? action.outcome.slowDown : now.slowed;
      return { ...now, view, pending: null, searching: false, announcement: announce(now.announcement, say), slowed };
    }
    case "refused": {
      // Held already: the refusal that ends later holds, and nothing more is said.
      if (now.slowed) return { ...now, slowed: laterRefusal(now.slowed, action.slowDown) };
      const query = cleanQuery(now.text);
      const say = action.slowDown.forTheDay ? "Too many searches today" : "Too many searches";
      // What is in the box gets the refusal, whichever search the reply was for.
      const view: SearchView = query === "" ? now.view : { kind: "error", query, slowDown: action.slowDown };
      return { ...now, view, pending: null, searching: false, slowed: action.slowDown, announcement: announce(now.announcement, say) };
    }
    case "resume":
      // Only a minute ends by itself; the day lasts until the page is loaded again.
      return now.slowed && !now.slowed.forTheDay ? { ...now, slowed: null } : now;
    case "clear": {
      if (now.text === "" && now.view.kind === "recent" && now.pending === null) return now;
      return { ...now, text: "", view: { kind: "recent" }, pending: null, searching: false, announcement: announce(now.announcement, CLEARED), leftWith: null };
    }
    case "drawn": {
      // A delete is heard as "Item deleted." alone, as on home. A new count
      // would be read out before it, so the status is emptied instead, which
      // is not read out, and never holds a count the count line no longer
      // shows. The best 50 stay true, and results since replaced are not on
      // screen. The next search that settles fills it as usual.
      if (now.view.kind !== "results" || now.view.items !== action.results || now.view.more) return now;
      if (action.count === now.view.items.length || now.announcement === "") return now;
      return { ...now, announcement: "" };
    }
    case "leave":
      // The reply is still read: a refusal in it holds (USE-116). `settle`
      // needs `pending`, so its rows are dropped.
      return { ...now, pending: null, searching: false, leftWith: now.text };
  }
}

/** Of two refusals, the one that holds longer: the day's, or else the minute that ends later. */
function laterRefusal(a: SlowDown, b: SlowDown): SlowDown {
  if (a.forTheDay !== b.forTheDay) return a.forTheDay ? a : b;
  return Date.parse(b.resetsAt) > Date.parse(a.resetsAt) ? b : a;
}

/**
 * The query to search for once the typing pause has passed, or null. Two
 * characters or more, not the query already answered (or already failed:
 * that one is tried again by a press, not by itself), and not the one in
 * flight.
 */
export function queryToSearch(state: SearchState): string | null {
  if (state.slowed) return null;
  const query = cleanQuery(state.text);
  if (length(query) < MIN_TYPED_LENGTH) return null;
  if (state.pending?.query === query) return null;
  // Once a minute's refusal is over, the text it was shown for is searched once more.
  if (state.view.kind === "error" && state.view.slowDown && !state.view.slowDown.forTheDay && state.view.query === query) return query;
  // Home was left with this text in the box: it is searched again only when asked (USE-249).
  if (state.leftWith === state.text) return null;
  if (viewQuery(state.view) === query) return null;
  return query;
}

/**
 * The query Enter searches for at once, or null. One character is enough.
 * A query whose rows or "no matches" are on screen is not sent again; one
 * that failed is.
 */
export function queryToSubmit(state: SearchState): string | null {
  if (state.slowed) return null;
  const query = cleanQuery(state.text);
  if (query === "" || state.pending?.query === query) return null;
  const answered = state.view.kind === "results" || state.view.kind === "none";
  return answered && viewQuery(state.view) === query ? null : query;
}

/**
 * The query "Try again" sends: the one that failed, unless it is already on
 * its way. Not one turned away for the day: nothing would let it in before
 * the time on screen (USE-116).
 */
export function queryToRetry(state: SearchState): string | null {
  if (state.view.kind !== "error" || state.pending !== null || state.slowed || state.view.slowDown?.forTheDay) return null;
  return state.view.query;
}

/**
 * What a press of "Try again" does, in this order. The button is disabled
 * while the query is in flight and removed when it settles, so the focus is
 * moved to the search box first and is never left on a button that is going.
 */
export function retryFromButton(box: { focus(): void } | null, retry: () => void): void {
  box?.focus();
  retry();
}

/** The section label for a search view, or null when the view has none. The home list names its own. */
export function resultsLabel(view: SearchView): string | null {
  if (view.kind !== "results") return null;
  if (view.more) return "Best 50 matches";
  return allLoose(view.items) ? NO_CLOSE_MATCHES : matches(view.items.length);
}

/**
 * The search as home's copy holds it once the router has let home go
 * (src/lib/items/kept-home.ts, USE-249): the text exactly as typed, what was
 * below the box, and the refusal it held. Never the search on its way,
 * "Searching…" or the announcement. `leftAt` is when home was last left with
 * it; there is none while home is shown.
 */
export type KeptSearch = { text: string; view: SearchView; slowed: SlowDown | null; leftAt?: number };

export function keptSearch(state: Pick<SearchState, "text" | "view" | "slowed">): KeptSearch {
  return { text: state.text, view: state.view, slowed: state.slowed };
}

/**
 * The search of a home made again from its copy, for `owner`: as it was
 * left, given up (`leave`), with `held`, the refusal that holds the
 * account's search now or came after home was left
 * (src/lib/search/refusal.ts), applied as any refusal is. One that came after
 * home was left, in reply to the search given up, then shows for the text in
 * the box, as on a kept home. If its minute is over, the text is searched
 * once after the usual pause, as there too (USE-326). Nothing is
 * announced: the status region starts empty.
 */
export function searchFromKept(owner: string, kept: KeptSearch, held: SlowDown | null): SearchState {
  const left = searchReducer({ ...startSearch(owner), text: kept.text, view: kept.view, slowed: kept.slowed }, { type: "leave" });
  const refused = held ? searchReducer(left, { type: "refused", slowDown: held }) : left;
  return { ...refused, announcement: "" };
}

/** Whether a search is in the box or on screen, so that "home" means "back to the list". */
export function isSearching(state: SearchState): boolean {
  return state.text !== "" || state.view.kind !== "recent" || state.pending !== null;
}
