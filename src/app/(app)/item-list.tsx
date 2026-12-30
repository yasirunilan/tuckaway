"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentProps, type RefObject } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button, TEXT_LINK } from "@/components/button";
import { ClockIcon, ErrorIcon } from "@/components/icons";
import type { PlayTestLinks } from "@/lib/android/play-test";
import { BUSY_MORE_TEXT } from "@/lib/auth/busy-words";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { estimateDays, pausedNow } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";
import type { ImportBacklog } from "@/lib/import/backlog";
import type { AiNoteFacts } from "@/lib/guide/ai-note";
import { arrivalsOf, sameIds } from "@/lib/items/arrivals";
import type { DataBudget } from "@/lib/limits/data-budget";
import { fetchAgain, fetchMore, type LoadedPage } from "@/lib/items/client";
import { keepHome, keptHome, noteHomeLeft, noteHomeSearch, type Around } from "@/lib/items/kept-home";
import { appendPage, listFor, rowsOf, setMore, startList, turnAway, withFirstPage, type ListState } from "@/lib/items/list-state";
import { clearDeletedNotice, deletedNoticeFor, itemPath, newToHome, noteDrawn, noteHomeRead, openedToKeep, seenBefore, seenFor, watchSeen, type SeenRow } from "@/lib/items/opened";
import type { ItemsPage, ListItem } from "@/lib/items/summary";
import { itemDataText, type SlowDown } from "@/lib/limits/slow-down";
import { addedFor } from "@/lib/save/state";
import { SEARCHING_LABEL, type KeptSearch, type SearchState } from "@/lib/search/state";
import { isNothingKept } from "@/lib/share/kept";

import { floatingSaveRoomKept } from "./add-control";
import { AllowanceNotice, ImagesPaused } from "./allowance-notice";
import { PausedNotice, ReadingPaused } from "./budget-notice";
import { ImportRow } from "./import-row";
import { DeletedLine, ItemRow, RETURN_FOCUS_FALLBACK, SectionLabel, useClearDeletedOnLeave, useReturnFocus, useSeen } from "./item-row";
import { KeepFocusClearOfSave } from "./keep-focus-clear";
import { useHomeShares } from "./kept-shares";
import { focusStillOn } from "./line-focus";
import { ListSkeleton } from "./list-skeleton";
import { useRegion } from "./live-region";
import { firstNewRow, useMoreSaid } from "./more-said";
import { NotSavedYet } from "./not-saved-yet";
import { PlayTestInvitation } from "./play-test-invitation";
import { ReviewNotice } from "./review-notice";
import { RowDeletes, useCloseRows } from "./row-delete";
import { useSave } from "./save-provider";
import { SearchArea } from "./search";
import { useSheetOverHome } from "./sheet-over-home";
import { SlowDownLine } from "./slow-down-line";
import { StaleNotice } from "./stale-notice";
import { TurnedAwayLine, useSayTurnedAway } from "./turned-away";
import { useWaitingRows } from "./waiting-rows";
import { WaysToSave } from "./ways-to-save";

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

/**
 * The rows saved in this visit that belong to `owner`. Telling the shared
 * state whose list is on screen empties it of anyone else's; until that has
 * happened, `addedFor` already hands back nothing of theirs.
 */
function useAdded(owner: string): ListItem[] {
  const { state, dispatch } = useSave();
  useEffect(() => dispatch({ type: "claim", owner }), [dispatch, owner]);
  return addedFor(state, owner);
}

const NO_ARRIVALS: ReadonlySet<string> = new Set();

/**
 * The rows of `items` that have just arrived at the top of home
 * (`arrivalsOf`), which start on the tint (docs/DESIGN.md, look A's moment 6),
 * until the rows change again. None in the first rows drawn, whether the
 * server's or those of a home made again on Back. A row reads this as it is
 * first drawn, and has its tint only once (`useArrivalTint`).
 */
function useArrivals(items: readonly ListItem[]): ReadonlySet<string> {
  const ids = items.map((item) => item.id);
  const [drawn, setDrawn] = useState<{ ids: readonly string[]; arrived: ReadonlySet<string> }>(() => ({ ids, arrived: NO_ARRIVALS }));
  if (sameIds(drawn.ids, ids)) return drawn.arrived;
  const now = { ids, arrived: arrivalsOf(drawn.ids, ids) };
  setDrawn(now);
  return now.arrived;
}

/** What the guide's AI note says when the server sent nothing for it, as in tests: the setting not known, no policy link. */
const UNKNOWN_GUIDE: AiNoteFacts = { skipAi: null, searchSendsQueries: false, privacyUrl: null };

type EmptyStateProps = {
  owner: string;
  guide: AiNoteFacts;
  reviewAccount?: boolean;
  /** Shares this phone keeps, or null for none (USE-402). */
  shares: Pick<ComponentProps<typeof NotSavedYet>, "shares" | "now" | "timeZone" | "onDismiss"> | null;
  /** Home's read was turned away: something may be saved after all (USE-303). */
  turnedAway: SlowDown | null;
  onTurnedAwaySeen: ComponentProps<typeof TurnedAwayLine>["onSeen"];
};

/**
 * Home with nothing in it: the guide (USE-107), whenever the library is
 * empty, for a new account and after the last item is deleted alike. Nothing
 * is stored to know whether it was seen.
 */
