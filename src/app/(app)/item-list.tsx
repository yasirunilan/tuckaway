"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { Button, TEXT_LINK } from "@/components/button";
import { ClockIcon, ErrorIcon, EyeOffIcon, ImageIcon, LinkIcon, NoteIcon, PadlockIcon, SpinnerIcon } from "@/components/icons";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { fetchMore } from "@/lib/items/client";
import { appendPage, listFor, rowsOf, setMore, startList } from "@/lib/items/list-state";
import { itemPath, noteOpened, seenFor, takeReturnFocus, watchSeen, withSeen } from "@/lib/items/opened";
import { rowView, type ItemsPage, type ListItem } from "@/lib/items/summary";
import { relativeTime } from "@/lib/items/time";
import { addedFor } from "@/lib/save/state";

import { useSave } from "./save-provider";

const STORAGE_BASE = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const KIND_ICON = { link: LinkIcon, image: ImageIcon, note: NoteIcon } as const;

// The times on screen are refreshed twice a minute. The first render in the
// browser repeats the server's clock and time zone, so the two agree, and the
// device's own take over straight after.
const TICK_MS = 30_000;
function everyTick(onTick: () => void) {
  const timer = setInterval(onTick, TICK_MS);
  return () => clearInterval(timer);
}
const never = () => () => {};

function useClock(serverNow: number): { now: number; timeZone: string | undefined } {
  const now = useSyncExternalStore(
    everyTick,
    () => Math.floor(Date.now() / TICK_MS) * TICK_MS,
    () => serverNow,
  );
  const inBrowser = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  return { now, timeZone: inBrowser ? undefined : "UTC" };
}

/**
 * The rows saved in this visit that belong to `owner`. Telling the shared
 * state whose list is on screen empties it of anyone else's; until that has
 * happened, `addedFor` already hands back nothing of theirs.
 */
function useAdded(owner: string): ListItem[] {
  const { state, dispatch } = useSave();
  useEffect(() => dispatch({ type: "claim", owner }), [dispatch, owner]);
  return addedFor(state, owner);
}

/**
 * Shown in place of every item once the server has said that the session
 * belongs to another account than this page was drawn for. Nothing held for
 * either account is drawn beside it. The button loads the page again, as a
 * new document, for whoever is signed in now.
 */
export function StaleNotice() {
  return (
    <section className="px-6 pt-[120px] md:px-0" role="alert">
      <h2 className="font-serif text-heading font-medium">This tab is out of date</h2>
      <p className="mt-3 text-body-sm text-muted">You&apos;re signed in to a different account now. Reload to see that account&apos;s items.</p>
      <Button variant="outlined" onClick={() => window.location.reload()} className="mt-6">
        Reload
      </Button>
    </section>
  );
}

