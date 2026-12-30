"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import { KEPT_CLASS } from "@/components/kept-message";
import { browserCaches } from "@/lib/share/inbox";
import { leadsToShare, shareIn } from "@/lib/share/sign-in";
import { NO_NEWS, readSignInNews, shareAhead, type SignInNews } from "@/lib/share/sign-in-news";
import type { ShareState } from "@/lib/share/store";

// What the sign-in pages say of a share (docs/DESIGN.md, "Shares kept on the
// phone, at sign-in (USE-403)").

/** A browser with no Cache Storage never comes to have one: there is nothing to subscribe to. */
const noSubscription = () => () => {};

/**
 * What the sign-in page says of the shares this phone keeps, or null until it
 * is known whether its notice has to wait for that. The server draws none.
 */
export function useSignInNews(next: string): SignInNews | null {
  const id = shareIn(next);
  const nothingToRead = useSyncExternalStore(noSubscription, () => browserCaches() === null, () => false);
  const [news, setNews] = useState<SignInNews | null>(null);
  useEffect(() => {
    if (browserCaches() === null) return;
    let current = true;
    void readSignInNews(id, (read) => {
      if (current) setNews(read);
    });
    return () => {
      current = false;
    };
  }, [id]);
  return news ?? (nothingToRead ? NO_NEWS : null);
}

/** What this phone has of the share `next` leads to, for the pages that say nothing else of what it keeps. Null until it is read, and with no share. */
export function useShareAhead(next: string): ShareState | null {
  const id = shareIn(next);
  const [share, setShare] = useState<ShareState | null>(null);
  useEffect(() => {
    if (id === null || browserCaches() === null) return;
    let current = true;
    void shareAhead(id).then((read) => {
      if (current) setShare(read);
    });
    return () => {
      current = false;
    };
  }, [id]);
  return share;
}

const ASKS_FIRST = "Nothing is saved until you choose Save.";

/**
 * The line under the heading on the way to a share (USE-213). `share`: what
 * this phone has of it, once that is read.
 *
 * A share kept to be saved later is saved by itself after signing in, so the
 * second sentence goes. A new account's first page removes it, so on the
 * create-account page (`create`) the whole line goes. Words that go leave
 * their space, so nothing below them moves, and a screen reader finds none.
 */
export function ShareLine({ next, share, create = false }: { next: string; share: ShareState | null; create?: boolean }) {
  if (!leadsToShare(next)) return null;
  const line = "mt-2 text-body-sm text-muted";
  const first = create ? "Create an account to see what was shared." : "Sign in to see what was shared.";
  if (share !== "kept") return <p className={line}>{`${first} ${ASKS_FIRST}`}</p>;
  if (create) return <p className={`${line} ${KEPT_CLASS}`}>{`${first} ${ASKS_FIRST}`}</p>;
  return (
    <p className={line}>
      {first} <span className={KEPT_CLASS}>{ASKS_FIRST}</span>
    </p>
  );
}