function EmptyState({ owner, guide, reviewAccount = false, shares, turnedAway, onTurnedAwaySeen }: EmptyStateProps) {
  // The same test DeletedLine draws its line by, on the server and in the browser.
  const deleted = useSyncExternalStore(
    watchSeen,
    () => deletedNoticeFor(owner) !== null,
    () => deletedNoticeFor(owner) !== null,
  );
  return (
    <>
      {/* When the last item was just deleted. */}
      <DeletedLine owner={owner} className="px-6 pt-6 md:px-0" />
      {/* The shared review account's notice (USE-110), as on a list: 24px below the top bar, or 16px below "Item deleted.". */}
      {reviewAccount ? <ReviewNotice className={`px-6 md:px-0 ${deleted ? "pt-4" : "pt-6"}`} /> : null}
      {/* 24px below the top bar, or 16px below what is above it, as is the next line. */}
      {shares ? <NotSavedYet {...shares} overGuide className={`px-6 md:px-0 ${deleted || reviewAccount ? "pt-4" : "pt-6"}`} /> : null}
      {turnedAway ? <TurnedAwayLine key={turnedAway.at} slowDown={turnedAway} onSeen={onTurnedAwaySeen} className={`px-6 md:px-0 ${deleted || reviewAccount || shares ? "pt-4" : "pt-6"}`} /> : null}
      {/* 40px below the top bar, or 24px below any of the lines above. The bottom space keeps the floating Save button off the last button. */}
      <section className={`px-6 pb-24 md:px-0 md:pb-10 ${deleted || reviewAccount || shares || turnedAway ? "pt-6" : "pt-10"}`}>
        {/* Focused, without an outline, when the last row was deleted and nothing else is left to focus. */}
        <h2 {...{ [RETURN_FOCUS_FALLBACK]: "" }} tabIndex={-1} className="font-serif text-heading font-medium outline-none">
          Save your first item
        </h2>
        <WaysToSave facts={guide} place="home" />
      </section>
    </>
  );
}

type ItemListProps = {
  /** Whose list this is, from the server. Everything held here is held for them only. */
  owner: string;
  initial: ItemsPage;
  serverNow: number;
  /** Imported images waiting to be read, drawn as one row first under "Recent" (USE-24). Null when none wait, left out when it could not be read. */
  importBacklog?: ImportBacklog | null;
  /** The daily AI ceiling as the server last saw it (USE-38). Null when it could not be read. */
  budget?: BudgetStatus | null;
  /** The image allowance as the server last saw it (USE-166). Null when it could not be read. */
  dataBudget?: DataBudget | null;
  /** What the guide's AI note rests on (USE-107), as the server knew it when home was drawn. */
  guide?: AiNoteFacts;
  /** The links of the invitation to the Play test (USE-174), when the server drew it. Never on the guide. */
  playTest?: PlayTestLinks | null;
  /** Whether this is the shared review account (USE-110): its notice comes first, on the list and on the guide. */
  reviewAccount?: boolean;
  /** Whether this deployment keeps backups (USE-47), for the confirmation a row's Delete opens (USE-214). */
  backups?: boolean;
  /** For tests: the search to start from. In the app a search always starts empty. */
  search?: SearchState;
};

/**
 * The home list, or the out-of-date notice in its place. The list itself is a
 * separate component so that it is taken down, with every row it holds, the
 * moment the notice goes up.
 */
export function ItemList(props: ItemListProps) {
  const { state, dispatch } = useSave();
  // A row's delete found the session is another account's: the notice says nothing was deleted.
  const [notDeleted, setNotDeleted] = useState(false);
  if (state.stale) return <StaleNotice home notDeleted={notDeleted} />;
  return (
    <RowDeletes
      owner={props.owner}
      backups={props.backups === true}
      onAccountChanged={() => {
        setNotDeleted(true);
        dispatch({ type: "account_changed" });
      }}
    >
      <LoadedList {...props} />
    </RowDeletes>
  );
}

/**
 * Reads home's list again and resolves once that is over. What `withAnswer`
 * gives back is called as the answer is taken, or as there is none, so that
 * both are drawn at once; not once home is left. `broughtBack`: the browser
 * itself has just brought home back, with its whole document.
 */
type ReadList = (withAnswer: () => Promise<() => void>, broughtBack?: boolean) => Promise<void>;

/**
 * Asks the server for what is saved now when home is shown again with
 * `held`, and hands it to `onPage`. True while it waits for the answer.
 *
 * The router keeps home, hidden, and Back shows it as it was left without
 * asking for anything (USE-154). React runs a layout effect again when it
 * shows a page, so this asks once each time home is shown. A home that the
 * router has let go of is made again on Back, from a page it has drawn
 * before (`newToHome`): it starts from the list it held (USE-193), and asks
 * too. A link to home brings a newer page with it (`serverNow`), and then
 * nothing is asked. A home that the browser
 * itself kept, with its whole document, asks too, once `readList` tells
 * that it is back (`useHomeShares`). With no answer, when
 * Tuckaway is busy or when signed out, home stays as it is; `onTurnedAway`
 * hears a refusal for the account's request limits (USE-303). `onPage` is handed the rows saved in this
 * visit as they were when home asked: the server had those that it had
 * stored by then. And what the item page had seen by then, which the answer
 * is newer than, and the item the person opened, when this is the Back from
 * it (USE-161). `onRead` hears when it asks, and the page when the answer
 * comes, or null when none was taken: home's asks about its waiting rows wait
 * for it (USE-336).
 *
 * `readList` also asks once more while home is shown, for shares that the
 * share worker has saved (USE-402), after an ask that is still out: the answer
 * to that one can be from before the save, and must not come last. It is no
 * answer that home waits for: `asking` stays as it is.
 */