function Thumbnail({ item }: { item: ListItem }) {
  const [broken, setBroken] = useState(false);
  const Icon = KIND_ICON[item.kind];
  return (
    // Sized in px: a thumbnail does not grow with the text size.
    <span className="relative flex size-[56px] shrink-0 items-center justify-center overflow-hidden rounded-control bg-sunken text-muted">
      <Icon size={20} />
      {item.thumbUrl && !broken ? (
        // Not next/image: that would pull a private, signed image through the
        // app server's image cache. The address is a signed link to this
        // app's own storage, or a preview made on this device.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={item.thumbUrl}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : null}
    </span>
  );
}

/**
 * One part of the metadata line. Each part carries the " · " that comes
 * before it inside its own left padding, and the line is pulled left by the
 * same amount and clipped. So the dot of whichever part starts a line falls
 * outside the line, and no line can start or end with a separator.
 */
export function MetaPart({ className = "", children }: { className?: string; children: ReactNode }) {
  return (
    <span className={`relative flex max-w-full min-w-0 items-center gap-1.5 pl-4 ${className}`}>
      <span aria-hidden="true" className="absolute left-0 w-4 text-center text-muted">
        ·
      </span>
      {children}
    </span>
  );
}

// A row that is a link: filled on hover and press, and outlined just inside
// its own edges when its link has keyboard focus.
const ROW_LINK = "hover:bg-sunken active:bg-sunken has-[a:focus-visible]:outline-2 has-[a:focus-visible]:-outline-offset-2 has-[a:focus-visible]:outline-accent";

function ItemRow({ item, now, timeZone }: { item: ListItem; now: number; timeZone: string | undefined }) {
  const view = rowView(item);
  const Icon = KIND_ICON[item.kind];
  const time = item.status === "uploading" ? "" : relativeTime(item.createdAt, now, timeZone);
  // Where the row leads: the item's own page, by an id of the fixed shape and
  // nothing else from the item. An image still on its way has no page yet.
  const href = item.status === "uploading" ? null : itemPath(item.id);
  const title = (
    <>
      <span className="sr-only">{view.kindLabel}: </span>
      <bdi>{item.title}</bdi>
    </>
  );

  // Everything saved is drawn as text. Nothing from an item becomes markup,
  // a class name, a style or an address. Saved text sits in <bdi>, so the
  // direction of its letters cannot reorder the text around it.
  return (
    <li className={`relative flex min-h-16 items-center gap-3 border-b border-border px-4 py-3.5 md:px-0 ${href ? ROW_LINK : ""}`}>
      <div className="min-w-0 flex-1">
        <p className={`line-clamp-2 font-serif text-title font-medium wrap-anywhere ${view.titleMuted ? "text-muted" : ""}`}>
          {href ? (
            // The title is the link, and its hit area is stretched over the
            // whole row, above the thumbnail. Not prefetched: no item is read
            // and no picture link is signed until the row is pressed.
            <Link href={href} prefetch={false} onNavigate={() => noteOpened(item.id)} className="outline-none after:absolute after:inset-0 after:z-1">
              {title}
            </Link>
          ) : (
            title
          )}
        </p>
        <p className="mt-1 overflow-hidden text-meta text-muted">
          <span className="-ml-4 flex flex-wrap items-center">
            {view.status ? (
              <MetaPart className={view.status.tone === "danger" ? "text-danger" : "text-pending"}>
                {view.status.tone === "danger" ? (
                  <ErrorIcon />
                ) : (
                  <>
                    <SpinnerIcon className="animate-spin motion-reduce:hidden" />
                    <ClockIcon className="hidden motion-reduce:block" />
                  </>
                )}
                {view.status.text}
              </MetaPart>
            ) : (
              <MetaPart>
                <Icon />
                <bdi className="truncate">{view.source}</bdi>
              </MetaPart>
            )}
            {time ? (
              <MetaPart>
                <time dateTime={item.createdAt}>{time}</time>
              </MetaPart>
            ) : null}
            {item.notAnalyzed ? (
              <MetaPart>
                <EyeOffIcon />
                Not analyzed
              </MetaPart>
            ) : null}
          </span>
        </p>
      </div>
      {item.kind === "note" ? null : <Thumbnail item={item} />}
    </li>
  );
}

function EmptyState() {
  return (
    <section className="px-6 pt-[120px] md:px-0">
      <h2 className="font-serif text-heading font-medium">Nothing saved yet</h2>
      <p className="mt-3 text-body-sm text-muted">
        <span className="md:hidden">Tap Save</span>
        <span className="hidden md:inline">Use Save</span> to keep a link, a note or an image. It will be here when you need it.
      </p>
      <p className="mt-6 flex items-start gap-2 text-meta text-muted">
        <PadlockIcon className="mt-px" />
        <span>Only you can see what you save.</span>
      </p>
    </section>
  );
}

export function SectionLabel({ children = "Recent" }: { children?: string }) {
  return <h2 className="mt-4 border-b border-border px-4 pb-2 text-caps font-medium tracking-[0.06em] text-muted uppercase md:px-0">{children}</h2>;
}

type ItemListProps = {
  /** Whose list this is, from the server. Everything held here is held for them only. */
  owner: string;
  initial: ItemsPage;
  serverNow: number;
};

/**
 * The home list, or the out-of-date notice in its place. The list itself is a
 * separate component so that it is taken down, with every row it holds, the
 * moment the notice goes up.
 */
export function ItemList(props: ItemListProps) {
  const { state } = useSave();
  return state.stale ? <StaleNotice /> : <LoadedList {...props} />;
}

/** What was saved in this visit, then what the server sent, newest first. */
function LoadedList({ owner, initial, serverNow }: ItemListProps) {
  const { dispatch } = useSave();
  const added = useAdded(owner);
  const { now, timeZone } = useClock(serverNow);
  const [held, setHeld] = useState(() => startList(owner, initial));
  // Not `held` as it is: if it was filled for another account, it is not drawn.
  const list = listFor(held, owner, initial);
  // What the item page has since seen of a row (it became ready, say) is laid
  // over what the list was loaded with. Only ever this account's.
  const seen = useSyncExternalStore(
    watchSeen,
    () => seenFor(owner),
    () => seenFor(owner),
  );
  const items = withSeen(rowsOf(list, added), seen);

  // Runs when the list is drawn and again each time it is shown after being
  // left: coming back from an item puts focus on the row that was opened. It
  // waits a moment, because the router shows the list again from inside the
  // very history event that says the person came back.
  const rows = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => {
      const path = takeReturnFocus();
      if (!path) return;
      for (const link of rows.current?.querySelectorAll("a") ?? []) {
        if (link.getAttribute("href") === path) link.focus({ preventScroll: true });
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  async function showMore() {
    if (!list.nextCursor || list.more === "loading") return;
    setHeld((current) => setMore(listFor(current, owner, initial), owner, "loading"));
    const page = await fetchMore((input, init) => fetch(input, init), list.nextCursor, STORAGE_BASE, owner);
    if (page === "account_changed") {
      // Nothing from the reply is kept, and everything on screen goes.
      dispatch({ type: "account_changed" });
      return;
    }
    setHeld((current) => {
      if (page === "signed_out") return setMore(current, owner, "signed_out");
      return page ? appendPage(current, owner, page) : setMore(current, owner, "failed");
    });
  }

  if (items.length === 0) return <EmptyState />;

  return (
    // The bottom space keeps the floating Save button off the last row.
    <section className="pb-24 md:pb-10">
      <SectionLabel />
      <ul ref={rows}>
        {items.map((item) => (
          <ItemRow key={item.id} item={item} now={now} timeZone={timeZone} />
        ))}
      </ul>
      {list.nextCursor ? (
        <div className="px-4 pt-4 md:px-0">
          {/* Always present, so a screen reader announces the failure when it appears. */}
          <div role="alert" className={`empty:hidden ${list.more === "signed_out" ? "" : "mb-3"}`}>
            {list.more === "failed" || list.more === "signed_out" ? (
              <p className="flex items-start gap-2 text-label text-danger">
                <ErrorIcon className="mt-0.5" />
                <span>{list.more === "signed_out" ? "You've been signed out. Sign in again to see more." : "Couldn't load more."}</span>
              </p>
            ) : null}
          </div>
          {list.more === "signed_out" ? (
            // A plain link, so the sign-in page loads as a new document.
            <a href={SIGN_IN_PATH} className={TEXT_LINK}>
              Sign in again
            </a>
          ) : (
            // A button, never loading on scroll: the page does not move on its own.
            <Button variant="outlined" onClick={showMore} disabled={list.more === "loading"}>
              {list.more === "loading" ? "Loading…" : list.more === "failed" ? "Try again" : "Show more"}
            </Button>
          )}
        </div>
      ) : null}
    </section>
  );
}

/**
 * Shown in place of the list when the first page could not be read. Saving
 * still works from here, so what is saved meanwhile is listed first: without
 * that, the sheet would close and nothing on screen would say it worked.
 */
export function LoadError(props: { owner: string; serverNow: number }) {
  const { state } = useSave();
  return state.stale ? <StaleNotice /> : <LoadErrorScreen {...props} />;
}

function LoadErrorScreen({ owner, serverNow }: { owner: string; serverNow: number }) {
  const router = useRouter();
  const added = useAdded(owner);
  const { now, timeZone } = useClock(serverNow);
  return (
    <>
      {added.length > 0 ? (
        <section>
          <SectionLabel>Saved in this visit</SectionLabel>
          <ul>
            {added.map((item) => (
              <ItemRow key={item.id} item={item} now={now} timeZone={timeZone} />
            ))}
          </ul>
        </section>
      ) : null}
      <section className={added.length > 0 ? "px-6 pt-10 pb-24 md:px-0 md:pb-10" : "px-6 pt-[120px] md:px-0"} role="alert">
        <h2 className="font-serif text-heading font-medium">Couldn&apos;t load your items</h2>
        <p className="mt-3 text-body-sm text-muted">Check your connection and try again.</p>
        <Button variant="outlined" onClick={() => router.refresh()} className="mt-6">
          Try again
        </Button>
      </section>
    </>
  );
}
