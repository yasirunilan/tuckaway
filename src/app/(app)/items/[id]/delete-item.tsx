"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button, TEXT_LINK } from "@/components/button";
import { ClockIcon, ErrorIcon, InfoIcon, TrashIcon } from "@/components/icons";
import { KeptMessage } from "@/components/kept-message";
import { BUSY_DELETE_ITEM_TEXT } from "@/lib/auth/busy-words";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { ItemDetail } from "@/lib/items/detail";
import { deleteItem, type Fetcher } from "@/lib/items/detail-client";
import { detailTitle } from "@/lib/items/detail-view";
import type { SheetItem } from "@/lib/items/row-delete";

import { BusyLine } from "../../busy-line";
import { WORDS_AFTER_MS, usePageShown, whenSheetMayOpen } from "../../page-shown";
import { useLeavingSheet } from "../../sheet-leaving";
import { SHEET_BODY, SHEET_HEADER, SheetClose, SheetHandle } from "../../sheet-parts";

// "Delete item" at the end of the item page, and its one confirmation
// (USE-45, docs/DESIGN.md "Delete an item"). No undo and no toast. A row's
// Delete on home and in search results opens the same confirmation, alone
// (USE-214, `DeleteSheet`).
//
// Nothing saved is placed in an attribute, a live region or the dialog's
// description: the item's title in the sheet is a text node of its own, so it
// is not read out when the sheet opens.

const browserFetch: Fetcher = (input, init) => fetch(input, init);

/** What the paragraph says goes, by kind. Fixed words. */
export const DELETE_PARAGRAPH: Record<ItemDetail["kind"], string> = {
  link: "The link, your note, and any summary, tags and page text are deleted from Tuckaway. This can't be undone.",
  image: "The image file, your note, and any summary, tags and text read from it are deleted from Tuckaway. This can't be undone.",
  note: "The note and any summary and tags are deleted from Tuckaway. This can't be undone.",
};
/** Added before "This can't be undone." while the deployment keeps backups (USE-47, the owner's decision of 6 December 2026). */
export const DELETE_BACKUPS_SENTENCE = "Copies in backups are deleted within 35 days.";
const CANT_BE_UNDONE = "This can't be undone.";

/** The paragraph for this kind, with the backups sentence when backups are kept. */
export function deleteParagraph(kind: ItemDetail["kind"], backups: boolean): string {
  const text = DELETE_PARAGRAPH[kind];
  return backups ? text.replace(CANT_BE_UNDONE, `${DELETE_BACKUPS_SENTENCE} ${CANT_BE_UNDONE}`) : text;
}
export const DELETE_PENDING_LINE = "It's still being read. Reading stops, and nothing from it is kept.";
// The designer's recommendation, awaiting the owner's decision (USE-45).
export const DELETE_PROVIDER_LINE = "If it was sent to an AI provider to be read, that provider's copy isn't deleted.";

/** `session_busy`: Tuckaway is busy (USE-226), so nothing was deleted. */
type Problem = "failed" | "server_error" | "session_busy" | "signed_out" | null;

const PROBLEM_TEXT: Record<"failed" | "server_error", string> = {
  failed: "Couldn't delete this item. It is still saved. Check your connection and try again.",
  server_error: "Couldn't delete this item. It is still saved. Something went wrong on our side. Try again.",
};

/** A busy button keeps focus: it is marked aria-disabled, never disabled. */
const BUSY = "aria-disabled:bg-disabled aria-disabled:text-muted";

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

/** Why the last press deleted nothing. */
function ProblemWords({ problem }: { problem: NonNullable<Problem> }) {
  if (problem === "session_busy") return <BusyLine>{BUSY_DELETE_ITEM_TEXT}</BusyLine>;
  if (problem !== "signed_out") return <ErrorLine>{PROBLEM_TEXT[problem]}</ErrorLine>;
  return (
    <>
      <ErrorLine>You&apos;ve been signed out, so this item wasn&apos;t deleted. Sign in again to continue.</ErrorLine>
      {/* A plain link, so the sign-in page loads as a new document. */}
      <a href={SIGN_IN_PATH} className={TEXT_LINK}>
        Sign in again
      </a>
    </>
  );
}