function useFirstPageAgain(
  owner: string,
  serverNow: number,
  held: ListState,
  added: readonly ListItem[],
  onPage: (page: LoadedPage, saved: readonly ListItem[], seen: ReadonlyMap<string, SeenRow>, opened: string | null) => void,
  onTurnedAway: (slowDown: SlowDown) => void,
  onRead: { started(): void; settled(page: LoadedPage | null): void },
): { asking: boolean; readList: ReadList } {
  const { dispatch } = useSave();
  const [asking, setAsking] = useState(false);
  const latest = useRef({ held, added, onPage, onTurnedAway, onRead });
  useLayoutEffect(() => {
    latest.current = { held, added, onPage, onTurnedAway, onRead };
  });

  const again = useRef<ReadList | null>(null);
  useLayoutEffect(() => {
    let current = true;
    async function ask(asShown: boolean, withAnswer?: Parameters<ReadList>[0]) {
      if (asShown) setAsking(true);
      latest.current.onRead.started();
      const saved = latest.current.added;
      // The answer is newer than what the item page has seen so far, but not
      // always than what it sees from now on, such as the reply to a
      // correction saved as Back was pressed (USE-161).
      const seen = seenFor(owner);
      // The item the person opened, when this is the Back from it. Read as
      // home asks: under StrictMode it asks twice, and drops the first answer.
      const opened = openedToKeep();
      // Once home is left, no further page is read.
      const read = async (input: string, init: RequestInit) => (current ? fetch(input, init) : Promise.reject(new Error("home was left")));
      const page = await fetchAgain(read, owner, latest.current.held);
      // Taken or not, this was the answer to the Back from the item: a later
      // Back, as from another page, keeps its row no longer.
      if (opened) noteHomeRead(opened.shown);
      const drawWith = withAnswer ? await withAnswer() : null;
      // Home was left meanwhile, or a newer page came: the next showing asks again.
      if (!current) return;
      if (asShown) setAsking(false);
      drawWith?.();
      const taken = page !== null && typeof page === "object" && "items" in page ? page : null;
      // The page is taken down for another account: nothing more is asked.
      if (page === "account_changed") return dispatch({ type: "account_changed" });
      if (taken) latest.current.onPage(taken, saved, seen, opened?.id ?? null);
      if (page !== null && typeof page === "object" && "slowDown" in page) latest.current.onTurnedAway(page.slowDown);
      latest.current.onRead.settled(taken);
    }
    // The asks that are out.
    let out: Promise<unknown> = Promise.resolve();
    const askAsShown = (withAnswer?: Parameters<ReadList>[0]) => {
      const next = ask(true, withAnswer);
      out = Promise.allSettled([out, next]);
      return next;
    };
    again.current = async (withAnswer, broughtBack = false) => {
      if (broughtBack) return askAsShown(withAnswer);
      const next = out.then(() => (current ? ask(false, withAnswer) : undefined));
      out = next.catch(() => {});
      await next;
    };

    if (newToHome(owner, serverNow)) {
      noteDrawn(owner, serverNow);
      // Home was read for a link: a later Back keeps the opened row no longer (USE-161).
      noteHomeRead();
    } else void askAsShown();
    return () => {
      current = false;
      again.current = null;
      setAsking(false);
    };
  }, [owner, serverNow, dispatch]);

  const readList = useCallback<ReadList>(async (withAnswer, broughtBack) => again.current?.(withAnswer, broughtBack), []);
  return { asking, readList };
}

/** What came with a page for `owner`. What could not be read stays as `known` has it. */
function aroundFrom(page: LoadedPage, owner: string, known: Around | null): Around {
  const before = known?.owner === owner ? known : null;
  return {
    owner,
    importBacklog: page.importBacklog === undefined ? (before?.importBacklog ?? null) : page.importBacklog,
    budget: page.budget ?? before?.budget ?? null,
    importPace: page.budget ? page.budget.importPace : before?.importPace,
    dataBudget: page.dataBudget ?? before?.dataBudget ?? null,
  };
}

