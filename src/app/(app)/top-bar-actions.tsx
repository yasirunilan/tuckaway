"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { MouseEvent, ReactNode } from "react";

import { FOCUS } from "@/components/button";
import { ArrowLeftIcon } from "@/components/icons";
import { openedFromList } from "@/lib/items/opened";

import { useSave } from "./save-provider";

/** The top bar's actions, shown only while the tab is current: the out-of-date notice leaves the wordmark alone. */
export function WhenCurrent({ children }: { children: ReactNode }) {
  const { state } = useSave();
  return state.stale ? null : children;
}

/**
 * "Back". Opened from the list in this visit, it goes one step back in
 * history, exactly like the browser's own button, so the list is as it was
 * left. Opened any other way (a new tab, a reload, a bookmark), there is no
 * such step and it is a plain link to home.
 */
export function BackAction() {
  const router = useRouter();

  function back(event: MouseEvent<HTMLAnchorElement>) {
    // A press that asks for a new tab or window is left to the browser.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!openedFromList(window.location.pathname)) return;
    event.preventDefault();
    router.back();
  }

  return (
    <Link href="/" prefetch={false} onClick={back} className={`inline-flex min-h-11 items-center gap-1.5 text-label font-medium text-muted ${FOCUS}`}>
      <ArrowLeftIcon />
      Back
    </Link>
  );
}
