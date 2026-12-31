"use client";

import { notFound, useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type AnimationEvent, type ReactNode, type Ref } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button, BUTTON_LINK, TEXT_LINK } from "@/components/button";
import { ClockIcon, ErrorIcon, ExternalLinkIcon, EyeOffIcon, ImageIcon, InfoIcon, LinkIcon, NoteIcon, PauseCircleIcon, SpinnerIcon } from "@/components/icons";
import { LateAlert } from "@/components/late-alert";
import { PICTURE_FADE } from "@/components/motion";
import { BUSY_CHECK_NOW_TEXT, BUSY_NOT_STARTED_TEXT, BUSY_PICTURE_TEXT, BUSY_SHOW_ALL_TEXT } from "@/lib/auth/busy-words";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { pausedNow } from "@/lib/budget/notice";
import type { BudgetStatus } from "@/lib/budget/status";
import type { ItemDetail } from "@/lib/items/detail";
import { analyzeItem, checkImage, fetchItem, fetchText, isOverAllowance, isRefusal, isSlowed, retryItem, type Fetcher, type Refusal, type Slowed } from "@/lib/items/detail-client";
import {
  collapsed,
  detailTitle,
  editedLine,
  failedParagraph,
  KIND_WORD,
  linkTarget,
  writtenAddress,
  notAnalyzedParagraph,
  PENDING_PARAGRAPH,
  READ_TEXT_LABEL,
  savedAt,
  shortAddress,
  UNREADABLE_PARAGRAPH,
} from "@/lib/items/detail-view";
import type { WaitingItemWatch } from "@/lib/items/live";
import { dropHandOff, goneFor, noteDeleted, noteGone, notePictureShape, noteSeen, openedFromList, pictureShapeFor, watchSeen } from "@/lib/items/opened";
import { offersTryAgain } from "@/lib/items/read-failure";
import { displayTitle, rowView, toListItem, UNREADABLE_TITLE, unreadableListItem, type ItemSource } from "@/lib/items/summary";
import type { DataBudget } from "@/lib/limits/data-budget";
import { allowanceTime, beforePressLine, itemImageLine, readingNotice, readingPausedSaid } from "@/lib/limits/data-budget-words";
import { itemDataText, pictureText, type SlowDown } from "@/lib/limits/slow-down";
import { sendSmallCopy } from "@/lib/save/client";
import { smallCopyOfShown } from "@/lib/save/shrink";

import { useBlobAddress } from "../../blob-address";
import { PausedNotice, usePauseClock } from "../../budget-notice";
import { BusyLine } from "../../busy-line";
import { useDialogClosed } from "../../dialog-closed";
import { MetaPart, useDeleted } from "../../item-row";
import { focusStillOn, useLineFocus } from "../../line-focus";
import { BACK_CHANGE } from "../../page-change-types";
import { usePageShown } from "../../page-shown";
import { RowsArrive } from "../../rows-arrive";
import { useSave } from "../../save-provider";
import { checkSessionNow } from "../../session-watch";
import { SheetClose } from "../../sheet-parts";
import { SlowDownLine } from "../../slow-down-line";
import { StaleNotice } from "../../stale-notice";
import { DeleteItem } from "./delete-item";
import { EditTitleAndTags } from "./edit-sheet";
import { ItemHeading } from "./heading";
import { useItemClock, useItemWatch, useWaitingItem } from "./waiting-item";

// The item page. Everything saved is untrusted, whoever wrote it: a person, a
// fetched page or a model (threats 17 and 19). The rules, which the render
// test beside this file checks:
//
// - Every saved string is drawn as a text node, through React's escaping.
//   Never as markup, and never in a class, a style, an id, a title, an alt
//   text, an aria-label or the document's title.
// - Saved data reaches exactly three attributes, each through one function:
//   the href of the saved address's "Open" and of the "Open" for the address
//   it led to (`linkTarget`, which is `safeHttpUrl`, applied to each address
//   on its own), and the picture's src, which is only ever the item's own
//   image route (`imageUrlOf` on the server, `safeImageRoute` again in the
//   browser), or a `blob:` address this page made from that route's reply.
// - A name for screen readers that includes saved data, such as the host in
//   "Open link to example.com in a new tab", is made of text nodes: the
//   visible words plus visually hidden ones inside the control. The two
//   "Open" buttons shown when a link led somewhere else take their whole name
//   from one visually hidden span, with the visible words hidden from screen
//   readers, so Chrome adds no space before the comma (USE-84).

// "Checking…" stays at least this long, so a press is always seen to do something.
const CHECKING_MIN_MS = 600;
// A button that is busy keeps keyboard focus: it is marked, not disabled,
// and its handler ignores presses meanwhile.
const BUSY = "aria-disabled:text-muted";
// On the root element while the full-size picture is open.
const PAGE_LOCK = "overflow-hidden";
const KIND_ICON = { link: LinkIcon, image: ImageIcon, note: NoteIcon } as const;
const browserFetch: Fetcher = (input, init) => fetch(input, init);

const BLOCK = "mt-5 border-t border-border pt-5";
const SAVED_TEXT = "whitespace-pre-wrap wrap-anywhere";
const never = () => () => {};

/** What to do with a refusal that is not the control's own to show. Returns what is left for the control. */
type Settle = (refusal: Refusal) => "signed_out" | "session_busy" | "failed" | null;

function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p data-fade-in className="flex items-start gap-2 text-label text-danger">
      <BesideLine>
        <ErrorIcon />
      </BesideLine>
      <span>{children}</span>
    </p>
  );
}

/** A read turned away for the request limits (USE-116), where the page has no words of its own for it: no usable answer. */
function orFailed<T>(result: T | Slowed): T | "failed" {
  return isSlowed(result) ? "failed" : result;
}

const SIGNED_OUT = "You've been signed out. Sign in again to continue.";

/**
 * Under the control that was pressed, when the reply says the session is
 * gone. `replaces`: the press whose button it takes the place of, so focus
 * moves to "Sign in again", in the task that takes the button away (USE-251),
 * rather than being lost with the button. A screen reader that lands on the
 * link drops what was waiting to be said, so the message is then said 2
 * seconds later, and is drawn outside any other alert (USE-392).
 */
function SignedOut({ replaces = null }: { replaces?: object | null }) {
  const link = useRef<HTMLAnchorElement>(null);
  const takeFocus = replaces !== null;
  useLayoutEffect(() => {
    if (takeFocus) link.current?.focus();
  }, [takeFocus]);
  return (
    <>
      <ErrorLine>{SIGNED_OUT}</ErrorLine>
      {takeFocus ? <LateAlert words={SIGNED_OUT} answer={replaces} /> : null}
      {/* A plain link, so the sign-in page loads as a new document. */}
      <a ref={link} href={SIGN_IN_PATH} className={TEXT_LINK}>
        Sign in again
      </a>
    </>
  );
}

function SectionLabel({ id, children }: { id?: string; children: string }) {
  return (
    <h2 id={id} className="scroll-mt-4 text-label font-medium text-muted">
      {children}
    </h2>
  );
}

/**
 * Shown in place of the item when it could not be read. It replaces the
 * loading bars as home's error replaces its own, fading in over 100ms as one
 * block, once (look A's moment 9; docs/DESIGN.md, A5), and at once with
 * reduced motion.
 */
export function ItemLoadError() {
  const router = useRouter();
  const { state } = useSave();
  if (state.stale) return <StaleNotice />;
  return (
    <RowsArrive>
      <section className="px-6 pt-[120px] md:px-0" role="alert">
        <h1 className="font-serif text-heading font-medium">Couldn&apos;t load this item</h1>
        <p className="mt-3 text-body-sm text-muted">Check your connection and try again.</p>
        <Button variant="outlined" onClick={() => router.refresh()} className="mt-6">
          Try again
        </Button>
      </section>
    </RowsArrive>
  );
}

/**
 * Tells the list what the item page sees of `item`. Where the title came from
 * goes with it, so a search row keeps the reason its new title does not show
 * (USE-50). `fresh`: read from the server just now, after the page's own ask
 * found it finished (`noteSeen`).
 */
function noteRow(owner: string, item: ItemDetail, options: { fresh?: boolean } = {}) {
  const source: ItemSource = {
    id: item.id,
    kind: item.kind,
    status: item.status,
    sourceUrl: item.url,
    note: item.note,
    skipAi: item.skipAi,
    createdAt: item.createdAt,
    title: item.title,
    sharedTitle: item.sharedTitle,
  };
  // An item that can't be read shows the same fixed state in its row (USE-136).
  const row = item.unreadable ? unreadableListItem(source) : toListItem(source);
  const titleFrom = item.unreadable ? "kind" : displayTitle(source).from;
  noteSeen(owner, item.id, { status: row.status, title: row.title, titleFrom, site: row.site, notAnalyzed: row.notAnalyzed, unreadable: row.unreadable, heading: row.heading }, options);
}

type ItemScreenProps = {
  /** Whose item this is, from the server. Every request the page makes names them. */
  owner: string;
  initial: ItemDetail;
  /**
   * "Don't analyze new items" is on, so "Try again" (USE-54) and "Analyze
   * this" (USE-61) are paused. Null when it could not be read: the buttons
   * are drawn, and a press is refused.
   */
  retryPaused?: boolean | null;
  /** The daily AI ceilings as the server saw them when the page was read (USE-100). Null when they could not be read. */
  budget?: BudgetStatus | null;
  /** The account's image allowance as the server saw it when the page was read (USE-166). Null when it could not be read. */
  dataBudget?: DataBudget | null;
  /** When the page was read, for the notice's first render. */
  serverNow?: number;
  /** Whether this deployment keeps backups (USE-47), for the delete confirmation. */
  backups?: boolean;
};