/** What was saved in this visit and the server has not sent yet, then what it sent, newest first. */
function LoadedList({
  owner,
  initial,
  serverNow,
  importBacklog: firstBacklog,
  budget: firstBudget,
  dataBudget: firstDataBudget,
  guide = UNKNOWN_GUIDE,
  playTest = null,
  reviewAccount = false,
  search,
}: ItemListProps) {
  const { dispatch } = useSave();
  const added = useAdded(owner);
  const { now, timeZone } = useClock(serverNow);
  /** What the server drew home with. */
  const first: LoadedPage = { ...initial, importBacklog: firstBacklog, budget: firstBudget ?? undefined, dataBudget: firstDataBudget ?? undefined };
  // A home that the router let go of, made again by Back or Forward from a
  // page it has drawn before, starts from what it held (USE-193, USE-249):
  // the rows, what the item page had seen of them, what shows around them and
  // the search, all together or none of them. In this first render, never in
  // an effect: the browser puts the view back right after it, as for a kept
  // home, so the page must have the same height by then. A link to home
  // brings a newer page, and starts fresh.
  const [kept] = useState(() => (newToHome(owner, serverNow) ? null : keptHome(owner)));
  const [held, setHeld] = useState(() => kept?.list ?? startList(owner, first, added));
  // Not `held` as it is: if it was filled for another account, it is not drawn.
  const list = listFor(held, owner, first);
  const loaded = rowsOf(list, added);
  // What the item page saw of a row before the server sent it: the server's
  // is newer. Not so when home is made again from a page it has drawn before,
  // unless it kept what it had.
  const [older, setOlder] = useState(() => kept?.older ?? seenBefore(new Map(), newToHome(owner, serverNow) ? seenFor(owner) : new Map(), initial.items));
  // Without the rows of items deleted in this visit.
  const items = useSeen(owner, loaded, older);
  const arrivals = useArrivals(items);
  // The answers to home shown again that changed it: focus that one of them takes away moves at once (USE-188).
  const [answers, setAnswers] = useState(0);
  useClearDeletedOnLeave();
  // The invitation to the Play test (USE-174) keeps the links home was first
  // drawn with: home's data read again mid-visit does not take it away.
  const [invitationLinks] = useState(playTest);
  // "Show more" keeps the budget up to date too: its reply carries it while a
  // row waits, and the image allowance always (USE-166).
  const [heldAround, setAround] = useState(() => kept?.around ?? aroundFrom(first, owner, null));
  const around = heldAround.owner === owner ? heldAround : aroundFrom(first, owner, null);
  const { importBacklog, budget, importPace, dataBudget } = around;
  // Only the server's word: never worked out here from the two numbers. It is
  // not ended by the clock: the notice stays until home is read again.
  const imagesPaused = dataBudget?.reached === true;

  /**
   * A newer first page has come: home shows what is saved now (USE-154).
   * After Back, `saved` are the rows saved in this visit and `seen` what the
   * item page had seen, as they were when home asked, and the row of
   * `opened`, the item the person comes back from, stays (USE-161).
   */
  function takeFirstPage(page: LoadedPage, by: "back" | "link", saved: readonly ListItem[] = added, seen = seenFor(owner), opened: string | null = null) {
    setReadAgain((count) => count + 1);
    setOlder((before) => seenBefore(before, seen, page.items));
    setHeld((before) => withFirstPage(before, owner, page, by, saved, opened));
    setAround((before) => aroundFrom(page, owner, before));
    if (by === "back") setAnswers((count) => count + 1);
  }
  // Home reading its list again closes an open row at once (USE-214). Not
  // while drawing, which a link to home does: the rows are closed after.
  const [readAgain, setReadAgain] = useState(0);
  const closeRows = useCloseRows();
  useEffect(() => {
    if (readAgain > 0) closeRows();
  }, [readAgain, closeRows]);
  // With home drawn again by the server, as for a link to home.
  const [takenAt, setTakenAt] = useState(serverNow);
  if (serverNow > takenAt) {
    setTakenAt(serverNow);
    takeFirstPage(first, "link");
  }
  // Copied each time it changes while home is shown, for a home made again
  // once the router has let this one go. A layout effect, never during render.
  useLayoutEffect(() => keepHome(owner, list, older, around), [owner, list, older, around]);
  const keepSearch = useCallback((next: KeptSearch) => noteHomeSearch(owner, next), [owner]);
  const leaveSearch = useCallback((at: number) => noteHomeLeft(owner, at), [owner]);
  // Home's one polite status region, outside the list, so it outlasts the
  // list drawn again or search results in its place (USE-336). It waits while
  // a sheet is open over home, which makes the rest of home inert.
  const [said, say] = useRegion(useSheetOverHome());
  const sayTurnedAway = useSayTurnedAway(list.turnedAway, say);
  // Home's waiting rows turn into their finished rows by themselves while it
  // is on screen (USE-336). The answers change only what is seen of a row:
  // never the list held, its cursor, or what keeps a row after Back.
  const watch = useWaitingRows({
    owner,
    items,
    budget,
    onBudget: (newer) => setAround((before) => ({ ...before, budget: newer })),
    onAccountChanged: () => dispatch({ type: "account_changed" }),
    say,
  });
  // Or in answer to this, when home is shown again. The asks about waiting rows wait for it.
  const { asking, readList } = useFirstPageAgain(owner, serverNow, list, added, (page, saved, seen, opened) => takeFirstPage(page, "back", saved, seen, opened), turnedAwayAgain, {
    started: () => watch.readStarted(),
    settled: (page) => watch.pageRead(page ? new Set(page.items.map((item) => item.id)) : null),
  });
  // Shares this phone keeps to be saved later (USE-402), from the phone and not from the server.
  const { shares, dismiss } = useHomeShares({ owner, readList, say });
  const sharesDrawn = isNothingKept(shares) ? null : { shares, now, timeZone, onDismiss: dismiss };
  // Home shown again does not show the guide before the server has
  // answered, unless the last item was deleted in this visit.
  const empty = items.length === 0 && !importBacklog;
  const skeleton = empty && asking && loaded.length === 0;
  useReturnFocus(owner, loaded, answers, skeleton, !empty || skeleton ? null : list.turnedAway ? "under a line" : "alone");
  // The user's own pause and "off" only while something waits: with nothing
  // pending there is nothing paused to explain. AI credit that has run out,
  // and the whole app's pause (USE-100), are shown to every signed-in user,
  // waiting or not, since they also turn search to keywords. A pause ends at
  // its time even if no reply says so.
  const waiting = importBacklog !== null || items.some((item) => item.status === "pending");
  const current = pausedNow(budget, now);
  // Imports held at 80%, the user's (USE-56) or the app's (USE-100), only
  // while imported images wait: everything else that waits is still read, so
  // there is nothing paused to explain.
  const importsOnly = current === "imports" || current === "app_imports";
  const paused = importsOnly ? (importBacklog ? current : null) : current === "credit" || current === "app" || waiting ? current : null;
  // The import row's estimate, from the counts home was last shown with: the
  // row does not refresh on its own, and nor does its estimate.
  // While the image allowance is reached the wait is set by it, not by that
  // estimate, so the row leaves its estimate out.
  const importDays = importBacklog && !imagesPaused ? estimateDays(importBacklog.waiting, importPace) : null;
  // "Show more", what can take its place, and whether it had focus when its
  // last answer came (USE-240).
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  /** Shown again, home was turned away: its rows stay, and a line says so (USE-303). */
  function turnedAwayAgain(slowDown: SlowDown) {
    // The day's line takes "Show more"'s place, and its focus when it has it.
    // Read as the answer comes: focus anywhere else stays where it is.
    const button = moreButtonRef.current;
    if (button !== null && document.activeElement === button) setEndLine({ slowDown, by: "back", takesFocus: true });
    // The day's line that a press brought while this was asked stays that
    // press's line, and keeps the focus it took.
    else if (slowDown.forTheDay) setEndLine((line) => (line?.slowDown.forTheDay ? { ...line, slowDown } : line));
    setHeld((current) => turnAway(listFor(current, owner, first), owner, slowDown));
    setAnswers((count) => count + 1);
  }
  // The refusal now at the end of the list that came in this showing of home,
  // to a press or to home's own read. A press's line takes focus if focus was
  // still on the button, or on nothing, and is said there otherwise
  // (USE-254). The read's is said by home's region, and takes focus only from
  // the button it replaces. One from before the list was last shown, by home
  // or after a search, does neither (USE-303).
  const [endLine, setEndLine] = useState<EndLine | null>(null);
  const forgetEndLine = useCallback(() => setEndLine(null), []);
  const signInAgainRef = useRef<HTMLAnchorElement>(null);
  const rowsRef = useRef<HTMLUListElement>(null);
  const moreHadFocus = useRef(false);
  // Whether some of it was on screen when that answer came (USE-258).
  const moreWasShown = useRef(false);
  // What was drawn last. An answer is the first drawing after "Loading…": an
  // answer dropped because the list started over meanwhile draws nothing, and
  // must not move focus later.
  const drawn = useRef({ items, loading: false });
  // An answer that takes "Show more" away while it has focus sends focus to
  // what took its place: the first row the last page brought, else the last
  // row, or "Sign in again". The day's line takes focus itself. An answer
  // that leaves it there as "Try again" may move the page instead, to keep it
  // clear of the floating Save button. In a layout effect, so focus or the
  // page moves in the same task as the change, before anything is painted.
  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = { items, loading: list.more === "loading" };
    if (!before.loading || list.more === "loading") return;
    const hadFocus = moreHadFocus.current;
    const wasShown = moreWasShown.current;
    moreHadFocus.current = false;
    moreWasShown.current = false;
    // "Couldn't load more." or the minute's line, above "Try again", which stays.
    if (list.more === "failed" || (typeof list.more === "object" && !list.more.forTheDay)) {
      if (wasShown) keepClearOfSave(moreButtonRef.current);
      return;
    }
    if (!hadFocus) return;
    if (list.more === "signed_out") {
      signInAgainRef.current?.focus();
      return;
    }
    if (list.nextCursor) return;
    const row = items[firstNewRow(before.items, items)] ?? items.at(-1);
    const path = row ? itemPath(row.id) : null;
    if (path) rowsRef.current?.querySelector<HTMLAnchorElement>(`li a[href="${path}"]`)?.focus();
  });

  async function showMore() {
    const cursor = list.nextCursor;
    if (!cursor || list.more === "loading") return;
    clearDeletedNotice();
    setHeld((current) => setMore(listFor(current, owner, first), owner, "loading"));
    const page = await fetchMore((input, init) => fetch(input, init), cursor, owner);
    if (page === "account_changed") {
      // Nothing from the reply is kept, and everything on screen goes.
      dispatch({ type: "account_changed" });
      return;
    }
    const newer = page && typeof page === "object" && "budget" in page ? page.budget : null;
    if (newer) setAround((before) => ({ ...before, budget: newer }));
    const allowance = page && typeof page === "object" && "dataBudget" in page ? page.dataBudget : null;
    if (allowance) setAround((before) => ({ ...before, dataBudget: allowance }));
    // A page carries its rows' states: the asks about waiting rows start their pace again from it (USE-336).
    if (page && typeof page === "object" && "items" in page) watch.answered();
    // Read as the answer comes: focus moved on while it loaded stays where it is.
    const pressed = moreButtonRef.current;
    moreHadFocus.current = pressed !== null && document.activeElement === pressed;
    // Read before the answer's line is drawn: a button below the screen isn't under the Save button.
    moreWasShown.current = pressed !== null && partlyOnScreen(pressed);
    if (page && typeof page === "object" && "slowDown" in page) setEndLine({ slowDown: page.slowDown, by: "press", takesFocus: page.slowDown.forTheDay && focusStillOn(pressed) });
    setHeld((current) => {
      // The list has started over meanwhile: this page does not follow it.
      if (current.nextCursor !== cursor) return current;
      if (page === "signed_out" || page === "session_busy") return setMore(current, owner, page);
      if (page && "slowDown" in page) return setMore(current, owner, page.slowDown);
      return page ? appendPage(current, owner, page) : setMore(current, owner, "failed");
    });
  }

  const region = (
    <p role="status" className="sr-only">
      {said}
    </p>
  );
  // An empty library has nothing to search, and no search box. Imported
  // images still waiting to be read are not nothing: they have their row.
  // When home was turned away, the guide's line is said, and leaves focus
  // clear of the floating Save button, as the list's does (USE-303).
  if (empty) {
    return (
      <>
        {skeleton ? <ListSkeleton /> : <EmptyState owner={owner} guide={guide} reviewAccount={reviewAccount} shares={sharesDrawn} turnedAway={list.turnedAway} onTurnedAwaySeen={sayTurnedAway} />}
        <KeepFocusClearOfSave loadingMore={false} />
        {region}
      </>
    );
  }

  // The spacing of the design: 16px under the search box, 20px above
  // "Recent". The image allowance's notice comes first, because it explains
  // the thumbnails on screen, and the AI's follows 16px below it (USE-166).
  const aiNotice =
    budget && paused ? (
      <PausedNotice budget={budget} paused={paused} now={now} inBrowser={timeZone === undefined} where={{ place: "home" }} className="mt-4 mb-5 px-4 md:px-3" />
    ) : null;
  const allowanceNotice =
    dataBudget && imagesPaused ? (
      <AllowanceNotice dataBudget={dataBudget} now={now} inBrowser={timeZone === undefined} className={aiNotice ? "mt-4 px-4 md:px-3" : "mt-4 mb-5 px-4 md:px-3"} />
    ) : null;
  // Shares that wait on this phone, and those that weren't saved, come before
  // both (USE-402): they may ask something of the person.
  const sharesNotice = sharesDrawn ? <NotSavedYet {...sharesDrawn} className={allowanceNotice || aiNotice ? "mt-4 px-4 md:px-3" : "mt-4 mb-5 px-4 md:px-3"} /> : null;
  // The shared review account's notice (USE-110) comes before them all: it
  // never changes during a visit, so the notices that come and go sit below
  // it, and it stays while a search is typed.
  const reviewNotice = reviewAccount ? <ReviewNotice className={sharesNotice || allowanceNotice || aiNotice ? "mt-4 px-4 md:px-3" : "mt-4 mb-5 px-4 md:px-3"} /> : null;
  const notice =
    reviewNotice || sharesNotice || allowanceNotice || aiNotice ? (
      <>
        {reviewNotice}
        {sharesNotice}
        {allowanceNotice}
        {aiNotice}
      </>
    ) : null;

  return (
    // Under "imports" every other row is still read, and keeps its spinner.
    <ReadingPaused value={paused !== null && !importsOnly}>
      <ImagesPaused value={imagesPaused}>
        <SearchArea
          owner={owner}
          now={now}
          timeZone={timeZone}
          initial={search}
          kept={kept?.search ?? undefined}
          onKeep={keepSearch}
          onLeave={leaveSearch}
          notice={notice}
          // After the notices, before "Recent" (USE-174).
          invitation={invitationLinks ? <PlayTestInvitation owner={owner} links={invitationLinks} current={playTest} afterNotice={notice !== null} /> : null}
        >
          {(searching) => (
            <RecentList
              list={list}
              items={items}
              arrivals={arrivals}
              importBacklog={importBacklog}
              importPaused={paused !== null || imagesPaused}
              importDays={importDays}
              now={now}
              timeZone={timeZone}
              searching={searching}
              onShowMore={showMore}
              onTurnedAwaySeen={sayTurnedAway}
              endLine={endLine !== null && endLine.slowDown === list.more ? endLine : null}
              onListGone={forgetEndLine}
              moreButtonRef={moreButtonRef}
              signInAgainRef={signInAgainRef}
              rowsRef={rowsRef}
            />
          )}
        </SearchArea>
        {/* Drawn again with all of home, so whatever home draws taller above the focused control never leaves it under the floating Save button (USE-297), a row that fills in by itself included (USE-336). */}
        <KeepFocusClearOfSave loadingMore={list.more === "loading"} />
        {region}
      </ImagesPaused>
    </ReadingPaused>
  );
}

