"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";

import { Button, FOCUS, TEXT_LINK } from "@/components/button";
import { ErrorIcon, ImagesIcon, PadlockIcon } from "@/components/icons";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { estimateDays, pausedNow } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";
import type { ImportBacklog } from "@/lib/import/backlog";
import { fetchMore } from "@/lib/items/client";
import { appendPage, listFor, rowsOf, setMore, startList, type ListState } from "@/lib/items/list-state";
import { clearDeletedNotice } from "@/lib/items/opened";
import type { ItemsPage, ListItem } from "@/lib/items/summary";
import { itemDataText } from "@/lib/limits/slow-down";
import { addedFor } from "@/lib/save/state";
import { SEARCHING_LABEL, type SearchState } from "@/lib/search/state";

import { PausedNotice, ReadingPaused } from "./budget-notice";
import { ImportRow } from "./import-row";
import { InstallHint } from "./install-guidance";
import { DeletedLine, ItemRow, RETURN_FOCUS_FALLBACK, SectionLabel, useClearDeletedOnLeave, useReturnFocus, useSeen } from "./item-row";
import { useSave } from "./save-provider";
import { SearchArea } from "./search";
import { SlowDownLine } from "./slow-down-line";

const STORAGE_BASE = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";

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

/**
 * Shown in place of every item once the server has said that the session
 * belongs to another account than this page was drawn for. Nothing held for
 * either account is drawn beside it. The button loads the page again, as a
 * new document, for whoever is signed in now.
 */
export function StaleNotice({
  notDeleted = false,
  notChanged = false,
  notSignedOut = false,
  authenticator = null,
}: {
  notDeleted?: boolean;
  /** When saving a correction was what found out (USE-50). */
  notChanged?: boolean;
  notSignedOut?: boolean;
  /** When turning the authenticator app on or off was what found out (USE-49). */
  authenticator?: "not_turned_on" | "not_turned_off" | null;
}) {
  return (
    <section className="px-6 pt-[120px] md:px-0" role="alert">
      <h2 className="font-serif text-heading font-medium">This tab is out of date</h2>
      <p className="mt-3 text-body-sm text-muted">
        You&apos;re signed in to a different account now. Reload to see that account&apos;s items.
        {/* When a delete was what found out: it must never look like it worked. */}
        {notDeleted ? " This item wasn't deleted." : null}
        {/* When saving a correction was what found out (USE-50). */}
        {notChanged ? " This item wasn't changed." : null}
        {/* When "Sign out everywhere" was what found out. */}
        {notSignedOut ? " No device was signed out." : null}
        {authenticator === "not_turned_on" ? " The authenticator app wasn't turned on." : null}
        {authenticator === "not_turned_off" ? " The authenticator app wasn't turned off." : null}
      </p>
      <Button variant="outlined" onClick={() => window.location.reload()} className="mt-6">
        Reload
      </Button>
    </section>
  );
}

function EmptyState({ owner }: { owner: string }) {
  return (
    <>
      {/* When the last item was just deleted. */}
      <DeletedLine owner={owner} className="px-6 pt-6 md:px-0" />
      <EmptyStateBody />
    </>
  );
}

function EmptyStateBody() {
  return (
    <section className="px-6 pt-[120px] md:px-0">
      {/* Focused, without an outline, when the last row was deleted and nothing else is left to focus. */}
      <h2 {...{ [RETURN_FOCUS_FALLBACK]: "" }} tabIndex={-1} className="font-serif text-heading font-medium outline-none">
        Nothing saved yet
      </h2>
      <p className="mt-3 text-body-sm text-muted">
        <span className="md:hidden">Tap Save</span>
        <span className="hidden md:inline">Use Save</span> to keep a link, a note or an image. It will be here when you need it.
      </p>
      <p className="mt-6 flex items-start gap-2 text-meta text-muted">
        <PadlockIcon className="mt-px" />
        <span>Only you can see what you save.</span>
      </p>
      <InstallHint />
      {/* A new owner with an empty library is who import is for (USE-24). */}
      <p className="mt-3 flex items-start gap-2 text-meta text-muted">
        <ImagesIcon className="mt-px" />
        <span>
          Have screenshots already?{" "}
          <Link href="/import" prefetch={false} className={`text-accent underline underline-offset-2 ${FOCUS}`}>
            Import them
          </Link>
        </span>
      </p>
    </section>
  );
}