/** One saved item, or the out-of-date notice in its place. */
export function ItemScreen({ owner, initial, retryPaused = null, budget: pageBudget = null, dataBudget = null, serverNow = 0, backups = false }: ItemScreenProps) {
  const { state, dispatch } = useSave();
  const router = useRouter();
  const [arriving, attachArrival, onArrivalEnd] = useArrival();
  const [item, setItem] = useState(initial);
  // The ceilings as the page read them, then as the page's asks about its
  // waiting item bring them (USE-172's PR (b)), so a pause notice stays current.
  const [budget, setBudget] = useState(pageBudget);
  const watch = useItemWatch(owner, initial, serverNow);
  const [gone, setGone] = useState(false);
  // The account changed when a delete was asked for: the notice says nothing was deleted.
  const [deleteRefused, setDeleteRefused] = useState(false);
  // The account changed when a correction was saved, or when "Analyze this"
  // was pressed: the notice says the item wasn't changed.
  const [correctRefused, setCorrectRefused] = useState(false);

  // The router keeps this page, hidden, after it is left. Shown again (by
  // Forward, say) after its item was deleted, it is a missing item. While
  // this page is on its way out after deleting, it is drawn as it was, so the
  // owner never sees "Page not found" for what they just deleted; hiding the
  // page ends that.
  const deleted = useDeleted(owner).has(initial.id);
  const [leaving, setLeaving] = useState(false);
  useLayoutEffect(() => () => setLeaving(false), []);
  // Found gone by an answer, here or while hidden (USE-201): noted in the
  // document's memory, which outlives this page when the router draws it
  // afresh, as after "Page not found" and Forward.
  const goneHere = useSyncExternalStore(
    watchSeen,
    () => goneFor(owner).has(initial.id),
    () => false,
  );
  // An answer acts only on this page, and navigates or speaks only while it is shown (USE-201).
  const shown = usePageShown();

  // Deleted, or already gone. Came from home or search in this visit: one
  // step back, exactly as "Back" does. Opened directly: home takes this
  // entry's place, so the browser's Back does not land on the deleted address,
  // and it looks like a step back (BACK_CHANGE). Deleted while this page is
  // hidden, the owner stays where they went: home leaves the row out and says
  // "Item deleted.", read out and never focused, and this page, shown again,
  // says "Page not found" (USE-201).
  function leaveDeleted() {
    if (!shown()) {
      noteDeleted(owner, item.id, "announce");
      return;
    }
    setLeaving(true);
    const back = openedFromList(window.location.pathname);
    noteDeleted(owner, item.id, back ? "announce" : "focus");
    if (back) router.back();
    else router.replace("/", { transitionTypes: BACK_CHANGE });
  }
  // When an answer removes the control that had focus, where focus goes. A new
  // object each time, so asking twice for the same place still moves it.
  const [focusTo, setFocusTo] = useState<{ target: FocusTarget } | null>(null);
  const moveFocus = (target: FocusTarget) => setFocusTo({ target });
  // Read out by screen readers when it changes. Fixed words only: nothing
  // saved is ever placed in a status message. An answer that lands while the
  // page is hidden says nothing, then or once it is shown again (USE-201).
  const [announcement, setAnnouncement] = useState("");
  const say = (text: string) => {
    if (shown()) setAnnouncement((before) => said(before, text));
  };
  // What was said before the page was left may no longer be so once it is shown again: hiding the page empties the region.
  useLayoutEffect(() => () => setAnnouncement(""), []);

  // The list, if the person came from it, shows this item as it is now.
  useEffect(() => noteRow(owner, item), [owner, item]);
  // The page is drawn: what its row handed over for the first frame is used up (USE-313).
  useEffect(() => dropHandOff(initial.id), [initial.id]);

  // A reply that turns the open item into one that can't be shown (USE-136),
  // after "Check now", "Try again", "Analyze this", a save or the page's own
  // check, redraws the page without the control that had focus, and closes
  // an open edit sheet with what was typed in it. Focus goes to the heading,
  // which is read out; nothing else is said. It is never taken from what is
  // still on the page, such as "Back".
  const unreadableTitle = useRef<HTMLHeadingElement>(null);
  const wasUnreadable = useRef(initial.unreadable);
  useLayoutEffect(() => {
    const turned = item.unreadable && !wasUnreadable.current;
    wasUnreadable.current = item.unreadable;
    if (!turned) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    unreadableTitle.current?.focus();
  }, [item.unreadable]);

  // The picture's file won't open with the account's key (USE-140): the item
  // is one that can't be read. Only the picture's own check learns it; the
  // item's replies can't, so none of them turns the page back.
  const pictureUnreadable = useRef(false);
  const kept = (next: ItemDetail): ItemDetail => (pictureUnreadable.current && !next.unreadable ? { ...next, unreadable: true } : next);
  const pictureCantBeRead = () => {
    pictureUnreadable.current = true;
    // The effect above tells the list, and the one below moves focus.
    setItem((before) => kept(before));
  };

  // Replies taken, and how many there were when the page was last shown
  // (USE-201). A tap on its row asks for the server's answer as the kept
  // page is shown again, and the server may have read the item before a save
  // or a check that this page has heard back from since. So the answer never
  // undoes a reply that landed while it was on its way: never "Title saved."
  // over the title from before, nor a ready item turned back to waiting.
  // Answers carry no time of their own to order them by.
  const replies = useRef(0);
  const repliesWhenShown = useRef(0);
  useLayoutEffect(() => {
    repliesWhenShown.current = replies.current;
  }, []);

  // An item from a reply. The list is told as it lands, not only once it is
  // drawn: a page the router has hidden runs no effects, and Back pressed
  // the moment Save is leaves before the reply comes (USE-154).
  const showItem = (reply: ItemDetail, options: { fresh?: boolean } = {}) => {
    const next = kept(reply);
    noteRow(owner, next, options);
    replies.current += 1;
    setItem(next);
  };
  // After a correction, a reply that carries no address for the picture
  // leaves the one on screen.
  const takeItem = (reply: ItemDetail) => {
    const next = kept(reply);
    noteRow(owner, next);
    replies.current += 1;
    setItem((before) => (next.image && next.image.url === null && before.image ? { ...next, image: before.image } : next));
  };

  // The server's answer. The router keeps this page when it is left, and a
  // tap on its row shows it again as it was, with a new answer on its way
  // (USE-201; S3): once in, the answer wins over what the page showed at the
  // tap, in place, as A5's "A different title" says, but not over a reply
  // taken since (above). Its ceilings take the place of what the page's asks
  // brought (USE-172's PR (b)), so a pause that began or ended meanwhile shows
  // at once. Nothing is said and focus stays. Forward brings the same answer,
  // which changes nothing.
  const [answer, setAnswer] = useState(initial);
  if (answer !== initial) {
    setAnswer(initial);
    setBudget(pageBudget);
    setItem((before) => (replies.current === repliesWhenShown.current ? kept(initial) : before));
  }

  const settle: Settle = (refusal) => {
    if (refusal === "account_changed") {
      // Nothing from the reply is kept, and everything on screen goes.
      dispatch({ type: "account_changed" });
      return null;
    }
    if (refusal === "not_found") {
      noteGone(owner, item.id);
      setGone(true);
      return null;
    }
    return refusal;
  };

  // The item is not there any more: the same screen as for any other missing item.
  if (gone || goneHere || (deleted && !leaving)) notFound();
  if (state.stale) return <StaleNotice notDeleted={deleteRefused} notChanged={correctRefused} />;

  const onAccountChangedOnDelete = () => {
    setDeleteRefused(true);
    dispatch({ type: "account_changed" });
  };
  // Last on both pages below, under one key: a page that turns into "This
  // item can't be shown" keeps the same "Delete item" and confirmation, and
  // so a delete that is out and what it answers (USE-376).
  const deleteItem = <DeleteItem key="delete" item={item} owner={owner} onDeleted={leaveDeleted} onAccountChanged={onAccountChangedOnDelete} backups={backups} />;
  if (item.unreadable) {
    // Its saved content can't be read (USE-136, docs/DESIGN.md "This item
    // can't be read (USE-136)"): the header, one paragraph by kind and
    // Delete. No edit, no "Try again" or "Analyze this", no link, note or
    // picture: none of them is drawn, not even disabled.
    return (
      <article ref={attachArrival} onAnimationEnd={onArrivalEnd} className={`px-4 pt-6 md:px-0${arriving ? " item-arrive" : ""}`}>
        <UnreadableHeader ref={unreadableTitle} item={item} />
        {/* Where a status block would be. */}
        <p className="mt-5 text-body-sm text-muted">{UNREADABLE_PARAGRAPH[item.kind]}</p>
        {deleteItem}
      </article>
    );
  }

  const waiting = item.status === "pending" || item.status === "failed";
  // The image allowance holds this item back (USE-166): an image, with the
  // allowance reached when the page was read. It ranks after "off" and
  // credit, which say why nothing is read at all, and before the whole app's
  // pause and the user's own ceiling (docs/DESIGN.md, "Image allowance
  // (USE-166)", section 4). Never for a note or a link, which are still read.
  const allowance = item.kind === "image" && dataBudget?.reached && budget?.paused !== "off" && budget?.paused !== "credit" ? dataBudget : null;
  return (
    <article ref={attachArrival} onAnimationEnd={onArrivalEnd} className={`px-4 pt-6 md:px-0${arriving ? " item-arrive" : ""}`}>
      <Header item={item} focus={focusTo?.target === "title" ? focusTo : null} />
      {/* In every status of a loaded item, directly under the header (USE-50). */}
      <EditTitleAndTags
        item={item}
        owner={owner}
        onSaved={(saved, words) => {
          takeItem(saved);
          say(words);
        }}
        onItem={takeItem}
        onAccountChanged={() => {
          setCorrectRefused(true);
          dispatch({ type: "account_changed" });
        }}
        onGone={() => {
          noteGone(owner, item.id);
          setGone(true);
        }}
      />
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {item.status === "pending" ? (
        <PendingBlock
          item={item}
          owner={owner}
          onItem={showItem}
          say={say}
          settle={settle}
          moveFocus={moveFocus}
          focus={focusTo?.target === "check" ? focusTo : null}
          budget={budget}
          onBudget={setBudget}
          allowance={allowance}
          serverNow={serverNow}
          watch={watch}
        />
      ) : null}
      {item.status === "failed" ? (
        <FailedBlock
          item={item}
          owner={owner}
          paused={retryPaused === true}
          onItem={showItem}
          say={say}
          settle={settle}
          moveFocus={moveFocus}
          focus={focusTo?.target === "retry" || focusTo?.target === "status" ? focusTo : null}
          allowance={allowance}
          serverNow={serverNow}
          watch={watch}
        />
      ) : null}
      {item.image ? (
        <Picture id={item.id} owner={owner} initialUrl={item.image.url} needsSmall={item.image.small === false} settle={settle} onUnreadable={pictureCantBeRead} />
      ) : null}
      {item.kind === "link" && item.url ? <LinkBlock address={item.url} finalUrl={item.finalUrl} /> : null}
      {item.note ? (
        <section className={BLOCK}>
          <LongText label="Your note" what="of your note" start={item.note} more={false} bodyClass="text-body" settle={settle} />
        </section>
      ) : null}
      {/* The summary and the read text once described; the tags in every status (USE-50). */}
      <Described item={item} owner={owner} settle={settle} described={!item.skipAi && !waiting} />
      {item.skipAi ? (
        // In place of the summary and the read text. No label and no icon:
        // the metadata line already carries both.
        <section className={BLOCK}>
          <p className="text-body-sm text-muted">{notAnalyzedParagraph(item.kind, item.titleChanged, item.tags.length > 0, item.sharedTitle !== null)}</p>
          {/* Only on a ready item: a failed one marked "don't analyze" stays as it was (USE-61). */}
          {item.status === "ready" ? (
            <AnalyzeThis
              item={item}
              owner={owner}
              paused={retryPaused === true}
              onItem={showItem}
              say={say}
              allowance={allowance}
              serverNow={serverNow}
              watch={watch}
              settle={(refusal) => {
                // Nothing was written or sent, and the notice says so.
                if (refusal === "account_changed") setCorrectRefused(true);
                return settle(refusal);
              }}
              moveFocus={moveFocus}
            />
          ) : null}
        </section>
      ) : null}
      {/* Last on the page, in every status. */}
      {deleteItem}
    </article>
  );
}