/** Whether some of `element` is inside the window now. */
function partlyOnScreen(element: HTMLElement): boolean {
  const box = element.getBoundingClientRect();
  return box.top < window.innerHeight && box.bottom > 0;
}

/**
 * A line drawn above "Try again" pushes it down, on a phone as far as under
 * the floating Save button, where a tap opens the add sheet and its focus
 * ring is hidden (USE-258; docs/DESIGN.md, "Save button"). The page then
 * moves just enough to bring it into the room kept above that button, as for
 * a control that takes focus: `nearest` doesn't move it when it is in the
 * room already, and moves it the least otherwise. Only while focus is still
 * on it, or on nothing: focus moved elsewhere is where the person is. Never
 * animated, so it is never seen under the button. Focusing it again would
 * scroll nothing, as it has focus already.
 */
function keepClearOfSave(button: HTMLButtonElement | null) {
  if (!button || !floatingSaveRoomKept() || !focusStillOn(button)) return;
  button.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
}

/** A refusal at the end of the list, what brought it, and whether its line takes "Show more"'s focus with its place. */
type EndLine = { slowDown: SlowDown; by: "press" | "back"; takesFocus: boolean };

type RecentListProps = {
  list: ListState;
  items: ListItem[];
  /** The rows that have just arrived at the top (`useArrivals`). */
  arrivals: ReadonlySet<string>;
  importBacklog: ImportBacklog | null;
  /** Whether reading of imported images is held back now, by any pause. */
  importPaused: boolean;
  /** The import row's estimate in days, or null for none. */
  importDays: number | null;
  now: number;
  timeZone: string | undefined;
  searching: boolean;
  onShowMore(): void;
  /** Says the line above the rows the first time it is seen (USE-303). */
  onTurnedAwaySeen: ComponentProps<typeof TurnedAwayLine>["onSeen"];
  /** The refusal at the end of the list, or null when it is from before the list was last shown, or there is none. */
  endLine: EndLine | null;
  /** The list is no longer shown: search results are, or another page. */
  onListGone(): void;
  /** For where focus goes when an answer takes "Show more" away (USE-240). */
  moreButtonRef: RefObject<HTMLButtonElement | null>;
  signInAgainRef: RefObject<HTMLAnchorElement | null>;
  rowsRef: RefObject<HTMLUListElement | null>;
};

