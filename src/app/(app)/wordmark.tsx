"use client";

import Link from "next/link";

import { FOCUS } from "@/components/button";
import { askForList, runHomeAction } from "@/lib/search/home-action";

/**
 * The wordmark, a link to home. While a search is showing on home it clears
 * the search instead, which brings the list back without loading anything.
 * Pressed on another page it leads to home's list, not to a search that home
 * was left with. A press meant for a new tab or window is left to the browser.
 */
export function Wordmark() {
  return (
    <Link
      href="/"
      aria-label="Tuckaway, home"
      onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (runHomeAction()) event.preventDefault();
        // From another page the link is followed, and a search that home still holds is cleared when home shows.
        else if (window.location.pathname !== "/") askForList();
      }}
      className={`flex min-h-11 items-center font-serif text-wordmark font-medium ${FOCUS}`}
    >
      Tuckaway
    </Link>
  );
}
