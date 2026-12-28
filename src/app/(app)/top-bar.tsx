import Link from "next/link";
import type { ReactNode } from "react";

import { FOCUS, PRESS } from "@/components/button";
import { ArrowLeftIcon } from "@/components/icons";

import { TopBarSave } from "./add-control";
import { BACK_CHANGE } from "./page-change-types";
import { BackAction, HistoryBack, SettingsLink, WhenCurrent } from "./top-bar-actions";
import { Wordmark } from "./wordmark";

/** The muted text button of the top bar, as a link: "Back" with its arrow. */
const TOP_BAR_LINK = `inline-flex min-h-11 items-center gap-1.5 rounded-control text-label font-medium text-muted ${PRESS} ${FOCUS}`;
/** Home's "Settings": the same button, with its gear 8px before the word (USE-315). */
const SETTINGS_LINK = `inline-flex min-h-11 items-center gap-2 rounded-control text-label font-medium text-muted ${PRESS} ${FOCUS}`;

/**
 * The top bar: the wordmark, and on the right whatever the page puts there.
 * Each page draws its own, because what belongs on the right differs by page
 * and a control that does nothing on a page is not shown on it (see "Top bar
 * per page" in docs/DESIGN.md). With no children it is the wordmark alone.
 */
export function TopBar({ children }: { children?: ReactNode }) {
  return (
    // Named for the change between pages (USE-310): the bar stays where it
    // is while the page below it changes. Forward, only what differs in it
    // cross-fades; back, it swaps at once, as on a step through history.
    <header className="border-b border-border [view-transition-name:top-bar]">
      {/* From 768px the bar's content lines up with the 640px content column. */}
      {/* At least 12px between the wordmark and the action. When the two do not
          fit on one line (a narrow phone at a large text size), the action
          moves to a line of its own, still on the right, instead of running
          off the edge. The two lines are then taller than the bar, and the
          room above and below them keeps the focus ring, drawn 4px outside a
          control, on screen (USE-273). On one line it changes nothing. */}
      <div className="mx-auto flex min-h-14 w-full flex-wrap items-center justify-between gap-x-3 px-4 py-1 md:w-[640px] md:px-0">
        {/* A link to home. While a search is showing on home, it clears the search instead. */}
        <Wordmark />
        {/* Taken away with everything else when the tab is out of date. */}
        {children ? (
          <div className="ml-auto flex items-center">
            <WhenCurrent>{children}</WhenCurrent>
          </div>
        ) : null}
      </div>
    </header>
  );
}

/** Home: Save, on desktop, then "Settings", where "Sign out" is. */
export function HomeTopBar() {
  return (
    <TopBar>
      <div className="flex items-center gap-2">
        <TopBarSave />
        <SettingsLink className={SETTINGS_LINK} />
      </div>
    </TopBar>
  );
}

/** An item, in every state: "Back" and nothing else. */
export function ItemTopBar() {
  return (
    <TopBar>
      <BackAction />
    </TopBar>
  );
}

/**
 * Import: "Back", a step back in history, or home when there is none. While
 * an import runs, the import screen asks before either this or the wordmark
 * leaves (see ./import/batch-view.tsx).
 */
export function ImportTopBar() {
  return (
    <TopBar>
      <HistoryBack />
    </TopBar>
  );
}

/**
 * Export: "Back", a step back in history, or Settings when there is none.
 * While anything unsaved is held, the export screen asks before either this
 * or the wordmark leaves (see ./export/export-screen.tsx).
 */
export function ExportTopBar() {
  return (
    <TopBar>
      <HistoryBack fallback="/settings" />
    </TopBar>
  );
}

/** Ways to save (USE-107): "Back", a step back in history, or Settings, which links to it, when there is none. */
export function GuideTopBar() {
  return (
    <TopBar>
      <HistoryBack fallback="/settings" />
    </TopBar>
  );
}

/**
 * Delete account (USE-105): "Back", a step back in history, or Settings when
 * there is none. While "Deleting…" shows, the page keeps this and the
 * wordmark from leaving (see ./delete-account/delete-account-screen.tsx).
 */
export function DeleteAccountTopBar() {
  return (
    <TopBar>
      <HistoryBack fallback="/settings" />
    </TopBar>
  );
}

/**
 * Settings: "Back", a plain link to home. Not a step back in history: an
 * installed web app has no back button of its own, and settings may be the
 * first page of a visit.
 */
export function SettingsTopBar() {
  return (
    <TopBar>
      <Link href="/" prefetch={false} transitionTypes={BACK_CHANGE} className={TOP_BAR_LINK}>
        <ArrowLeftIcon />
        Back
      </Link>
    </TopBar>
  );
}