/** The rows of home, under their label. While a search is taking its time, the label says so and the rows stay as they are. */
function RecentList({ list, items, arrivals, importBacklog, importPaused, importDays, now, timeZone, searching, onShowMore, onTurnedAwaySeen, endLine, onListGone, moreButtonRef, signInAgainRef, rowsRef }: RecentListProps) {
  useEffect(() => onListGone, [onListGone]);
  const slowedForTheDay = typeof list.more === "object" && list.more.forTheDay;
  // The line that was above "Try again" when it was pressed keeps its space,
  // unseen and unread, until the answer, so the button doesn't move up under
  // the finger. The answer's line is drawn afresh, so it is said even when
  // its words are the same (docs/DESIGN.md, Home, "Try again" after a failure).
  const [before, setBefore] = useState(list.more);
  if (list.more !== "loading" && list.more !== before) setBefore(list.more);
  const kept = list.more === "loading" && before !== "idle" && before !== "loading" ? before : null;
  const answer = list.more === "idle" || list.more === "loading" ? null : list.more;
  // With focus the line is read, so it is drawn outside the alert region, which would have it read twice (USE-254).
  const takesFocus = answer !== null && endLine !== null && endLine.takesFocus;
  // A refusal that no press brought in this showing of the list isn't said here (USE-303).
  const quiet = typeof answer === "object" && answer !== null && !takesFocus && endLine?.by !== "press";
  const { said, focused, pressed } = useMoreSaid({ loading: list.more === "loading", items });
  return (
    // The bottom space keeps the floating Save button off the last row.
    <section className="pb-24 md:pb-10">
      <SectionLabel>{searching ? SEARCHING_LABEL : "Recent"}</SectionLabel>
      {/* What may be missing would be at the top, so the line is above the first row, never with the notices under the search box. */}
      {list.turnedAway ? <TurnedAwayLine key={list.turnedAway.at} slowDown={list.turnedAway} onSeen={onTurnedAwaySeen} className="px-4 pt-1 pb-3 md:px-3" /> : null}
      <ul ref={rowsRef}>
        {/* Always the first row while any imported image waits to be read. */}
        {importBacklog ? <ImportRow backlog={importBacklog} paused={importPaused} days={importDays} now={now} timeZone={timeZone} /> : null}
        {items.map((item) => (
          <ItemRow key={item.id} item={item} now={now} timeZone={timeZone} arrived={arrivals.has(item.id)} firstFrame />
        ))}
      </ul>
      {list.nextCursor ? (
        <div className="px-4 pt-4 md:px-0">
          {/* Always present, so a screen reader announces the failure when it appears. */}
          <div role={quiet ? undefined : "alert"} className={`empty:hidden ${list.more === "signed_out" || slowedForTheDay ? "" : "mb-3"}`}>
            {kept ? (
              <div className="invisible">
                <MoreLine answer={kept} />
              </div>
            ) : null}
            {answer && !takesFocus ? <MoreLine answer={answer} /> : null}
          </div>
          {answer && takesFocus ? <MoreLine answer={answer} takeFocus /> : null}
          {/* Turned away for the day (USE-116): no button until it works again. */}
          {slowedForTheDay ? null : list.more === "signed_out" ? (
            // A plain link, so the sign-in page loads as a new document.
            <a ref={signInAgainRef} href={SIGN_IN_PATH} className={TEXT_LINK}>
              Sign in again
            </a>
          ) : (
            // A button, never loading on scroll: the page does not move on its own.
            // Loading, it is only marked busy, so it keeps focus; `showMore` ignores a press meanwhile.
            <Button
              ref={moreButtonRef}
              variant="outlined"
              onFocus={(event) => focused(event.timeStamp)}
              onClick={(event) => {
                pressed(event.timeStamp);
                onShowMore();
              }}
              aria-disabled={list.more === "loading" || undefined}
              className="aria-disabled:text-muted"
            >
              {list.more === "loading" ? "Loading…" : list.more === "failed" || list.more === "session_busy" || typeof list.more === "object" ? "Try again" : "Show more"}
            </Button>
          )}
        </div>
      ) : null}
      {/* What a screen reader hears of "Show more" (USE-363). */}
      <p role="status" className="sr-only">
        {said}
      </p>
    </section>
  );
}