type ItemListProps = {
  /** Whose list this is, from the server. Everything held here is held for them only. */
  owner: string;
  initial: ItemsPage;
  serverNow: number;
  /** Imported images waiting to be read, drawn as one row first under "Recent" (USE-24). */
  importBacklog?: ImportBacklog | null;
  /** The daily AI ceiling as the server last saw it (USE-38). Null when it could not be read. */
  budget?: BudgetStatus | null;
  /** For tests: the search to start from. In the app a search always starts empty. */
  search?: SearchState;
};

/**
 * The home list, or the out-of-date notice in its place. The list itself is a
 * separate component so that it is taken down, with every row it holds, the
 * moment the notice goes up.
 */
export function ItemList(props: ItemListProps) {
  const { state } = useSave();
  return state.stale ? <StaleNotice /> : <LoadedList {...props} />;
}

/** What was saved in this visit, then what the server sent, newest first. */
function LoadedList({ owner, initial, serverNow, importBacklog = null, budget: firstBudget = null, search }: ItemListProps) {
  const { dispatch } = useSave();
  const added = useAdded(owner);
  const { now, timeZone } = useClock(serverNow);
  const [held, setHeld] = useState(() => startList(owner, initial));
  // Not `held` as it is: if it was filled for another account, it is not drawn.
  const list = listFor(held, owner, initial);
  const loaded = rowsOf(list, added);
  // Without the rows of items deleted in this visit.
  const items = useSeen(owner, loaded);
  useReturnFocus(owner, loaded);
  useClearDeletedOnLeave();
  // Kept up to date by "Show more", whose reply carries it while a row waits.
  const [budget, setBudget] = useState(firstBudget);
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
  // The import row's estimate, from the counts home loaded with: the row does
  // not refresh on its own, and nor does its estimate.
  const importDays = importBacklog ? estimateDays(importBacklog.waiting, firstBudget?.importPace) : null;

  async function showMore() {
    if (!list.nextCursor || list.more === "loading") return;
    clearDeletedNotice();
    setHeld((current) => setMore(listFor(current, owner, initial), owner, "loading"));
    const page = await fetchMore((input, init) => fetch(input, init), list.nextCursor, STORAGE_BASE, owner);
    if (page === "account_changed") {
      // Nothing from the reply is kept, and everything on screen goes.
      dispatch({ type: "account_changed" });
      return;
    }
    if (page && typeof page === "object" && "budget" in page && page.budget) setBudget(page.budget);
    setHeld((current) => {
      if (page === "signed_out") return setMore(current, owner, "signed_out");
      if (page && "slowDown" in page) return setMore(current, owner, page.slowDown);
      return page ? appendPage(current, owner, page) : setMore(current, owner, "failed");
    });
  }

  // An empty library has nothing to search, and no search box. Imported
  // images still waiting to be read are not nothing: they have their row.
  if (items.length === 0 && !importBacklog) return <EmptyState owner={owner} />;

  // The spacing of the design: 16px under the search box, 20px above "Recent".
  const notice =
    budget && paused ? (
      <PausedNotice budget={budget} paused={paused} now={now} inBrowser={timeZone === undefined} where={{ place: "home" }} className="mt-4 mb-5 px-4 md:px-3" />
    ) : null;

  return (
    // Under "imports" every other row is still read, and keeps its spinner.
    <ReadingPaused value={paused !== null && !importsOnly}>
      <SearchArea owner={owner} now={now} timeZone={timeZone} initial={search} notice={notice}>
        {(searching) => (
          <RecentList
            list={list}
            items={items}
            importBacklog={importBacklog}
            importPaused={paused !== null}
            importDays={importDays}
            now={now}
            timeZone={timeZone}
            searching={searching}
            onShowMore={showMore}
          />
        )}
      </SearchArea>
    </ReadingPaused>
  );
}

type RecentListProps = {
  list: ListState;
  items: ListItem[];
  importBacklog: ImportBacklog | null;
  /** Whether reading of imported images is held back now, by any pause. */
  importPaused: boolean;
  /** The import row's estimate in days, or null for none. */
  importDays: number | null;
  now: number;
  timeZone: string | undefined;
  searching: boolean;
  onShowMore(): void;
};

