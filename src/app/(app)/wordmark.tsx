"use client";

import Link from "next/link";

import { FOCUS } from "@/components/button";
import { runHomeAction } from "@/lib/search/home-action";

/**
 * The wordmark, a link to home. While a search is showing on home it clears
 * the search instead, which brings the list back without loading anything. A
 * press meant for a new tab or window is left to the browser.
 */
export function Wordmark() {
  return (
    <Link
      href="/"
      aria-label="Tuckaway, home"
      onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (runHomeAction()) event.preventDefault();
      }}
      className={`flex min-h-11 items-center font-serif text-wordmark font-medium ${FOCUS}`}
    >
      Tuckaway
    </Link>
  );
}