/** The line above "Show more" after a press that loaded nothing. */
function MoreLine({ answer, takeFocus = false }: { answer: Exclude<ListState["more"], "idle" | "loading">; takeFocus?: boolean }) {
  if (typeof answer === "object") {
    return (
      <SlowDownLine slowDown={answer} takeFocus={takeFocus}>
        {itemDataText(answer)}
      </SlowDownLine>
    );
  }
  if (answer === "session_busy") {
    // Tuckaway is busy (USE-162): a notice, never red, and the button stays where focus is.
    return (
      <p data-fade-in className="flex items-start gap-2 text-label text-pending">
        <BesideLine>
          <ClockIcon />
        </BesideLine>
        <span>Couldn&apos;t load more. {BUSY_MORE_TEXT}</span>
      </p>
    );
  }
  return (
    <p data-fade-in className="flex items-start gap-2 text-label text-danger">
      <BesideLine>
        <ErrorIcon />
      </BesideLine>
      <span>{answer === "signed_out" ? "You've been signed out. Sign in again to see more." : "Couldn't load more."}</span>
    </p>
  );
}

type LoadErrorProps = { owner: string; serverNow: number; search?: SearchState; backups?: boolean };

/**
 * Shown in place of the list when the first page could not be read. Saving
 * still works from here, so what is added meanwhile is listed first: without
 * that, the sheet would close and nothing on screen would say how it went.
 */
