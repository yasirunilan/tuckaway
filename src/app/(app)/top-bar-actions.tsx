"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { MouseEvent, ReactNode } from "react";

import { FOCUS, PRESS } from "@/components/button";
import { ArrowLeftIcon, GearIcon } from "@/components/icons";
import { noteLeftBy, openedFromList } from "@/lib/items/opened";

import { BACK_CHANGE } from "./page-change-types";
import { useSave } from "./save-provider";

/** The top bar's actions, shown only while the tab is current: the out-of-date notice leaves the wordmark alone. */
export function WhenCurrent({ children }: { children: ReactNode }) {
  const { state } = useSave();
  return state.stale ? null : children;
}

/**
 * "Back" for a page that may be reached from several places (import, export):
 * one step back in history when this visit has one, otherwise `fallback`.
 */
export function HistoryBack({ fallback = "/" }: { fallback?: string }) {
  const router = useRouter();

  function back(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    // The Navigation API counts only this site's entries, so a step back
    // stays in the app. Where the browser has no such API, the link goes
    // to `fallback`, which is never wrong.
    const navigation = (window as { navigation?: { canGoBack?: unknown } }).navigation;
    if (navigation?.canGoBack !== true) return;
    event.preventDefault();
    router.back();
  }

  return (
    <Link href={fallback} prefetch={false} onClick={back} transitionTypes={BACK_CHANGE} className={`inline-flex min-h-11 items-center gap-1.5 rounded-control text-label font-medium text-muted ${PRESS} ${FOCUS}`}>
      <ArrowLeftIcon />
      Back
    </Link>
  );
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
    <Link href="/" prefetch={false} onClick={back} transitionTypes={BACK_CHANGE} className={`inline-flex min-h-11 items-center gap-1.5 rounded-control text-label font-medium text-muted ${PRESS} ${FOCUS}`}>
      <ArrowLeftIcon />
      Back
    </Link>
  );
}

/** Home's "Settings", with a gear before the word (USE-315). A step back to home puts the focus on it again (USE-188). */
export function SettingsLink({ className }: { className: string }) {
  return (
    // Not prefetched: the settings page reads the account's tokens, which nobody has asked to see yet.
    <Link href="/settings" prefetch={false} onNavigate={() => noteLeftBy("/settings")} className={className}>
      <GearIcon size={20} />
      Settings
    </Link>
  );
}