/**
 * Look A's moment 9 on the item page (USE-312; docs/DESIGN.md, A5 and A6):
 * as the item takes the loading shape's place, all of it but its title fades
 * in over 100ms (`.item-arrive` in src/app/globals.css), and it all shows at
 * once with reduced motion. The title is drawn at once, so a first frame's
 * title, drawn the same, stays as it was. As with home's rows
 * (rows-arrive.tsx), the fade is in CSS, so it also plays when the server's
 * answer comes before the page's script runs, and the class goes once the
 * fade has played, so a page the router kept, hidden, doesn't fade again
 * when it is shown.
 */
function useArrival() {
  const [arriving, setArriving] = useState(true);
  // As the article is put in, and again when a hidden page is shown.
  const attach = useCallback((article: HTMLElement | null) => {
    // It played before the page's script ran, or there was none to play.
    if (article && (typeof article.getAnimations !== "function" || !article.getAnimations({ subtree: true }).some((animation) => (animation as CSSAnimation).animationName === ARRIVAL_FADE))) setArriving(false);
  }, []);
  // Its parts all start and end the fade together. Other animations in the
  // page, such as a sheet's, are not it.
  const onAnimationEnd = (event: AnimationEvent<HTMLElement>) => {
    if (event.animationName === ARRIVAL_FADE) setArriving(false);
  };
  return [arriving, attach, onAnimationEnd] as const;
}

/** The keyframes `.item-arrive` plays. */
const ARRIVAL_FADE = "fade-in";

/**
 * Where focus goes when an answer removes the control that had it. `status`:
 * a failed item's status line and paragraph, when it has no "Try again"
 * (USE-207).
 */
type FocusTarget = "title" | "check" | "retry" | "status";
/** A request to take the focus: set when this part is where it should go. */
type FocusRequest = { target: FocusTarget } | null;

/**
 * Focus the element when a request for it arrives. A layout effect, so focus
 * moves in the same task as the change that removed the old control, before
 * anything is painted or read out.
 */
function useTakeFocus<Element extends HTMLElement>(request: FocusRequest) {
  const element = useRef<Element>(null);
  useLayoutEffect(() => {
    if (request) element.current?.focus();
  }, [request]);
  return element;
}

function Header({ item, focus }: { item: ItemDetail; focus: FocusRequest }) {
  const Icon = KIND_ICON[item.kind];
  const title = useTakeFocus<HTMLHeadingElement>(focus);
  // The first render in the browser repeats the server's, which has no device
  // time zone; the device's own takes over straight after.
  const inBrowser = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  const saved = savedAt(item.createdAt, inBrowser ? undefined : "UTC");
  const edited = editedLine(item);
  return (
    <header>
      {/* Focusable from script only, for when the item becomes ready under a control that had focus. */}
      <ItemHeading ref={title} kind={item.kind} words={detailTitle(item)} focusable />
      <p className="mt-2 overflow-hidden text-meta text-muted">
        <span className="-ml-4 flex flex-wrap items-center">
          <MetaPart icon={<Icon />}>{KIND_WORD[item.kind]}</MetaPart>
          {saved ? (
            <MetaPart>
              <span>
                Saved{" "}
                <time dateTime={item.createdAt}>
                  {saved.date} at {saved.time}
                </time>
              </span>
            </MetaPart>
          ) : null}
          {item.skipAi && item.status === "ready" ? (
            <MetaPart icon={<EyeOffIcon />}>Not analyzed</MetaPart>
          ) : null}
        </span>
      </p>
      {item.tokenLabel ? (
        <p className="mt-1 text-meta text-muted wrap-anywhere">
          Added with <bdi>{item.tokenLabel}</bdi>
        </p>
      ) : null}
      {/* Which words are the owner's (USE-50). Fixed words. */}
      {edited ? <p className="mt-1 text-meta text-muted">{edited}</p> : null}
    </header>
  );
}

/**
 * The header of an item whose saved content can't be read (USE-136): the
 * fixed words as the heading, then the kind and when it was saved. Nothing
 * saved, not even the token's label or the status.
 */
function UnreadableHeader({ item, ref }: { item: ItemDetail; ref: Ref<HTMLHeadingElement> }) {
  const Icon = KIND_ICON[item.kind];
  // As in Header: the first render repeats the server's, in UTC.
  const inBrowser = useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
  const saved = savedAt(item.createdAt, inBrowser ? undefined : "UTC");
  return (
    <header>
      {/* Focusable from script only, for when a reply turns the open item into this state. */}
      <ItemHeading ref={ref} kind={item.kind} words={UNREADABLE_TITLE} unreadable focusable />
      <p className="mt-2 overflow-hidden text-meta text-muted">
        <span className="-ml-4 flex flex-wrap items-center">
          <MetaPart icon={<Icon />}>{KIND_WORD[item.kind]}</MetaPart>
          {saved ? (
            <MetaPart>
              <span>
                Saved{" "}
                <time dateTime={item.createdAt}>
                  {saved.date} at {saved.time}
                </time>
              </span>
            </MetaPart>
          ) : null}
        </span>
      </p>
    </header>
  );
}

/**
 * `still`: reading is paused, so the clock stands still in place of the
 * spinner (USE-100). `calm`: a failed item, which is saved, so its words are
 * in the foreground with the info icon on their first line, never in
 * `danger` (USE-207).
 */
function StatusWords({ tone, still = false, children }: { tone: "pending" | "calm"; still?: boolean; children: string }) {
  if (tone === "calm") {
    return (
      <p className="flex items-start gap-1.5 text-label font-medium text-foreground">
        <BesideLine>
          <InfoIcon />
        </BesideLine>
        <span>{children}</span>
      </p>
    );
  }
  return (
    <p className="flex items-start gap-1.5 text-label font-medium text-pending">
      <BesideLine>
        {still ? (
          <ClockIcon />
        ) : (
          <>
            <SpinnerIcon className="animate-spin motion-reduce:hidden" />
            <ClockIcon className="hidden motion-reduce:block" />
          </>
        )}
      </BesideLine>
      <span>{children}</span>
    </p>
  );
}

/**
 * Two lines with an icon, no box and nothing to press, in the slot of the
 * AI pauses' notice (USE-38): the image allowance holds this image back
 * (USE-166). Not a live region: it is read in page order.
 */
function AllowanceNotice({ line1, line2 }: { line1: string; line2: string }) {
  return (
    <div className="mt-2 flex items-start gap-2">
      <BesideLine text="label">
        <PauseCircleIcon size={20} className="text-pending" />
      </BesideLine>
      <div className="min-w-0">
        <p className="text-label font-medium text-pending">{line1}</p>
        <p className="mt-1 text-meta text-muted">{line2}</p>
      </div>
    </div>
  );
}

/**
 * The line before "Try again" or "Analyze this" on an image while the
 * allowance is reached (USE-166): the press still works, and queues the
 * image to wait. A wait with a known end, so the pause circle in `pending`.
 */
function AllowanceBeforePress({ children }: { children: string }) {
  return (
    <p className="mt-2 flex items-start gap-2 text-meta text-muted">
      <BesideLine>
        <PauseCircleIcon className="text-pending" />
      </BesideLine>
      <span>{children}</span>
    </p>
  );
}

/** When the allowance starts again, in the browser's own time, or null in the server's render. */
const allowanceClock = (allowance: DataBudget, clock: { now: number; inBrowser: boolean }) => (clock.inBrowser ? allowanceTime(allowance.resetsAt, clock.now) : null);

/** What the page says once a press has queued an image: reading is paused while the allowance holds it (USE-166). */
const queuedWords = (kind: ItemDetail["kind"], allowance: DataBudget | null) => (allowance ? readingPausedSaid(allowanceTime(allowance.resetsAt, Date.now())) : readingWords(kind));

/** The same words twice in a row would not be read out the second time; a trailing no-break space makes them a change. */
const said = (before: string, text: string) => (before === text ? `${text} ` : text);

type PendingProps = {
  item: ItemDetail;
  owner: string;
  /** `fresh`: read just now because the page's own ask found the item finished. */
  onItem(item: ItemDetail, options?: { fresh?: boolean }): void;
  say(text: string): void;
  settle: Settle;
  moveFocus(target: FocusTarget): void;
  /** Set when this block's button should take the focus. */
  focus: FocusRequest;
  /** For a waiting item's notice (USE-100). */
  budget?: BudgetStatus | null;
  /** An answer to the page's asks brought the ceilings, while the item waits: the notice follows them. */
  onBudget?(budget: BudgetStatus): void;
  /** The account's image allowance, when it holds this image back (USE-166); null otherwise. */
  allowance?: DataBudget | null;
  serverNow?: number;
  /** The page's asks about its item while it waits (USE-172's PR (b)). A press that sends it back to be read tells it. */
  watch: WaitingItemWatch;
};

