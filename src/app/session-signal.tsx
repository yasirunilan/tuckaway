"use client";

import { useEffect } from "react";

import { takeSignInNotice } from "@/lib/auth/ended-marker";
import { announceSessionChange } from "@/lib/auth/session-watch";
import { clearAllImportRecords } from "@/lib/import/manifest";
import { markSignedOut } from "@/lib/import/writer";
import { browserCaches, clearInbox } from "@/lib/share/inbox";
import { leadsToShare } from "@/lib/share/sign-in";

/**
 * Tells the browser's other tabs that the session may have changed, once,
 * when this document loads. The sign-in page carries it: signing out lands
 * there, so every tab still showing the last account's items hears of it.
 *
 * It also empties the share inbox, so nothing shared under one account can
 * be saved into the next one on a shared phone (threat 100). The one
 * exception is a sign-in on the way to a share, which is what that share is
 * waiting for.
 *
 * When the proxy found this device's session ended from elsewhere ("Sign out
 * everywhere" on another device), this device's import records go too, as
 * "Sign out" clears them (threat 106). The architect's recommendation,
 * awaiting the owner's decision (USE-48, question 2). A session that only
 * expired leaves no marker and keeps its record, so an interrupted import can
 * still be carried on.
 */
export function SessionSignal() {
  useEffect(() => {
    announceSessionChange();
    if (takeSignInNotice() === "ended") {
      // The marker first, so a tab that is importing writes no record back after the clear.
      markSignedOut(Date.now());
      void clearAllImportRecords();
    }
    const storage = browserCaches();
    if (storage && !leadsToShare(new URLSearchParams(window.location.search).get("next"))) void clearInbox(storage);
  }, []);
  return null;
}
