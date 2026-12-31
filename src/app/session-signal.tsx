"use client";

import { useEffect } from "react";

import { takeSignInNotice } from "@/lib/auth/ended-marker";
import { reasonHere, removeMarkers } from "@/lib/auth/marker-cookies";
import { announceSessionChange } from "@/lib/auth/session-watch";
import { clearAllImportRecords } from "@/lib/import/manifest";
import { markSignedOut } from "@/lib/import/writer";
import { clearPicturesIfMarked } from "@/lib/security/picture-cache";
import { browserCaches, clearInbox } from "@/lib/share/inbox";
import { leadsToShare } from "@/lib/share/sign-in";
import { clearThisDevice, nothingToClear } from "@/lib/share/sign-in-settle";
import { emptyKept } from "@/lib/share/sign-out";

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
 * everywhere" on another device), or its account stopped by the owner
 * (USE-265), this device's import records go too, as "Sign out" clears them
 * (threat 106). The ended marker says so with either of the proxy's two
 * values. The architect's recommendation, awaiting the owner's decision
 * (USE-48, question 2). A session that only expired leaves no marker and
 * keeps its record, so an interrupted import can still be carried on. So do
 * they after "Sign out", on the sign-out route's marker (USE-162): Settings
 * clears them before it leaves, but a plain form post can unload the page
 * before that clear is done, and the busy page has no script to do it. And
 * after the account was deleted, on that marker, for the same reason.
 *
 * On any of these markers it also empties what this phone keeps for the
 * account to be saved later (USE-389). The page was drawn for no one, so the
 * account is the one this phone remembers. The markers are deleted only once
 * both are done. Why the session is over is read from the cookies now, not
 * from the notice, which this document keeps: a page change can bring the same
 * person back here for "Sign in again", with the marker long gone. It then
 * counts as ended, which is not for certain.
 *
 * What the page says of the shares this phone keeps is read only after that
 * (src/lib/share/sign-in-news.ts, USE-403), so it is told when there is
 * nothing to clear.
 *
 * And when this browser may hold pictures of the site, it empties the
 * browser's cache of them in the background, so the next person on a shared
 * browser is not shown them (threat 208, USE-173). Not awaited: Chrome holds
 * that one request for as long as its clear takes, and this page is already
 * drawn. With no exception for a share: a picture is never what a share waits for.
 */
export function SessionSignal() {
  useEffect(() => {
    void clearPicturesIfMarked();
    announceSessionChange();
    const taken = takeSignInNotice();
    if (taken.ended || taken.signedOut || taken.deleted) {
      // The marker first, so a tab that is importing writes no record back after the clear.
      markSignedOut(Date.now());
      clearThisDevice(async () => {
        await Promise.all([clearAllImportRecords(), emptyKept(null, reasonHere() ?? "ended")]);
        removeMarkers();
      });
    } else {
      nothingToClear();
    }
    const storage = browserCaches();
    if (storage && !leadsToShare(new URLSearchParams(window.location.search).get("next"))) void clearInbox(storage, Date.now());
  }, []);
  return null;
}