const failedWords = (kind: ItemDetail["kind"]) => rowView({ kind, status: "failed", site: null }).status?.text ?? "";
const readingWords = (kind: ItemDetail["kind"]) => rowView({ kind, status: "pending", site: null }).status?.text ?? "";

/**
 * Whether a failed item shows "Try again", or the paused sentence in its
 * place: never for an item marked "don't analyze", which is never read, and
 * only when another try could work (USE-207). Only a hint: `retry_item`
 * decides from the same stored value.
 */
const triesAgain = (item: Pick<ItemDetail, "skipAi" | "readFailure">) => !item.skipAi && offersTryAgain(item.readFailure);

/**
 * What the page says, and where focus goes, when an answer turns the page
 * into a failed item (docs/DESIGN.md "A link whose page can't be read
 * (USE-207)", section 7). With "Try again", the status words are said and
 * focus goes to it. Without, nothing is said and focus goes to the status
 * line and paragraph, so they are read once and the reason is heard.
 */
export function afterFailedFound(item: Pick<ItemDetail, "kind" | "skipAi" | "readFailure">): { say: string | null; focus: FocusTarget } {
  return triesAgain(item) ? { say: failedWords(item.kind), focus: "retry" } : { say: null, focus: "status" };
}

/**
 * What the page says, and where focus goes, when "Analyze this" reads the
 * item again (USE-61): after an answer that it is no longer a ready item
 * marked "don't analyze", or after no usable answer. `focus` is null when the
 * item is still not analyzed: the button stays, and so does focus. `say` is
 * null when nothing is said.
 */
export function afterAnalyzeFound(item: Pick<ItemDetail, "kind" | "status" | "skipAi" | "readFailure">): { say: string | null; focus: FocusTarget | null } {
  if (item.status === "pending") return { say: readingWords(item.kind), focus: "check" };
  if (item.status === "failed") return afterFailedFound(item);
  if (item.skipAi) return { say: "Not analyzed", focus: null };
  return { say: "Ready", focus: "title" };
}

/**
 * What the page says, and where focus goes, when "Try again" finds the item
 * already read and asks for it again. That answer can, rarely, be another
 * status by then, and the words follow the status that came back.
 */
export function afterRetryFound(item: Pick<ItemDetail, "kind" | "status" | "skipAi" | "readFailure">): { say: string | null; focus: FocusTarget } {
  if (item.status === "ready") return { say: "Ready", focus: "title" };
  if (item.status === "pending") return { say: readingWords(item.kind), focus: "check" };
  return afterFailedFound(item);
}

/**
 * A pending item changes by itself while the page is on screen: the page asks
 * about it at home's pace, and reads it once an answer finds it finished
 * (USE-172's PR (b)). "Check now" asks again, and so does the tab coming back
 * to the front. A press says what it found. A change by itself, found by the
 * page's own ask or by its read when the tab comes back, says the new state
 * once, politely, the failed words too where there is no "Try again", since
 * nothing moves focus to it; an item still waiting says nothing (design
 * review 52bc9cff). When the answer removes "Check now" while it has focus,
 * focus goes to what replaced it, as after a press: the title when ready,
 * "Try again" when failed, the status line when failed without it.
 */
function PendingBlock({ item, owner, onItem, say, settle, moveFocus, focus, budget = null, onBudget, allowance = null, serverNow = 0, watch }: PendingProps) {
  const [checking, setChecking] = useState(false);
  const clock = usePauseClock(serverNow);
  // The image allowance (USE-166) comes before the whole app's pause: it
  // lasts longer. Not for an item saved "don't analyze", which is not read.
  const held = allowance !== null && !item.skipAi ? allowance : null;
  // The pauses that hold this item back, each in place of the paragraph: the
  // whole app's (USE-100), the person's own daily limit, the AI credit run
  // out and reading turned off (USE-172's PR (b), the owner's approval of 26
  // December 2026). An import's pause holds only imported images, so the
  // page keeps its paragraph. Not for an item saved "don't analyze", which
  // no paid call holds back (design review of PR #116). On the page's clock,
  // so a timed pause ends at its time, without waiting for an answer.
  const pageClock = useItemClock(watch, serverNow, budget);
  const pause = held || item.skipAi ? null : pausedNow(budget, pageClock.now);
  const paused = pause === "app" || pause === "user" || pause === "credit" || pause === "off" ? pause : null;
  // `slowDown`: turned away for the account's request limits (USE-116). For
  // the day, its line takes the button's place, and its focus if that was
  // still there (USE-254).
  const [problem, setProblem] = useState<"signed_out" | "session_busy" | "failed" | SlowDown | null>(null);
  const [lineTakesFocus, setLineTakesFocus] = useState(false);
  const busy = useRef(false);
  const checkNow = useTakeFocus<HTMLButtonElement>(focus);

  /** Reads the item: `pressed` by "Check now", `shown` when the tab comes back, `live` when the page's own ask found it finished. */
  async function check(why: "pressed" | "shown" | "live") {
    const pressed = why === "pressed";
    if (busy.current) return;
    busy.current = true;
    // The read says more than an ask could: the watch waits for it, and takes it as an answer.
    watch.readStarted();
    if (pressed) {
      setChecking(true);
      setProblem(null);
    }
    const shown = pressed ? new Promise((resolve) => setTimeout(resolve, CHECKING_MIN_MS)) : null;
    const result = await fetchItem(browserFetch, item.id, owner);
    await shown;
    busy.current = false;
    if (pressed) setChecking(false);
    if (isSlowed(result)) {
      watch.readEnded(false);
      if (pressed) {
        setProblem(result.slowDown);
        setLineTakesFocus(result.slowDown.forTheDay && focusStillOn(checkNow.current));
      }
      return;
    }
    if (isRefusal(result)) {
      watch.readEnded(false);
      const left = settle(result);
      if (pressed) setProblem(left);
      return;
    }
    watch.readEnded(true);
    if (pressed && result.status === "pending") say("Still reading");
    // Stopped by the setting while it waited (USE-54), or marked so elsewhere.
    if (pressed && result.status === "ready") say(result.skipAi ? "Not analyzed" : "Ready");
    const failed = result.status === "failed" ? afterFailedFound(result) : null;
    if (pressed && failed?.say) say(failed.say);
    const hadFocus = pressed || document.activeElement === checkNow.current;
    // A change by itself, found by the page's ask or when the tab comes back,
    // says the new state once. With focus on "Check now", which goes, it is
    // said and focus moves as after a press; without, the failed words are
    // said too, since nothing moves focus to them.
    const byItself = why === "live" || why === "shown";
    if (byItself && result.status === "ready") say(result.skipAi ? "Not analyzed" : "Ready");
    if (byItself && failed) {
      const words = hadFocus ? failed.say : failedWords(result.kind);
      if (words) say(words);
    }
    if (hadFocus && result.status === "ready") moveFocus("title");
    if (hadFocus && failed) moveFocus(failed.focus);
    onItem(result, why === "live" ? { fresh: true } : {});
  }

  useWaitingItem(watch, budget, {
    onSettled: () => void check("live"),
    onBudget: (next) => onBudget?.(next),
    onAccountChanged: () => void settle("account_changed"),
    onSignedOut: checkSessionNow,
  });

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void check("shown");
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
    // `check` is a new function on every render and does the same each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, owner]);

  const slowed = typeof problem === "object" ? problem : null;
  const forTheDay = slowed !== null && slowed.forTheDay;
  return (
    <section className="mt-5">
      <StatusWords tone="pending" still={paused !== null || held !== null}>
        {readingWords(item.kind)}
      </StatusWords>
      {held ? (
        // In place of the paragraph, 8px below the status line; not a live region.
        <AllowanceNotice {...readingNotice(held.budgetBytes, allowanceClock(held, clock))} />
      ) : budget && paused ? (
        // In place of the paragraph, 8px below the status line; not a live region.
        <PausedNotice budget={budget} paused={paused} now={pageClock.now} inBrowser={pageClock.inBrowser} where={{ place: "item" }} className="mt-2" />
      ) : (
        <p className="mt-2 text-body-sm text-muted">{PENDING_PARAGRAPH}</p>
      )}
      {/* Turned away for the day (USE-116): no button until it works again. */}
      {forTheDay ? null : (
        <Button ref={checkNow} variant="text" onClick={() => void check("pressed")} aria-disabled={checking || undefined} className={`mt-1 ${BUSY}`}>
          {checking ? "Checking…" : "Check now"}
        </Button>
      )}
      {/* Always present, so a screen reader announces a problem when it appears. 8px under the paragraph when it takes the button's place. */}
      <div role="alert" className={`empty:hidden ${forTheDay ? "mt-2" : ""}`}>
        {problem === "signed_out" ? <SignedOut /> : null}
        {problem === "failed" ? <ErrorLine>Couldn&apos;t check. Check your connection and try again.</ErrorLine> : null}
        {problem === "session_busy" ? <BusyLine>{BUSY_CHECK_NOW_TEXT}</BusyLine> : null}
        {slowed && !lineTakesFocus ? <SlowDownLine slowDown={slowed}>{itemDataText(slowed)}</SlowDownLine> : null}
      </div>
      {/* With focus the line is read, so it is outside the alert region, in the same place (USE-254). */}
      {slowed && lineTakesFocus ? (
        <div className="mt-2">
          <SlowDownLine slowDown={slowed} takeFocus>
            {itemDataText(slowed)}
          </SlowDownLine>
        </div>
      ) : null}
    </section>
  );
}

const CANNOT_RETRY = "This can't be read, and trying again won't help. What you saved is still here.";
// Never promises that turning the setting off would make the read work (USE-54).
const RETRY_PAUSED = "Trying again is paused while “Don't analyze new items” is on: it would send this item to an AI provider.";

// The same, in place of "Analyze this" (USE-61).
const ANALYZE_PAUSED = "Analyzing is paused while “Don't analyze new items” is on: it would send this item to an AI provider.";

/**
 * In place of "Try again" or "Analyze this" while "Don't analyze new items"
 * is on: why, and the way to Settings. Never a greyed-out button, which could
 * not be focused or explained. Focusable from script only, for when a press
 * is refused.
 */