type DeleteItemProps = {
  item: ItemDetail;
  owner: string;
  /** The item is gone (or was already). The page is left. */
  onDeleted(): void;
  /** The session is another account's now. Nothing was deleted. */
  onAccountChanged(): void;
  /** Whether this deployment keeps backups (USE-47). */
  backups?: boolean;
  /** For tests: the sheet as it is drawn at a given moment. */
  initial?: { open: boolean; busy?: boolean; problem?: Problem };
};

export function DeleteItem({ item, owner, onDeleted, onAccountChanged, backups = false, initial }: DeleteItemProps) {
  const [open, setOpen] = useState(initial?.open ?? false);
  const opener = useRef<HTMLButtonElement>(null);
  const waitingRef = useRef(false);
  // Leaving the page (it is kept, hidden, by the router) closes the sheet,
  // unless its delete is out or its failure unseen (USE-351).
  useLayoutEffect(
    () => () => {
      if (!waitingRef.current) setOpen(false);
    },
    [],
  );
  // One object for as long as the item is the same: the sheet keeps what it drew, field by field, as it slides out (USE-332).
  const sheetItem = useMemo<SheetItem>(() => ({ id: item.id, kind: item.kind, status: item.status, skipAi: item.skipAi, title: detailTitle(item) }), [item]);

  return (
    <section className="mt-5 border-t border-border pt-5">
      <Button ref={opener} variant="outlined-danger" onClick={() => setOpen(true)}>
        <TrashIcon size={20} />
        Delete item
      </Button>

      <DeleteSheet
        item={sheetItem}
        owner={owner}
        backups={backups}
        open={open}
        waitingRef={waitingRef}
        onCancel={() => setOpen(false)}
        onDeleted={() => {
          setOpen(false);
          onDeleted();
        }}
        onAccountChanged={onAccountChanged}
        // Focus goes back to "Delete item" when the sheet closes.
        onClosed={(options) => opener.current?.focus(options)}
        initial={initial}
      />
    </section>
  );
}

type DeleteSheetProps = {
  item: SheetItem;
  owner: string;
  /** Whether this deployment keeps backups (USE-47). */
  backups: boolean;
  open: boolean;
  /**
   * Set here, and read by the opener as its page is left (the router keeps
   * it, hidden): the delete is out, or its failure landed while the owner
   * couldn't see it, its page left or the dialog not yet open again. The
   * opener then keeps the sheet open, which opens by itself once the page is
   * shown (USE-351). Let go on the owner's next press in the sheet, never by
   * an effect: Strict Mode runs the hide's clean-up again as the page is
   * shown.
   */
  waitingRef: RefObject<boolean>;
  /** Asked to close without deleting: "Cancel", "Close", Escape, the scrim, or Back. */
  onCancel(): void;
  /** The item is gone (or was already). */
  onDeleted(): void;
  /** The session is another account's now. Nothing was deleted. */
  onAccountChanged(): void;
  /**
   * The sheet is closed, while its page is shown: where the focus goes next.
   * Also while a sheet that opens by itself waits to open (USE-351), when the
   * page doesn't move with it: then with `options`.
   */
  onClosed(options?: FocusOptions): void;
  /** For tests: the sheet as it is drawn at a given moment. */
  initial?: { busy?: boolean; problem?: Problem };
};

