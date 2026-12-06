"use client";

import { useEffect } from "react";

import { announceSessionChange } from "@/lib/auth/session-watch";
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
 */
export function SessionSignal() {
  useEffect(() => {
    announceSessionChange();
    const storage = browserCaches();
    if (storage && !leadsToShare(new URLSearchParams(window.location.search).get("next"))) void clearInbox(storage);
  }, []);
  return null;
}