function Paused({ sentence, refused, ref }: { sentence: string; refused: boolean; ref: Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} tabIndex={-1} className="mt-4 flex items-start gap-2 outline-none">
      <BesideLine text="body-sm">
        <EyeOffIcon className="text-muted" />
      </BesideLine>
      {/* One column after the icon, so the link lines up with the sentence at any text size. */}
      <div>
        <p className="text-body-sm text-muted">{refused ? `Not started. ${sentence}` : sentence}</p>
        {/* A plain link, as "Sign in again". */}
        <a href="/settings" className={`mt-1 underline underline-offset-2 ${TEXT_LINK}`}>
          Open Settings
        </a>
      </div>
    </div>
  );
}

// Ends the button's name for screen readers, after the visible "Try again",
// so the name starts with the words on the button. Fixed words.
const RETRY_NAME: Record<ItemDetail["kind"], string> = { link: " to read this page", image: " to read this image", note: " to read this note" };

/**
 * A failed item is saved, and says so calmly: why it wasn't read, in fixed
 * words for the stored value only (USE-207), and what is missing. "Try
 * again" shows only when another try could work; a reason it can't change
 * ends "Trying again won't help." with no button and no paused sentence. The
 * answer to a press can still say that trying again can't help, for a race
 * or a page left open from before. An item marked "don't analyze" is never
 * read, so it gets no button: its "Not analyzed" paragraph further down says
 * why. `focus` is for the block's button, or, `status`, for the status line
 * and paragraph when there is none.
 */
function FailedBlock({ item, owner, paused, onItem, say, settle, moveFocus, focus, allowance = null, serverNow = 0, watch }: PendingProps & { paused: boolean }) {
  const clock = usePauseClock(serverNow);
  const [phase, setPhase] = useState<"idle" | "starting" | "not_retryable" | "retry_limit" | "setting_on" | "session_busy" | "failed" | "signed_out">("idle");
  const busy = useRef(false);
  const buttonFocus = focus?.target === "retry" ? focus : null;
  const tryAgain = useTakeFocus<HTMLButtonElement>(buttonFocus);
  // Where focus goes in place of "Try again" while it is paused.
  const pausedBlock = useTakeFocus<HTMLDivElement>(buttonFocus);
  // With no "Try again": the status line and the paragraph, read once.
  const status = useTakeFocus<HTMLDivElement>(focus?.target === "status" ? focus : null);
  const cannot = useRef<HTMLDivElement>(null);

  // The button is gone: focus goes to the sentence that took its place, not to the top of the page.
  // Nothing goes in the alert region as well: the focused text is read out once.
  useLayoutEffect(() => {
    if (phase === "not_retryable") cannot.current?.focus();
    if (phase === "setting_on") pausedBlock.current?.focus();
  }, [phase, pausedBlock]);

  async function retry() {
    if (busy.current) return;
    busy.current = true;
    setPhase("starting");
    const shown = new Promise((resolve) => setTimeout(resolve, CHECKING_MIN_MS));
    const result = await retryItem(browserFetch, item.id, owner);
    await shown;
    if (result === "waiting") {
      busy.current = false;
      // Sent back to be read: the page asks at the fast pace again, whenever it was first saved.
      watch.pressed();
      say(queuedWords(item.kind, allowance));
      moveFocus("check");
      // While a link is read, its page shows its host, never the shared title (USE-209).
      onItem({ ...item, status: "pending", sharedTitle: null });
      return;
    }
    if (result === "ready") {
      // Ready already: the page shows what was read. A read turned away for
      // the request limits is no usable answer here.
      const fresh = orFailed(await fetchItem(browserFetch, item.id, owner));
      busy.current = false;
      if (isRefusal(fresh)) {
        setPhase(settle(fresh) ?? "idle");
        return;
      }
      const found = afterRetryFound(fresh);
      if (found.say !== null) say(found.say);
      moveFocus(found.focus);
      // Failed again: this block stays, so its button must not stay on "Starting…".
      if (fresh.status === "failed") setPhase("idle");
      onItem(fresh);
      return;
    }
    busy.current = false;
    if (result === "not_retryable" || result === "retry_limit" || result === "setting_on") setPhase(result);
    else setPhase(settle(result) ?? "idle");
  }

  return (
    <section className="mt-5">
      {/* One element, focusable from script only, so the two are read once when focus comes here. */}
      <div ref={status} tabIndex={-1} className="outline-none">
        <StatusWords tone="calm">{failedWords(item.kind)}</StatusWords>
        <p className="mt-2 text-body-sm text-muted">{failedParagraph(item.kind, item.tags.length > 0, item.readFailure)}</p>
      </div>
      {/* Never shown disabled: a reason another try can't change has no button, and no paused sentence. */}
      {!triesAgain(item) ? null : phase === "not_retryable" ? (
        <div ref={cannot} tabIndex={-1} className="mt-4 outline-none">
          {/* About the item, which is saved: calm, not an error (USE-207). */}
          <p className="flex items-start gap-2 text-body-sm text-muted">
            <BesideLine>
              <InfoIcon />
            </BesideLine>
            <span>{CANNOT_RETRY}</span>
          </p>
        </div>
      ) : paused || phase === "setting_on" ? (
        <Paused ref={pausedBlock} sentence={RETRY_PAUSED} refused={phase === "setting_on"} />
      ) : (
        <>
          {/* 8px below the paragraph, before the button: the press works, and the image then waits (USE-166). */}
          {allowance ? <AllowanceBeforePress>{beforePressLine("try_again", allowanceClock(allowance, clock))}</AllowanceBeforePress> : null}
          {/* Marked busy, not disabled, so keyboard focus stays on it while it starts. */}
          <Button ref={tryAgain} variant="outlined" onClick={() => void retry()} aria-disabled={phase === "starting" || undefined} className={`mt-4 w-auto! ${BUSY}`}>
            {phase === "starting" ? (
              "Starting…"
            ) : (
              <>
                Try again<span className="sr-only">{RETRY_NAME[item.kind]}</span>
              </>
            )}
          </Button>
          {/* Always present, so a screen reader announces a problem when it appears. */}
          <div role="alert" className="mt-2 empty:hidden">
            {phase === "retry_limit" ? (
              // A wait with a known end, as the Limits lines: the pause circle in `pending`, never red (USE-207).
              <p className="flex items-start gap-2 text-label text-foreground">
                <BesideLine>
                  <PauseCircleIcon className="text-pending" />
                </BesideLine>
                <span>This has been tried as often as allowed for now. Try again in 24 hours.</span>
              </p>
            ) : null}
            {phase === "failed" ? <ErrorLine>Couldn&apos;t start. Check your connection and try again.</ErrorLine> : null}
            {phase === "session_busy" ? <BusyLine>{BUSY_NOT_STARTED_TEXT}</BusyLine> : null}
            {phase === "signed_out" ? <SignedOut /> : null}
          </div>
        </>
      )}
    </section>
  );
}

// What analyzing sends, said above the button before it is pressed. Fixed words.
const ANALYZE_SENDS: Record<ItemDetail["kind"], string> = {
  link: "Analyzing sends the page's address and text to an AI provider to write a summary and tags.",
  image: "Analyzing sends the image to an AI provider to write a summary and tags and to read any text in it.",
  note: "Analyzing sends the note to an AI provider to write a summary and tags.",
};
// Ends the button's name for screen readers, after the visible "Analyze this". Fixed words.
const ANALYZE_NAME: Record<ItemDetail["kind"], string> = { link: " page", image: " image", note: " note" };

type AnalyzeProps = Omit<PendingProps, "focus"> & { paused: boolean };

/**
 * "Analyze this" on a ready item marked "don't analyze" (USE-61): what it
 * sends, then the button. The press is the owner's choice for this one item,
 * so there is no confirmation. While "Don't analyze new items" is on, the
 * paused sentence takes the place of both. Every refusal starts "Not
 * started.", because nothing was written or sent.
 */
function AnalyzeThis({ item, owner, paused, onItem, say, settle, moveFocus, allowance = null, serverNow = 0, watch }: AnalyzeProps) {
  const clock = usePauseClock(serverNow);
  // `busy`: an earlier read of the item is still finishing. `session_busy`: Tuckaway is busy (USE-226).
  const [phase, setPhase] = useState<"idle" | "starting" | "setting_on" | "busy" | "analyze_limit" | "session_busy" | "failed" | "signed_out">("idle");
  const busy = useRef(false);
  const pausedBlock = useRef<HTMLDivElement>(null);

  // The button is gone: focus goes to the sentence that took its place, not to the top of the page.
  // Nothing goes in the alert region as well: the focused text is read out once.
  useLayoutEffect(() => {
    if (phase === "setting_on") pausedBlock.current?.focus();
  }, [phase]);

  async function analyze() {
    if (busy.current) return;
    busy.current = true;
    setPhase("starting");
    const shown = new Promise((resolve) => setTimeout(resolve, CHECKING_MIN_MS));
    const result = await analyzeItem(browserFetch, item.id, owner);
    await shown;
    if (result === "waiting") {
      busy.current = false;
      // Sent to be read: the page asks at the fast pace, whenever it was first saved.
      watch.pressed();
      say(queuedWords(item.kind, allowance));
      moveFocus("check");
      // The owner's title, tags and note stay; the item is no longer "don't
      // analyze". While a link is read, its page shows its host, never the
      // shared title (USE-209, USE-261).
      onItem({ ...item, status: "pending", skipAi: false, sharedTitle: null });
      return;
    }
    if (result === "changed" || result === "failed") {
      // Read once before saying anything: a lost answer can hide a press that did queue the item.
      const fresh = orFailed(await fetchItem(browserFetch, item.id, owner));
      busy.current = false;
      if (isRefusal(fresh)) {
        // After no usable answer the read's own refusal is not shown: the next press meets it and shows it.
        setPhase(result === "failed" ? "failed" : (settle(fresh) ?? "idle"));
        return;
      }
      const found = afterAnalyzeFound(fresh);
      if (found.focus !== null) {
        if (found.say !== null) say(found.say);
        moveFocus(found.focus);
      } else {
        // Still not analyzed. After `changed` that is a race with the setting; after no answer, nothing started.
        if (result === "changed" && found.say !== null) say(found.say);
        setPhase(result === "failed" ? "failed" : "idle");
      }
      onItem(fresh);
      return;
    }
    busy.current = false;
    if (result === "setting_on" || result === "busy" || result === "analyze_limit") setPhase(result);
    else setPhase(settle(result) ?? "idle");
  }

  if (paused || phase === "setting_on") return <Paused ref={pausedBlock} sentence={ANALYZE_PAUSED} refused={phase === "setting_on"} />;
  return (
    <>
      <p className="mt-2 text-meta text-muted">{ANALYZE_SENDS[item.kind]}</p>
      {/* 8px below the sending line, before the button (USE-166). */}
      {allowance ? <AllowanceBeforePress>{beforePressLine("analyze", allowanceClock(allowance, clock))}</AllowanceBeforePress> : null}
      {/* Marked busy, not disabled, so keyboard focus stays on it while it starts. */}
      <Button variant="outlined" onClick={() => void analyze()} aria-disabled={phase === "starting" || undefined} className={`mt-4 w-auto! ${BUSY}`}>
        {phase === "starting" ? (
          "Starting…"
        ) : (
          <>
            Analyze this<span className="sr-only">{ANALYZE_NAME[item.kind]}</span>
          </>
        )}
      </Button>
      {/* Always present, so a screen reader announces a problem when it appears. */}
      <div role="alert" className="mt-2 empty:hidden">
        {phase === "busy" ? <ErrorLine>Not started. An earlier read of this item is still finishing. Try again in a few minutes.</ErrorLine> : null}
        {phase === "analyze_limit" ? <ErrorLine>Not started. Items can be sent for reading only so often, and the limit has been reached for now. Try again in 24 hours.</ErrorLine> : null}
        {phase === "failed" ? <ErrorLine>Couldn&apos;t start. Check your connection and try again.</ErrorLine> : null}
        {phase === "session_busy" ? <BusyLine>{BUSY_NOT_STARTED_TEXT}</BusyLine> : null}
        {phase === "signed_out" ? <SignedOut /> : null}
      </div>
    </>
  );
}