/** The one confirmation, which "Delete item" and a row's Delete both open. Its words never change with where it was opened. */
export function DeleteSheet({ item, owner, backups, open, waitingRef, onCancel, onDeleted, onAccountChanged, onClosed, initial }: DeleteSheetProps) {
  const [busy, setBusy] = useState(initial?.busy ?? false);
  const [problem, setProblem] = useState<Problem>(initial?.problem ?? null);
  const working = useRef(false);
  // The sheet was kept through the hide, and opens by itself once its page is shown and it may.
  const reopen = useRef(false);
  // Opened by itself with a failure, the sheet puts the failure's words in a moment after it is open, so they are read after its name.
  const [quiet, setQuiet] = useState(false);
  const wordsLater = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pageShown = usePageShown();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const danger = useRef<HTMLButtonElement>(null);
  // The error pushes the buttons down: keep the focused one in view. That is
  // "Delete", or "Cancel" in a sheet that opened by itself with the failure.
  useEffect(() => {
    if (!problem || quiet) return;
    const focused = document.activeElement === cancel.current ? cancel : danger;
    focused.current?.scrollIntoView({ block: "nearest" });
  }, [problem, quiet]);
  // Hidden pages stay in the document, so every id is this sheet's own.
  const ids = { heading: useId(), text: useId(), pending: useId(), provider: useId() };
  const describedBy = [ids.text, item.status === "pending" ? ids.pending : null, item.skipAi ? null : ids.provider].filter(Boolean).join(" ");
  const closed = useRef(onClosed);
  useLayoutEffect(() => {
    closed.current = onClosed;
  });
  // What is drawn. While the sheet slides out it keeps "Deleting…", its problem line and the item as they were (USE-332).
  const shown = useLeavingSheet(dialog, open, { item, busy, problem, backups });

  // Whether the sheet is open follows `open` and nothing else. Focus starts
  // on "Cancel", and goes where the opener says when the sheet closes, also
  // when the browser closed the dialog before `open` turned false. In the
  // task that draws the change: a sheet that closes is inert from then on, and
  // a page shown again has focus nowhere (USE-399).
  const showing = useRef(false);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      if (!reopen.current) {
        element.showModal();
        showing.current = true;
        cancel.current?.focus();
        return;
      }
      // Shown again with its delete out or its failure unseen, it opens by
      // itself once no page change runs and no other sheet is open. Until
      // then focus is where it goes when the sheet closes (docs/DESIGN.md,
      // "Delete an item", its answers).
      closed.current({ preventScroll: true });
      return whenSheetMayOpen(element, () => {
        reopen.current = false;
        element.showModal();
        showing.current = true;
        // Busy, on "Deleting…", which says so; after a failure, on "Cancel".
        (working.current ? danger : cancel).current?.focus();
        wordsLater.current = setTimeout(() => setQuiet(false), WORDS_AFTER_MS);
      });
    }
    if (!open && showing.current) {
      showing.current = false;
      if (element.open) element.close();
      closed.current();
    }
  }, [open]);

  // Leaving the page (it is kept, hidden, by the router) closes the dialog,
  // and the sheet with it, unless its delete is out or its failure unseen:
  // then the sheet stays as it was, and the answer lands in it as if the
  // owner had never left (USE-351). The dialog's close event comes after the
  // page is hidden, before React draws it again, so its handler still sees
  // the sheet open.
  const hidden = useRef(false);
  useLayoutEffect(() => {
    hidden.current = false;
    const element = dialog.current;
    return () => {
      hidden.current = true;
      // Closed with the page: focus goes nowhere for it, now or when the page is shown again.
      showing.current = false;
      clearTimeout(wordsLater.current);
      if (waitingRef.current) {
        reopen.current = true;
        // A failure's words go in again a moment after it opens.
        if (!working.current) setQuiet(true);
      } else setProblem(null);
      element?.close();
    };
  }, [waitingRef]);

  function close() {
    // Nothing closes the sheet while "Deleting…" shows.
    if (working.current) return;
    waitingRef.current = false;
    setProblem(null);
    onCancel();
  }

  async function confirm() {
    if (working.current) return;
    working.current = true;
    waitingRef.current = true;
    setBusy(true);
    setProblem(null);
    const result = await deleteItem(browserFetch, item.id, owner);
    working.current = false;
    waitingRef.current = false;
    setBusy(false);
    if (result === "deleted" || result === "account_changed") {
      reopen.current = false;
      if (result === "deleted") onDeleted();
      else onAccountChanged();
      return;
    }
    // Focus stays on the danger button, which reads "Delete" again. With the
    // dialog closed, the failure waits for the sheet to open by itself. One
    // that lands as the page is being left, still on screen with its address
    // gone, shows and isn't taken as seen either (USE-351).
    const onScreen = dialog.current?.open === true;
    waitingRef.current = !(onScreen && pageShown());
    setQuiet(!onScreen);
    setProblem(result);
  }

  return (
    <dialog
        ref={dialog}
        // While it slides out, nothing in it can be reached (USE-332).
        inert={(!open && shown !== null) || undefined}
        role="alertdialog"
        aria-labelledby={ids.heading}
        aria-describedby={describedBy}
        onKeyDown={(event: KeyboardEvent<HTMLDialogElement>) => {
          if (event.key !== "Escape") return;
          // Handled here, so the browser does not close the dialog on its own.
          event.preventDefault();
          close();
        }}
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        onClose={(event) => {
          // Closed because the page was left: it stays closed. A hidden page
          // runs no effects, so opened again it would stay modal over the
          // page shown next, and nothing there could be used (USE-187).
          if (hidden.current) return;
          // A close event comes at the next frame. One from a close before,
          // arriving once the sheet has been opened again, is about that close:
          // the sheet stays open (USE-332).
          if (event.currentTarget.open) return;
          // The hide's close, come once the page is shown again: the sheet opens by itself when it may (USE-351).
          if (reopen.current) return;
          // The browser closed it while it may not be closed: it comes back.
          if (open && working.current) event.currentTarget.showModal();
          else if (open) close();
        }}
        // A tap on the scrim lands on the dialog itself; anything inside it lands on a child.
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
        className="sheet-motion fixed inset-0 m-0 mt-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-none overflow-y-auto rounded-t-sheet border-t border-border bg-background text-foreground backdrop:bg-scrim md:m-auto md:w-[480px] md:rounded-sheet md:border"
      >
        {shown ? (
          <div className={SHEET_BODY}>
            <SheetHandle closes={!shown.busy} />
            <div className={`${SHEET_HEADER} gap-3`}>
              <h2 id={ids.heading} className="font-serif text-heading font-medium">
                Delete this item?
              </h2>
              <SheetClose onClose={close} busy={shown.busy} />
            </div>
            {/* Which item: a text node, with its own reading direction, and not part of the description. */}
            <p className="mt-3 line-clamp-2 font-serif text-title font-medium wrap-anywhere">
              <bdi>{shown.item.title}</bdi>
            </p>
            <p id={ids.text} className="mt-2 text-body-sm text-muted">
              {deleteParagraph(shown.item.kind, shown.backups)}
            </p>
            {shown.item.status === "pending" ? (
              <p id={ids.pending} className="mt-2 flex items-start gap-2 text-meta text-muted">
                <BesideLine>
                  <ClockIcon />
                </BesideLine>
                <span>{DELETE_PENDING_LINE}</span>
              </p>
            ) : null}
            {shown.item.skipAi ? null : (
              <p id={ids.provider} className="mt-2 flex items-start gap-2 text-meta text-muted">
                <BesideLine>
                  <InfoIcon />
                </BesideLine>
                <span>{DELETE_PROVIDER_LINE}</span>
              </p>
            )}
            <div className="mt-6">
              {/* Always present, so a screen reader announces a problem when it appears. */}
              <div role="alert" className="mb-3 empty:hidden">
                <KeptMessage waiting={shown.busy} shown={quiet ? null : shown.problem}>
                  {(problem) => <ProblemWords problem={problem} />}
                </KeptMessage>
              </div>
              <Button ref={danger} variant="danger" onClick={() => void confirm()} aria-disabled={shown.busy || undefined} className={BUSY}>
                {shown.busy ? "Deleting…" : "Delete"}
              </Button>
            </div>
            <Button ref={cancel} variant="outlined" onClick={close} aria-disabled={shown.busy || undefined} className="mt-3 aria-disabled:text-muted">
              Cancel
            </Button>
          </div>
        ) : null}
      </dialog>
  );
}