export function LoadError(props: LoadErrorProps) {
  const { state, dispatch } = useSave();
  const [notDeleted, setNotDeleted] = useState(false);
  if (state.stale) return <StaleNotice home notDeleted={notDeleted} />;
  return (
    // The rows saved in this visit have their Delete too (USE-214).
    <RowDeletes
      owner={props.owner}
      backups={props.backups === true}
      onAccountChanged={() => {
        setNotDeleted(true);
        dispatch({ type: "account_changed" });
      }}
    >
      <LoadErrorScreen {...props} />
    </RowDeletes>
  );
}

function LoadErrorScreen({ owner, serverNow, search }: LoadErrorProps) {
  const { dispatch } = useSave();
  const saved = useAdded(owner);
  const added = useSeen(owner, saved);
  const arrivals = useArrivals(added);
  useReturnFocus(owner, saved);
  useClearDeletedOnLeave();
  const { now, timeZone } = useClock(serverNow);
  // The rows saved in this visit fill in by themselves here too, and are said
  // as on home (USE-336). This screen shows no pause notice to follow.
  const [said, say] = useRegion(useSheetOverHome());
  useWaitingRows({ owner, items: added, budget: null, onAccountChanged: () => dispatch({ type: "account_changed" }), say });
  return (
    <>
      {/* The search box stays above all of it: a search may work when the list did not. */}
      <SearchArea owner={owner} now={now} timeZone={timeZone} initial={search}>
        {(searching) => <LoadErrorBlock added={added} arrivals={arrivals} now={now} timeZone={timeZone} searching={searching} />}
      </SearchArea>
      {/* A saved row that grows above "Try again", or the focused one itself, is kept clear of the Save button (USE-297, USE-336). */}
      <KeepFocusClearOfSave loadingMore={false} />
      <p role="status" className="sr-only">
        {said}
      </p>
    </>
  );
}

function LoadErrorBlock({ added, arrivals, now, timeZone, searching }: { added: ListItem[]; arrivals: ReadonlySet<string>; now: number; timeZone: string | undefined; searching: boolean }) {
  const router = useRouter();
  return (
    <>
      {/* With no rows there is no label, so "Searching…" takes the label's place. */}
      {searching && added.length === 0 ? <SectionLabel>{SEARCHING_LABEL}</SectionLabel> : null}
      {added.length > 0 ? (
        <section>
          {/* "Added", not "Saved": a row here may be one that isn't saved (USE-172). */}
          <SectionLabel>{searching ? SEARCHING_LABEL : "Added in this visit"}</SectionLabel>
          <ul>
            {added.map((item) => (
              <ItemRow key={item.id} item={item} now={now} timeZone={timeZone} arrived={arrivals.has(item.id)} firstFrame />
            ))}
          </ul>
        </section>
      ) : null}
      {/* The bottom space keeps the floating Save button off "Try again", with rows or without (USE-184). */}
      <section className={added.length > 0 ? "px-6 pt-10 pb-24 md:px-0 md:pb-10" : "px-6 pt-[120px] pb-24 md:px-0 md:pb-0"} role="alert">
        <h2 className="font-serif text-heading font-medium">Couldn&apos;t load your items</h2>
        <p className="mt-3 text-body-sm text-muted">Check your connection and try again.</p>
        <Button variant="outlined" onClick={() => router.refresh()} className="mt-6">
          Try again
        </Button>
      </section>
    </>
  );
}