/**
 * Summary, tags and read text. Parts with nothing to show are left out. The
 * summary and the read text are a description's, shown once the item is
 * described; the tags can be the owner's, and show in every status.
 */
function Described({ item, owner, settle, described }: { item: ItemDetail; owner: string; settle: Settle; described: boolean }) {
  const tagsLabel = useId();
  const readLabel = item.kind === "note" ? null : READ_TEXT_LABEL[item.kind];
  return (
    <>
      {described && item.summary ? (
        <section className={BLOCK}>
          <SectionLabel>Summary</SectionLabel>
          <p dir="auto" className={`mt-2 text-body ${SAVED_TEXT}`}>
            {item.summary}
          </p>
          <p className="mt-2 text-meta text-muted">Written automatically. It may be wrong.</p>
        </section>
      ) : null}
      {item.tags.length > 0 ? (
        <section className={BLOCK}>
          <SectionLabel id={tagsLabel}>Tags</SectionLabel>
          {/* Words in a list, so a screen reader says how many there are. Not controls: nothing about a chip answers a tap, a pointer or the keyboard (USE-321). */}
          <ul aria-labelledby={tagsLabel} className="mt-2 flex flex-wrap gap-2">
            {item.tags.map((tag, index) => (
              // 1rem is half a one-line chip's height, so its ends are round, and a long tag's lines stay inside the corners of a taller one.
              <li key={index} className="flex min-h-8 max-w-full items-center rounded-[1rem] bg-accent-tint px-3 py-1 text-label wrap-anywhere">
                <bdi>{tag}</bdi>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {described && item.text && readLabel ? (
        <section className={BLOCK}>
          <LongText
            label={readLabel}
            what={item.kind === "image" ? "of the text in the image" : "of the text from the page"}
            start={item.text.start}
            more={item.text.more}
            load={() => fetchText(browserFetch, item.id, owner)}
            bodyClass="text-body-sm"
            settle={settle}
          />
        </section>
      ) : null}
    </>
  );
}

type LongTextProps = {
  label: string;
  /** Ends the button's name for screen readers, so two "Show all" buttons on one page differ. Fixed words. */
  what: string;
  /** The whole text, or its start when `more` is true. */
  start: string;
  more: boolean;
  /** Fetches the whole text. Needed when `more` is true. */
  load?: () => Promise<{ text: string } | Refusal | Slowed>;
  bodyClass: string;
  settle: Settle;
};

/**
 * A block of saved text under its label. Longer than 1,200 characters, it is
 * collapsed with "Show all"; expanded, it is all in the page, with no scroll
 * area of its own. Text that had to be fetched is kept for the visit.
 */
function LongText({ label, what, start, more, load, bodyClass, settle }: LongTextProps) {
  const [open, setOpen] = useState(false);
  const [fetched, setFetched] = useState<string | null>(null);
  const [phase, setPhase] = useState<"idle" | "loading" | "session_busy" | "failed" | "signed_out" | SlowDown>("idle");
  // Whether the day's line, which takes the button's place, takes focus too (USE-254).
  const [lineTakesFocus, setLineTakesFocus] = useState(false);
  const heading = useRef<HTMLDivElement>(null);
  const showButton = useRef<HTMLButtonElement>(null);

  const whole = more ? fetched : start;
  const short = collapsed(start, more);
  const shown = open && whole !== null ? whole : (short ?? start);

  async function showAll() {
    if (whole !== null) {
      setOpen(true);
      return;
    }
    if (!load || phase === "loading") return;
    setPhase("loading");
    const result = await load();
    if (isSlowed(result)) {
      setPhase(result.slowDown);
      setLineTakesFocus(result.slowDown.forTheDay && focusStillOn(showButton.current));
      return;
    }
    if (isRefusal(result)) {
      setPhase(settle(result) ?? "idle");
      return;
    }
    setFetched(result.text);
    setPhase("idle");
    setOpen(true);
  }

  function showLess() {
    setOpen(false);
    // The end of a long text can be far below its start.
    heading.current?.scrollIntoView({ block: "start" });
  }

  const slowed = typeof phase === "object" ? phase : null;
  const forTheDay = slowed !== null && slowed.forTheDay;
  return (
    <>
      <div ref={heading} className="scroll-mt-4">
        <SectionLabel>{label}</SectionLabel>
      </div>
      {/* Its own reading direction, line breaks kept, and long unbroken strings break instead of widening the page. */}
      <p dir="auto" className={`mt-2 ${bodyClass} ${SAVED_TEXT}`}>
        {shown}
      </p>
      {short === null ? null : (
        <>
          {/* Turned away for the day (USE-116): no button until it works again. */}
          {forTheDay ? null : (
            <Button ref={showButton} variant="outlined" onClick={open ? showLess : () => void showAll()} aria-disabled={phase === "loading" || undefined} aria-expanded={open} className={`mt-2 w-auto! ${BUSY}`}>
              {phase === "loading" ? "Loading…" : open ? "Show less" : "Show all"}
              <span className="sr-only"> {what}</span>
            </Button>
          )}
          {/* Always present, so a screen reader announces a problem when it appears. */}
          <div role="alert" className="mt-2 empty:hidden">
            {phase === "failed" ? <ErrorLine>Couldn&apos;t load the rest. Try again.</ErrorLine> : null}
            {phase === "session_busy" ? <BusyLine>{BUSY_SHOW_ALL_TEXT}</BusyLine> : null}
            {slowed && !lineTakesFocus ? <SlowDownLine slowDown={slowed}>{itemDataText(slowed)}</SlowDownLine> : null}
            {phase === "signed_out" ? <SignedOut /> : null}
          </div>
          {/* With focus the line is read, so it is outside the alert region, in the same place (USE-254). */}
          {slowed && lineTakesFocus ? (
            <div className="mt-2">
              <SlowDownLine slowDown={slowed} takeFocus>
                {itemDataText(slowed)}
              </SlowDownLine>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}

/**
 * Where a saved link goes, shown before it is opened, and, when the link led
 * somewhere else when it was read, that address too (USE-57). The saved
 * address keeps the main button: the one it led to was chosen by the page
 * (threat 187).
 */
function LinkBlock({ address, finalUrl }: { address: string; finalUrl: string | null }) {
  const [announcement, setAnnouncement] = useState("");
  const announce = (text: string) => setAnnouncement((before) => said(before, text));
  return (
    <section className={BLOCK}>
      <h2 className="sr-only">Link</h2>
      <AddressPart address={address} part={finalUrl === null ? "only" : "saved"} announce={announce} />
      {finalUrl === null ? null : (
        <>
          {/* Says when and how the address was found, and never that it was checked. */}
          <h3 className="mt-5 text-label font-medium text-muted">When Tuckaway read this link, it led to:</h3>
          <AddressPart address={finalUrl} part="final" announce={announce} />
        </>
      )}
      <p role="status" className="sr-only">
        {announcement}
      </p>
    </section>
  );
}

/**
 * Which address a part of the link block shows: the saved one when it is the
 * only one, the saved one above the address it led to, or that address.
 */
type AddressRole = "only" | "saved" | "final";

// Fixed words that end the name of "Show full address" (collapsed) and "Show
// less" (expanded) for screen readers, after the visible words, so the two
// parts' buttons can be told apart and each name reads as a phrase.
const SHOW_FULL_NAME: Record<AddressRole, { collapsed: string; expanded: string }> = {
  only: { collapsed: "", expanded: "" },
  saved: { collapsed: " of the link you saved", expanded: " of the link you saved" },
  final: { collapsed: " it led to", expanded: " of the address it led to" },
};

// "Open" and "Copy" side by side, each half the column, or stacked at full
// width when either one's widest label doesn't fit its half on one line
// (USE-321; docs/DESIGN.md, A5 "Item page"). `min-w-fit` makes a button that
// needs more than its half take it, so the two no longer fit one line; `grow`
// then fills each line.
const HALF = "min-w-fit grow basis-[calc(50%-0.375rem)]";
// A copy button is as wide as the widest words it can show, so nothing moves
// when they change. These lines hold them: they take no height, and
// `invisible` keeps them from screen readers.
const COPY_LINK_WIDTH = `before:invisible before:block before:h-0 before:overflow-hidden before:content-["Couldn't_copy"]`;
const COPY_ADDRESS_WIDTH = `${COPY_LINK_WIDTH} after:invisible after:block after:h-0 after:overflow-hidden after:content-["Copy_address"]`;

/**
 * One address of the link block: its host, the address itself, its own
 * "Open" and its own copy button. The host, the link and the text shown and
 * copied all come from one parse of this address, never of the other one.
 * The address itself is text and never a link.
 */
function AddressPart({ address, part, announce }: { address: string; part: AddressRole; announce(text: string): void }) {
  const target = linkTarget(address);
  // One address everywhere: what is shown, what the button opens and what
  // the copy button copies.
  const written = writtenAddress(address);
  const short = shortAddress(written);
  const [full, setFull] = useState(false);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const final = part === "final";
  const showFullName = SHOW_FULL_NAME[part][full ? "expanded" : "collapsed"];

  useEffect(() => {
    if (copy === "idle") return;
    const timer = setTimeout(() => setCopy("idle"), 2000);
    return () => clearTimeout(timer);
  }, [copy]);

  async function copyAddress() {
    try {
      // What the address line shows, as plain text.
      await navigator.clipboard.writeText(written);
      setCopy("copied");
      announce(final ? "Address copied" : "Link copied");
    } catch {
      setCopy("failed");
    }
  }

  return (
    <>
      {target ? (
        <p className={`text-body font-medium wrap-anywhere ${final ? "mt-2" : ""}`}>
          <bdi>{target.host}</bdi>
        </p>
      ) : null}
      {/* Left to right and on its own, so nothing in the address can reorder the text around it. */}
      <p dir="ltr" className={`text-meta text-muted wrap-anywhere ${target ? "mt-1" : final ? "mt-2" : ""}`}>
        <bdi>{full || short === null ? written : short}</bdi>
        {short === null ? null : (
          <>
            {/* With the space, room for the 8px of the button's box and pressed fill before its label, so that neither lies on the address. It stays at the end of the address when the button wraps. */}
            <span className="mr-2" />{" "}
            <button type="button" onClick={() => setFull((now) => !now)} aria-expanded={full} className={`${TEXT_LINK} underline`}>
              {full ? "Show less" : "Show full address"}
              {showFullName ? <span className="sr-only">{showFullName}</span> : null}
            </button>
          </>
        )}
      </p>
      {target && final ? <p className="mt-2 text-meta text-muted">Opening the link yourself may lead somewhere else.</p> : null}
      {target ? null : <p className="mt-1 text-meta text-muted">This address can&apos;t be opened from here.</p>}
      <div className="mt-4 flex flex-wrap gap-3">
        {target ? (
          // A link out of the app. It opens in a new tab that cannot reach this
          // one, and the site it opens is told nothing about where the visitor
          // came from. The saved address has the filled button; the one it led
          // to has the outlined one.
          <a
            href={target.href}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
            className={`${final ? BUTTON_LINK.outlined : BUTTON_LINK.primary} gap-2 ${HALF}`}
          >
            {part === "only" ? (
              <span>
                Open link
                <span className="sr-only">
                  {" "}
                  to <bdi>{target.host}</bdi> in a new tab
                </span>
              </span>
            ) : (
              // Two ways out: each names, in words, the host it opens. The name
              // is one hidden span, because Chrome puts a space before a hidden
              // span when it builds a name, and here the hidden part starts with
              // a comma (USE-84). The visible words are not read twice.
              <>
                <span aria-hidden="true" className="min-w-0 wrap-anywhere">
                  Open <bdi>{target.host}</bdi>
                </span>
                <span className="sr-only">
                  Open <bdi>{target.host}</bdi>
                  {final ? ", where it led, in a new tab" : ", the link you saved, in a new tab"}
                </span>
              </>
            )}
            <ExternalLinkIcon className="shrink-0" />
          </a>
        ) : null}
        <Button variant="outlined" className={`${HALF} ${final ? COPY_ADDRESS_WIDTH : COPY_LINK_WIDTH}`} onClick={() => void copyAddress()}>
          {copy === "copied" ? (
            "Copied"
          ) : copy === "failed" ? (
            "Couldn't copy"
          ) : final ? (
            <>
              Copy address<span className="sr-only"> it led to</span>
            </>
          ) : (
            "Copy link"
          )}
        </Button>
      </div>
    </>
  );
}

/**
 * The picture's line while the image allowance is reached (USE-166), in the
 * slot and style of the day's image limit: a wait with a known end, so the
 * pause circle in `pending` and the text in `foreground`. `takeFocus` is as
 * for the day's limit (SlowDownLine): it replaces the "Try again" just pressed.
 */
function AllowanceLine({ takeFocus, children }: { takeFocus: boolean; children: string }) {
  const line = useLineFocus(takeFocus);
  return (
    <p ref={line} tabIndex={takeFocus ? -1 : undefined} className="flex items-start gap-2 text-label text-foreground outline-none">
      <BesideLine>
        <PauseCircleIcon className="text-pending" />
      </BesideLine>
      <span>{children}</span>
    </p>
  );
}

type PictureProps = {
  id: string;
  owner: string;
  initialUrl: string | null;
  /** The picture has no small copy for the home list yet (USE-115): this page makes one once it is shown. */
  needsSmall: boolean;
  settle: Settle;
  /** The route said the picture's file won't open (USE-140): the page turns into "This item can't be read". */
  onUnreadable: () => void;
};

/**
 * The stored picture, from the app's own image route (USE-130), which reads
 * it with the session and lets the browser keep it privately for a day. Not
 * next/image: that would pull a private picture through the app server's
 * image cache. The address is only ever the `src` of an `img`: it is never
 * shown as text, put in an address, opened in a tab or copied, and it is
 * useless without the owner's session. After a failed load the page asks the
 * route itself, and a picture it gets then is shown from a `blob:` address
 * made from those bytes, so it is not downloaded, or counted, twice. The page
 * keeps the bytes, not the address: an address kept in state was let go when
 * the router hid the page, while the picture and "View full size" still used
 * it (fix round 2).
 */
function Picture({ id, owner, initialUrl, needsSmall, settle, onUnreadable }: PictureProps) {
  // The route's address, as the page arrived with it.
  const [route] = useState(initialUrl);
  // The bytes a check brought: only ever a JPEG, PNG or WebP (`checkImage`).
  const [bytes, setBytes] = useState<Blob | null>(null);
  const bytesAddress = useBlobAddress(bytes);
  const link = bytes ? bytesAddress : route;
  const image = useRef<HTMLImageElement>(null);
  const viewButton = useRef<HTMLButtonElement>(null);
  const againButton = useRef<HTMLButtonElement>(null);
  // An item with no picture the route serves shows the failed state at once.
  const [phase, setPhase] = useState<"loading" | "checking" | "shown" | "failed" | "signed_out">(initialUrl ? "loading" : "failed");
  // Why it failed, when it was the account's request limits (USE-116), and
  // whether the day's line takes focus with the place of "Try again": only
  // after a press, with focus still on it or on nothing (USE-254).
  const [slowed, setSlowed] = useState<{ slowDown: SlowDown; takesFocus: boolean } | null>(null);
  // Why it failed, when the account's image allowance is reached (USE-166):
  // when it starts again, when that answer came, and whether its line takes
  // focus, by the same rule.
  const [overAllowance, setOverAllowance] = useState<{ resetsAt: string; at: number; takesFocus: boolean } | null>(null);
  // Why it failed, when Tuckaway was busy (USE-226). Only a press asks again: it never tries by itself.
  const [busyAnswer, setBusyAnswer] = useState(false);
  // "Try again" has been offered. From then on it stays in place, marked
  // busy while the page asks, so focus never drops to the page (fix round 1),
  // until the answer says the person is signed out (USE-148).
  const [offered, setOffered] = useState(!initialUrl);
  // The answer being waited for was asked for by a press, under the line
  // shown then: the minute's limit, B28 when Tuckaway was busy (`busy`,
  // USE-226), or "Couldn't show this image.". Until the answer shows, that
  // line keeps its space, so "Try again" doesn't move under the finger, and
  // "Sign in again" then takes the focus of the button it removes (USE-148).
  // Null for the check made by itself.
  const [pressedUnder, setPressedUnder] = useState<{ slowDown: SlowDown | null; busy: boolean } | null>(null);
  const [full, setFull] = useState(false);
  // Look A's moment 8 (docs/DESIGN.md, A6): a picture that arrives while its
  // box is on screen fades in over it. One already there when the page's
  // script runs, as on a Back, shows at once.
  const [arrived, setArrived] = useState(false);
  // One check is made without a press; after that, only "Try again" asks.
  const askedAlone = useRef(false);
  const asking = useRef(false);
  // A press brought the picture: focus moves to "View full size" once it is drawn.
  const focusView = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  // The picture's shape, which its box is drawn in (USE-338): noted by the
  // row tapped for it, or by this page the last time it showed the picture.
  // Null after a reload, as on the server, until the picture arrives. Once
  // there it stays: the row's small copy has rounded sides, so changing to
  // the picture's exact shape could move what is below by a pixel.
  const [shape, setShape] = useState(() => pictureShapeFor(id));
  // Whether the page is shown: false while the router keeps it, hidden.
  const pageShown = useRef(false);
  // The small copy has been tried on this page (USE-115).
  const smallTried = useRef(false);

  // A failure offers "Try again". Signed out takes it away, since no press
  // can work until the person signs in (USE-148).
  function fail(next: "failed" | "signed_out") {
    setPhase(next);
    if (next === "failed") setOffered(true);
  }

  // An <img> that fails says nothing about why, so the route is asked once:
  // the account's limits, a session that ended or changed, and a picture that
  // is not there are each shown as designed. A picture the route serves now
  // is drawn from the bytes of that same answer.
  async function retry(pressed = false): Promise<void> {
    if (asking.current || (pressed && phase === "loading")) return;
    asking.current = true;
    // A press only comes from the failed state, whose line is the minute's
    // limit, B28 or "Couldn't show this image.": the day's limit, the image
    // allowance and signed out offer no button.
    setPressedUnder(pressed ? { slowDown: slowed?.slowDown ?? null, busy: busyAnswer } : null);
    // No <img> while the route is asked, so the picture is not requested twice.
    setPhase("checking");
    const result = await checkImage(browserFetch, id, owner);
    asking.current = false;
    // Asked before anything is drawn, while "Try again" is still there.
    const takesFocus = pressed && focusStillOn(againButton.current);
    setSlowed(isSlowed(result) ? { slowDown: result.slowDown, takesFocus: takesFocus && result.slowDown.forTheDay } : null);
    setOverAllowance(isOverAllowance(result) ? { resetsAt: result.allowanceResetsAt, at: Date.now(), takesFocus } : null);
    setBusyAnswer(result === "session_busy");
    if (isSlowed(result) || isOverAllowance(result) || result === "session_busy") {
      fail("failed");
      return;
    }
    if (result === "unreadable") {
      // Not this block's failure: the whole item can't be read.
      fail("failed");
      onUnreadable();
      return;
    }
    if (isRefusal(result)) {
      // A picture that is not there is this block's failure, not a missing page.
      const settled = result === "not_found" ? "failed" : settle(result);
      // Busy was answered above: settle hands back only the refusal it was given.
      if (settled === "failed" || settled === "signed_out") fail(settled);
      return;
    }
    focusView.current = pressed;
    setBytes(result.picture);
    setPhase("loading");
  }

  /** The picture is drawn from now on, in a box of its shape. */
  function show({ naturalWidth, naturalHeight }: HTMLImageElement) {
    notePictureShape(id, naturalWidth, naturalHeight);
    setShape((known) => known ?? pictureShapeFor(id));
    setPhase("shown");
  }

  function failedToLoad() {
    if (askedAlone.current) {
      fail("failed");
      return;
    }
    askedAlone.current = true;
    void retry();
  }

  useEffect(() => {
    if (link === null) return;
    // The picture can finish, or fail, before the page's script is running,
    // and then no event arrives here.
    const element = image.current;
    if (!element?.complete) return;
    if (element.naturalWidth > 0) show(element);
    else failedToLoad();
    // Only for the state the page arrived in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A layout effect: the drawn picture takes "Try again" away, and focus moves
  // in that same task, before anything is painted (USE-240).
  useLayoutEffect(() => {
    if (phase !== "shown" || !focusView.current) return;
    focusView.current = false;
    viewButton.current?.focus();
  }, [phase]);

  // A picture saved without a small copy (by a capture token, before
  // USE-115, or when its copy failed) gets one here, drawn from the picture
  // on screen, so nothing is downloaded twice. Only once it is shown: never
  // while it has failed, is held at the allowance or the session has ended.
  // Once per page, and every answer is ignored: the list shows its
  // placeholder until a copy is stored.
  useEffect(() => {
    const element = image.current;
    if (phase !== "shown" || !needsSmall || smallTried.current || !element) return;
    smallTried.current = true;
    void smallCopyOfShown(element).then((copy) => (copy ? sendSmallCopy(browserFetch, id, copy, owner) : undefined));
  }, [phase, needsSmall, id, owner]);

  function viewFull() {
    // The same address as the picture on screen, so the browser has it already.
    setFull(true);
  }

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!full) {
      if (element.open) element.close();
      return;
    }
    // While the picture is open the page behind must not scroll, and closing
    // leaves it where it was. A class on the root element, not a style.
    const page = document.documentElement;
    const at = window.scrollY;
    if (!element.open) element.showModal();
    page.classList.add(PAGE_LOCK);
    return () => {
      page.classList.remove(PAGE_LOCK);
      // Not as the page is hidden: the page shown next keeps its own place.
      if (pageShown.current) window.scrollTo(0, at);
    };
  }, [full]);

  // Leaving the page (it is kept, hidden, by the router) closes the full-size
  // view, and it stays closed when the page is shown again (USE-149). The
  // state goes back to closed here, before the page is hidden: a native
  // dialog keeps its own open state, and the close event it sends would
  // reach a page that is already hidden. The lock goes with the effect above,
  // without moving the page shown next.
  useLayoutEffect(() => {
    pageShown.current = true;
    const element = dialog.current;
    return () => {
      pageShown.current = false;
      setFull(false);
      element?.close();
    };
  }, []);

  // Escape and Android's back gesture close the view in the browser, which
  // does not always send `close` then (USE-149): `cancel` below, `close` or
  // `toggle`, whichever arrives, closes it.
  useDialogClosed(dialog, () => setFull(false));

  const shown = phase === "shown";
  const busy = phase === "checking" || phase === "loading";
  // From the press until its answer shows, a picture that came back included.
  const kept = busy ? pressedUnder : null;
  // Nothing a person can do ends the hold sooner, so no "Try again" (USE-166).
  const held = phase === "failed" ? overAllowance : null;
  const slowedLine =
    phase === "failed" && slowed ? (
      <SlowDownLine slowDown={slowed.slowDown} takeFocus={slowed.takesFocus}>
        {pictureText(slowed.slowDown)}
      </SlowDownLine>
    ) : null;
  const heldLine = held ? <AllowanceLine takeFocus={held.takesFocus}>{itemImageLine(allowanceTime(held.resetsAt, held.at))}</AllowanceLine> : null;
  // With focus the line is read, so it is outside the alert region, in the same place (USE-254).
  const lineTakesFocus = Boolean(slowed?.takesFocus || held?.takesFocus);
  // From the first line that takes the picture's place until the picture
  // shows, the box is never taller than 4:3, so that the line and "Try again"
  // aren't pushed off the screen (USE-338).
  const refused = !shown && (offered || phase === "signed_out");
  const box = refused && shape && shape.height * 4 > shape.width * 3 ? { width: 4, height: 3 } : shape;
  return (
    <section className={BLOCK}>
      <h2 className="sr-only">Image</h2>
      {/* Sized in px and viewport units: the picture box does not grow with the text size. */}
      <div className={`relative overflow-hidden rounded-control bg-sunken text-muted ${box ? "" : "aspect-4/3"}`}>
        {/* Its height comes from an empty svg of the picture's shape, at the column's width and at most 70% of the screen's height: the page's policy refuses a style attribute. */}
        {box ? <svg aria-hidden="true" viewBox={`0 0 ${box.width} ${box.height}`} className="block h-auto max-h-[70vh] min-h-[120px] w-full" /> : null}
        {/* 24px, as the picture's own icon: on hold while the image allowance is reached (USE-166). */}
        {shown ? null : (
          <span className="absolute inset-0 flex items-center justify-center">{held ? <PauseCircleIcon size={20} className="scale-[1.2]" /> : <ImageIcon size={20} className="scale-[1.2]" />}</span>
        )}
        {link && (phase === "loading" || phase === "shown") ? (
          // No key: when the page is shown again, the same element takes the
          // new address and keeps the picture on screen while it does. A new
          // picture always comes after "checking", when this element is gone.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={image}
            src={link}
            alt="Saved image"
            // Lazy, so that React writes no preload for it: a preload would
            // put the address in a second element, and could put it in a
            // response header. The picture is on screen, so it loads at once.
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={(event) => {
              setArrived(true);
              show(event.currentTarget);
            }}
            onError={failedToLoad}
            // Whole and uncropped in its box. Arriving, it fades in from the
            // loading state's nothing, at once with reduced motion.
            className={`absolute inset-0 size-full object-contain ${shown ? (arrived ? PICTURE_FADE : "") : "opacity-0"}`}
          />
        ) : null}
      </div>
      {/* While the page loads the picture by itself, the button's space is kept, so it moves nothing when it shows (USE-338): `invisible`, it can't be focused, pressed or read out. */}
      {refused ? null : (
        <Button ref={viewButton} variant="text" onClick={viewFull} className={shown ? "mt-1" : "invisible mt-1"}>
          View full size
        </Button>
      )}
      {/* Always present, so a screen reader announces a problem when it appears. */}
      <div role="alert" className="mt-2 empty:hidden">
        {kept ? (
          // While a press is answered the line's words go but its space
          // stays, so "Try again" doesn't move (USE-148). Nothing here is
          // shown or read, and the answer is put in afresh, so it is
          // announced even when its words are the same.
          <div aria-hidden="true" className="invisible">
            {kept.slowDown ? (
              <SlowDownLine slowDown={kept.slowDown}>{pictureText(kept.slowDown)}</SlowDownLine>
            ) : kept.busy ? (
              <BusyLine>{BUSY_PICTURE_TEXT}</BusyLine>
            ) : (
              <ErrorLine>Couldn&apos;t show this image.</ErrorLine>
            )}
          </div>
        ) : null}
        {lineTakesFocus ? null : slowedLine}
        {lineTakesFocus ? null : heldLine}
        {phase === "failed" && busyAnswer ? <BusyLine>{BUSY_PICTURE_TEXT}</BusyLine> : null}
        {phase === "failed" && !slowed && !held && !busyAnswer ? <ErrorLine>Couldn&apos;t show this image.</ErrorLine> : null}
        {phase === "signed_out" && !pressedUnder ? <SignedOut /> : null}
      </div>
      {phase === "signed_out" && pressedUnder ? (
        <div className="mt-2">
          <SignedOut replaces={pressedUnder} />
        </div>
      ) : null}
      {lineTakesFocus ? (
        <div className="mt-2">
          {slowedLine}
          {heldLine}
        </div>
      ) : null}
      {/* Turned away for the day (USE-116): no button until it works again. Signed out: none until the person signs in. */}
      {offered && !shown && !held && phase !== "signed_out" && !(phase === "failed" && slowed?.slowDown.forTheDay) ? (
        <Button ref={againButton} variant="text" onClick={() => void retry(true)} aria-disabled={busy || undefined} className={BUSY}>
          Try again<span className="sr-only"> to show the image</span>
        </Button>
      ) : null}

      {/* The picture at its own size, over the page. Escape and the button close it, and focus goes back to "View full size".
          `close` and `toggle` are listened for by useDialogClosed above. */}
      <dialog
        ref={dialog}
        aria-label="Saved image, full size"
        onCancel={() => setFull(false)}
        className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none flex-col bg-background text-foreground open:flex"
      >
        <div className="flex min-h-14 shrink-0 items-center justify-end px-4">
          <SheetClose onClose={() => setFull(false)} />
        </div>
        {/* Scrolls both ways and starts at the top left; a picture narrower than the screen is centred. */}
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="flex w-max min-w-full justify-center">
            {full && link ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={link} alt="Saved image" referrerPolicy="no-referrer" onError={() => setFull(false)} className="max-w-none" />
            ) : null}
          </div>
        </div>
      </dialog>
    </section>
  );
}
