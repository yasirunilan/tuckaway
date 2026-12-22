"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/components/button";
import { isLastSheet } from "@/lib/save/state";

import { ReloadOrHome } from "./reload-or-home";
import { useSave } from "./save-provider";

/** Marks the notice's heading, so the add sheet can find it as it closes. */
const HEADING = "data-stale-heading";

/**
 * Gives focus to the heading of the out-of-date notice on screen, for the add
 * sheet closing over it: whatever opened the sheet went with the screen
 * (USE-248). False, with nothing moved, when no notice is shown.
 */
export function focusStaleNotice(): boolean {
  // A kept page is hidden, not removed: only what can be seen is focused.
  const heading = [...document.querySelectorAll<HTMLElement>(`main [${HEADING}]`)].find((element) => element.checkVisibility?.() ?? true);
  heading?.focus();
  return heading !== undefined;
}

/**
 * Shown in place of every item once the server has said that the session
 * belongs to another account than this page was drawn for. Nothing held for
 * either account is drawn beside it. The button loads the page again, as a
 * new document, for whoever is signed in now, but never while something
 * added in this visit could be lost unseen (USE-172, "Copy first"): on home
 * it shows only once nothing more can come back in the sheet, and on any
 * other page it opens home instead while something can.
 *
 * Where focus goes is one rule on every screen that shows it (USE-248,
 * docs/DESIGN.md "Out-of-date notice"). Focus that went with the screen, or
 * was on the page itself, moves to the heading, which a screen reader reads
 * with the paragraph as its description. Focus on something that stays, such
 * as the wordmark, stays, and the notice is read out as an alert instead.
 * Focus in the add sheet, open over the notice, stays too, but the notice is
 * no alert: the sheet says the same in its own words, and gives the heading
 * focus as it closes.
 */
export function StaleNotice({
  home = false,
  notDeleted = false,
  notChanged = false,
  notSignedOut = false,
  authenticator = null,
  accountNotDeleted = false,
}: {
  /** Drawn on home, under the sheet that brings back what isn't saved. */
  home?: boolean;
  notDeleted?: boolean;
  /** When saving a correction was what found out (USE-50). */
  notChanged?: boolean;
  notSignedOut?: boolean;
  /** When turning the authenticator app on or off was what found out (USE-49). */
  authenticator?: "not_turned_on" | "not_turned_off" | null;
  /** When "Email me a code" or "Delete account" was what found out (USE-105). */
  accountNotDeleted?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const paragraph = useId();
  const [alert, setAlert] = useState(false);

  // A layout effect, so focus moves in the same task as the change that put
  // the notice up, before anything is painted, and whether the notice is an
  // alert is settled in that task too, before a screen reader learns of it.
  // It runs again when a kept page is shown again.
  useLayoutEffect(() => {
    const own = heading.current;
    if (!own) return;
    const focused = document.activeElement;
    if (focused === null || focused === document.body) own.focus();
    const stays = focused !== null && focused !== document.body && focused !== own && focused.closest("dialog[open]") === null;
    // Where focus is can only be read once the screen it was on has gone.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAlert(stays);
  }, []);

  return (
    <section className="px-6 pt-[120px] md:px-0" role={alert ? "alert" : undefined}>
      {/* Focused without an outline, as every heading that takes focus. */}
      <h2 ref={heading} {...{ [HEADING]: "" }} tabIndex={-1} aria-describedby={paragraph} className="font-serif text-heading font-medium outline-none">
        This tab is out of date
      </h2>
      <p id={paragraph} className="mt-3 text-body-sm text-muted">
        You&apos;re signed in to a different account now. Reload to see that account&apos;s items.
        {/* When a delete was what found out: it must never look like it worked. */}
        {notDeleted ? " This item wasn't deleted." : null}
        {/* When saving a correction was what found out (USE-50). */}
        {notChanged ? " This item wasn't changed." : null}
        {/* When "Sign out everywhere" was what found out. */}
        {notSignedOut ? " No device was signed out." : null}
        {authenticator === "not_turned_on" ? " The authenticator app wasn't turned on." : null}
        {authenticator === "not_turned_off" ? " The authenticator app wasn't turned off." : null}
        {accountNotDeleted ? " No account was deleted." : null}
      </p>
      {home ? <HomeReload /> : <ReloadOrHome variant="outlined" className="mt-6" />}
    </section>
  );
}

/**
 * Home's "Reload", which only shows once nothing added in this visit can
 * come back in the sheet: while a save is still on its way, the notice shows
 * without it. Nothing is said when it appears.
 */
function HomeReload() {
  const { state } = useSave();
  if (!isLastSheet(state)) return null;
  return (
    <Button variant="outlined" onClick={() => window.location.reload()} className="mt-6">
      Reload
    </Button>
  );
}