/** The rows of home, under their label. While a search is taking its time, the label says so and the rows stay as they are. */
function RecentList({ list, items, importBacklog, importPaused, importDays, now, timeZone, searching, onShowMore }: RecentListProps) {
  const slowedForTheDay = typeof list.more === "object" && list.more.forTheDay;
  return (
    // The bottom space keeps the floating Save button off the last row.
    <section className="pb-24 md:pb-10">
      <SectionLabel>{searching ? SEARCHING_LABEL : "Recent"}</SectionLabel>
      <ul>
        {/* Always the first row while any imported image waits to be read. */}
        {importBacklog ? <ImportRow backlog={importBacklog} paused={importPaused} days={importDays} now={now} timeZone={timeZone} /> : null}
        {items.map((item) => (
          <ItemRow key={item.id} item={item} now={now} timeZone={timeZone} />
        ))}
      </ul>
      {list.nextCursor ? (
        <div className="px-4 pt-4 md:px-0">
          {/* Always present, so a screen reader announces the failure when it appears. */}
          <div role="alert" className={`empty:hidden ${list.more === "signed_out" || slowedForTheDay ? "" : "mb-3"}`}>
            {list.more === "failed" || list.more === "signed_out" ? (
              <p className="flex items-start gap-2 text-label text-danger">
                <ErrorIcon className="mt-0.5" />
                <span>{list.more === "signed_out" ? "You've been signed out. Sign in again to see more." : "Couldn't load more."}</span>
              </p>
            ) : null}
            {typeof list.more === "object" ? (
              <SlowDownLine slowDown={list.more} takeFocus>
                {itemDataText(list.more)}
              </SlowDownLine>
            ) : null}
          </div>
          {/* Turned away for the day (USE-116): no button until it works again. */}
          {slowedForTheDay ? null : list.more === "signed_out" ? (
            // A plain link, so the sign-in page loads as a new document.
            <a href={SIGN_IN_PATH} className={TEXT_LINK}>
              Sign in again
            </a>
          ) : (
            // A button, never loading on scroll: the page does not move on its own.
            <Button variant="outlined" onClick={onShowMore} disabled={list.more === "loading"}>
              {list.more === "loading" ? "Loading…" : list.more === "failed" || typeof list.more === "object" ? "Try again" : "Show more"}
            </Button>
          )}
        </div>
      ) : null}
    </section>
  );
}

type LoadErrorProps = { owner: string; serverNow: number; search?: SearchState };

/**
 * Shown in place of the list when the first page could not be read. Saving
 * still works from here, so what is saved meanwhile is listed first: without
 * that, the sheet would close and nothing on screen would say it worked.
 */
export function LoadError(props: LoadErrorProps) {
  const { state } = useSave();
  return state.stale ? <StaleNotice /> : <LoadErrorScreen {...props} />;
}

function LoadErrorScreen({ owner, serverNow, search }: LoadErrorProps) {
  const saved = useAdded(owner);
  const added = useSeen(owner, saved);
  useReturnFocus(owner, saved);
  useClearDeletedOnLeave();
  const { now, timeZone } = useClock(serverNow);
  return (
    // The search box stays above all of it: a search may work when the list did not.
    <SearchArea owner={owner} now={now} timeZone={timeZone} initial={search}>
      {(searching) => <LoadErrorBlock added={added} now={now} timeZone={timeZone} searching={searching} />}
    </SearchArea>
  );
}

function LoadErrorBlock({ added, now, timeZone, searching }: { added: ListItem[]; now: number; timeZone: string | undefined; searching: boolean }) {
  const router = useRouter();
  return (
    <>
      {/* With no rows there is no label, so "Searching…" takes the label's place. */}
      {searching && added.length === 0 ? <SectionLabel>{SEARCHING_LABEL}</SectionLabel> : null}
      {added.length > 0 ? (
        <section>
          <SectionLabel>{searching ? SEARCHING_LABEL : "Saved in this visit"}</SectionLabel>
          <ul>
            {added.map((item) => (
              <ItemRow key={item.id} item={item} now={now} timeZone={timeZone} />
            ))}
          </ul>
        </section>
      ) : null}
      <section className={added.length > 0 ? "px-6 pt-10 pb-24 md:px-0 md:pb-10" : "px-6 pt-[120px] md:px-0"} role="alert">
        <h2 className="font-serif text-heading font-medium">Couldn&apos;t load your items</h2>
        <p className="mt-3 text-body-sm text-muted">Check your connection and try again.</p>
        <Button variant="outlined" onClick={() => router.refresh()} className="mt-6">
          Try again
        </Button>
      </section>
    </>
  );
}
