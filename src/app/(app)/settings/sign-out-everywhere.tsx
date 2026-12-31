"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button, TEXT_LINK } from "@/components/button";
import { ClockIcon, KeyIcon, PhoneIcon, UploadIcon } from "@/components/icons";
import { KeptMessage } from "@/components/kept-message";
import { signOutEverywhere } from "@/lib/auth/actions";
import { BUSY_SIGN_OUT_EVERYWHERE_TEXT } from "@/lib/auth/busy-words";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  AUTHENTICATOR_LINE,
  IMPORT_LINE,
  pageParagraph,
  PROBLEM_TEXT,
  runSignOutEverywhere,
  sheetParagraph,
  SIGNED_OUT_TEXT,
  tokenLine,
  WHEN_LINE,
  type AuthenticatorState,
  type Problem,
} from "@/lib/auth/sign-out-everywhere";
import { clearAllImportRecords } from "@/lib/import/manifest";
import { markSignedOut } from "@/lib/import/writer";
import { emptyKept } from "@/lib/share/sign-out";
import { explainFailure } from "@/lib/tokens/call";

import { BusyLine } from "../busy-line";
import { WORDS_AFTER_MS, whenSheetMayOpen } from "../page-shown";
import { useLeavingSheet } from "../sheet-leaving";
import { SHEET_BODY, SHEET_HEADER, SheetClose, SheetHandle } from "../sheet-parts";

import { ErrorLine } from "./messages";

// "Sign out everywhere", in the settings page's Account section, and its one
// confirmation (USE-48, docs/DESIGN.md "Sign out everywhere (USE-48)"). What
// each answer leads to is in src/lib/auth/sign-out-everywhere.ts.
//
// Nothing about the account or a session is put in an attribute or a live
// region: the sheet says how many tokens there are, never their labels.

const PARAGRAPH_CLASS = "mt-6 px-4 text-body-sm text-muted md:px-0";
/** A busy button keeps focus: it is marked aria-disabled, never disabled. */
const BUSY = "aria-disabled:bg-disabled aria-disabled:text-muted";

const fetcher = (input: string, init: RequestInit) => fetch(input, init);

/** While the page is read: the paragraph, and a stand-in where the button will be. "Sign out" above already works. */
export function SignOutEverywhereLoading() {
  return (
    <>
      {/* Whether the authenticator app is on is not known yet, so the words promise neither. */}
      <p className={PARAGRAPH_CLASS}>{pageParagraph("unknown")}</p>
      <div aria-hidden="true" className="mx-4 mt-3 h-[3.25rem] w-48 max-w-[calc(100%-2rem)] rounded-control bg-sunken md:mx-0 md:max-w-full" />
    </>
  );
}

/** Why the last press signed nothing out. */
function ProblemWords({ problem }: { problem: Problem }) {
  if (problem === "session_busy") return <BusyLine>{BUSY_SIGN_OUT_EVERYWHERE_TEXT}</BusyLine>;
  if (problem !== "signed_out") return <ErrorLine>{PROBLEM_TEXT[problem]}</ErrorLine>;
  return (
    <>
      <ErrorLine>{SIGNED_OUT_TEXT}</ErrorLine>
      {/* A plain link, so the sign-in page loads as a new document. */}
      <a href={SIGN_IN_PATH} className={TEXT_LINK}>
        Sign in again
      </a>
    </>
  );
}

type SignOutEverywhereProps = {
  owner: string;
  /** Live capture tokens, counted from the list the page already holds; null when it could not be read. */
  activeTokens: number | null;
  /** An import is running or paused on this device. */
  importOnDevice: boolean;
  /** Whether the authenticator app is on (USE-49): signing back in then needs its code too. */
  authenticator: AuthenticatorState;
  /** The session is another account's now. No device was signed out. */
  onAccountChanged(): void;
  /** "See your capture tokens": the sheet has closed; show the token section. */
  onSeeTokens(): void;
  /** For tests: the sheet as it is drawn at a given moment. */
  initial?: { open: boolean; busy?: boolean; problem?: Problem };
};

export function SignOutEverywhere({ owner, activeTokens, importOnDevice, authenticator, onAccountChanged, onSeeTokens, initial }: SignOutEverywhereProps) {
  const [open, setOpen] = useState(initial?.open ?? false);
  const [busy, setBusy] = useState(initial?.busy ?? false);
  const [problem, setProblem] = useState<Problem | null>(initial?.problem ?? null);
  // Set at once, before React draws "Signing out…", so a second press in between sends nothing.
  const working = useRef(false);
  // A failure that landed while the dialog was closed, Settings hidden or not
  // yet open again (USE-201). Let go on the owner's next press in the sheet,
  // never by an effect: Strict Mode runs the hide's clean-up again as the
  // page is shown.
  const unseen = useRef(false);
  // The sheet was kept through the hide, and opens by itself once Settings is shown and it may.
  const reopen = useRef(false);
  // Opened by itself with a failure, the sheet puts the failure's words in a moment after it is open, so they are read after its name.
  const [quiet, setQuiet] = useState(false);
  const wordsLater = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Where focus goes when the sheet closes: back to the button, or to the token section.
  const after = useRef<"opener" | "tokens">("opener");
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const danger = useRef<HTMLButtonElement>(null);
  // Hidden pages stay in the document, so every id is this sheet's own.
  const ids = { heading: useId(), text: useId(), when: useId(), tokens: useId(), authenticator: useId(), importing: useId() };
  const describedBy = [ids.text, ids.when, ids.tokens, authenticator === "on" ? ids.authenticator : null, importOnDevice ? ids.importing : null].filter(Boolean).join(" ");
  // What is drawn. While the sheet slides out it keeps "Signing out…", its problem line and its lines as they were (USE-332).
  const shown = useLeavingSheet(dialog, open, { busy, problem, activeTokens, authenticator, importOnDevice });
  const tokens = tokenLine(shown?.activeTokens ?? activeTokens);

  // The message pushes the button down: keep the focused button in view.
  useEffect(() => {
    if (problem) danger.current?.scrollIntoView({ block: "nearest" });
  }, [problem]);

  // Whether the sheet is open follows the state and nothing else. Focus
  // starts on "Cancel". In the task that draws the change: a page shown again
  // has focus nowhere (USE-399).
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      if (!reopen.current) {
        element.showModal();
        cancel.current?.focus();
        return;
      }
      // Shown again with its request out or its failure unseen, it opens by
      // itself once no page change runs and no other sheet is open. Until
      // then focus is on its button, as after it closes (docs/DESIGN.md,
      // "Sign out everywhere (USE-48)").
      opener.current?.focus({ preventScroll: true });
      return whenSheetMayOpen(element, () => {
        reopen.current = false;
        element.showModal();
        // Busy, on "Signing out…", which says so; after a failure, on "Cancel".
        (working.current ? danger : cancel).current?.focus();
        wordsLater.current = setTimeout(() => setQuiet(false), WORDS_AFTER_MS);
      });
    }
    if (!open && element.open) {
      element.close();
      if (after.current === "tokens") onSeeTokens();
      else opener.current?.focus();
      after.current = "opener";
    }
  }, [open, onSeeTokens]);

  // Leaving the page (it is kept, hidden, by the router) closes the dialog,
  // and the sheet with it, unless its request is out or its failure unseen:
  // then the sheet stays as it was, and the answer lands in it as if the
  // owner had never left (USE-201). The dialog's close event comes after the
  // page is hidden, before React draws it again, so its handler still sees
  // the sheet open.
  const hidden = useRef(false);
  useLayoutEffect(() => {
    hidden.current = false;
    const element = dialog.current;
    return () => {
      hidden.current = true;
      clearTimeout(wordsLater.current);
      if (working.current || unseen.current) {
        reopen.current = true;
        // Its words go in again a moment after it opens.
        if (unseen.current) setQuiet(true);
      } else {
        setOpen(false);
        setProblem(null);
      }
      element?.close();
    };
  }, []);

  function close(to: "opener" | "tokens" = "opener") {
    // Nothing closes the sheet while "Signing out…" shows.
    if (working.current || busy) return;
    unseen.current = false;
    after.current = to;
    setProblem(null);
    setOpen(false);
  }

  async function confirm() {
    if (working.current || busy) return;
    unseen.current = false;
    working.current = true;
    setBusy(true);
    setProblem(null);
    const outcome = await runSignOutEverywhere({
      call: () => signOutEverywhere(owner),
      check: () => explainFailure(fetcher, owner),
      markSignedOut,
      clearImportRecords: clearAllImportRecords,
      emptyKept: () => emptyKept(owner, "signed_out"),
      leave: (path) => window.location.replace(path),
      now: Date.now,
    });
    // The page is on its way to sign-in: "Signing out…" stays until it goes.
    if (outcome === "left") return;
    working.current = false;
    setBusy(false);
    if (outcome === "account_changed") {
      reopen.current = false;
      onAccountChanged();
      return;
    }
    // Focus stays on the danger button, which reads "Sign out everywhere"
    // again and is the retry. With the dialog closed, the failure waits for
    // the sheet to open by itself (USE-201).
    const seen = dialog.current?.open === true;
    unseen.current = !seen;
    setQuiet(!seen);
    setProblem(outcome);
  }

  return (
    <>
      <p className={PARAGRAPH_CLASS}>{pageParagraph(authenticator)}</p>
      <div className="mt-3 px-4 md:px-0">
        {/* Outlined, not red: a safety control that loses nothing saved. Red is kept for the sheet. */}
        <Button
          ref={opener}
          variant="outlined"
          onClick={() => {
            // Kept, it is on its way open by itself.
            if (open) return;
            setQuiet(false);
            setOpen(true);
          }}
          className="w-auto!"
        >
          Sign out everywhere
        </Button>
      </div>

      <dialog
        ref={dialog}
        // While it slides out, nothing in it can be reached (USE-332).
        inert={(!open && shown !== null) || undefined}
        role={open ? "alertdialog" : undefined}
        aria-labelledby={open ? ids.heading : undefined}
        aria-describedby={open ? describedBy : undefined}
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
          // The hide's close, come once Settings is shown again: the sheet opens by itself when it may (USE-201).
          if (reopen.current) return;
          // The browser closed it while it may not be closed: it comes back.
          if (open && working.current) event.currentTarget.showModal();
          else if (open) close();
        }}
        // A tap on the scrim lands on the dialog itself; anything inside it lands on a child.
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          // While "Signing out…" shows the sheet stays, and focus stays on the danger button.
          if (working.current || busy) danger.current?.focus();
          else close();
        }}
        className="sheet-motion fixed inset-0 m-0 mt-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-none overflow-y-auto rounded-t-sheet border-t border-border bg-background text-foreground backdrop:bg-scrim md:m-auto md:w-[480px] md:rounded-sheet md:border"
      >
        {shown ? (
          <div className={SHEET_BODY}>
            <SheetHandle closes={!shown.busy} />
            {/* At 200% text the heading's long word breaks at a syllable, with a hyphen, as in the authenticator sheets, so the close button stays inside the sheet. */}
            <div className={`${SHEET_HEADER} gap-3`}>
              <h2 id={ids.heading} className="min-w-0 font-serif text-heading font-medium hyphens-auto [hyphenate-limit-chars:8_4_4] wrap-break-word">
                Sign out everywhere?
              </h2>
              <SheetClose onClose={() => close()} busy={shown.busy} />
            </div>
            <p id={ids.text} className="mt-3 text-body-sm">
              {sheetParagraph(shown.authenticator)}
            </p>
            <div className="mt-3 space-y-2 text-meta text-muted">
              <p id={ids.when} className="flex items-start gap-2">
                <BesideLine>
                  <ClockIcon />
                </BesideLine>
                <span>{WHEN_LINE}</span>
              </p>
              <div className="flex items-start gap-2">
                <BesideLine>
                  <KeyIcon />
                </BesideLine>
                <div>
                  <p id={ids.tokens}>{tokens.text}</p>
                  {/* A button, not a link: the page behind a modal cannot be reached until the sheet closes. */}
                  {tokens.link ? (
                    <button type="button" onClick={() => close("tokens")} aria-disabled={shown.busy || undefined} className={`${TEXT_LINK} text-left underline underline-offset-2`}>
                      See your capture tokens
                    </button>
                  ) : null}
                </div>
              </div>
              {/* Read when the sheet opens: it matters most to someone who has lost the phone that holds the app. */}
              {shown.authenticator === "on" ? (
                <p id={ids.authenticator} className="flex items-start gap-2">
                  <BesideLine>
                    <PhoneIcon />
                  </BesideLine>
                  <span>{AUTHENTICATOR_LINE}</span>
                </p>
              ) : null}
              {shown.importOnDevice ? (
                <p id={ids.importing} className="flex items-start gap-2">
                  <BesideLine>
                    <UploadIcon />
                  </BesideLine>
                  <span>{IMPORT_LINE}</span>
                </p>
              ) : null}
            </div>
            <div className="mt-6">
              {/* Always present, so a screen reader announces a problem when it appears. */}
              <div role="alert" className="mb-3 empty:hidden">
                <KeptMessage waiting={shown.busy} shown={quiet ? null : shown.problem}>
                  {(problem) => <ProblemWords problem={problem} />}
                </KeptMessage>
              </div>
              <Button ref={danger} variant="danger" onClick={() => void confirm()} aria-disabled={shown.busy || undefined} className={BUSY}>
                {shown.busy ? "Signing out…" : "Sign out everywhere"}
              </Button>
            </div>
            <Button ref={cancel} variant="outlined" onClick={() => close()} aria-disabled={shown.busy || undefined} className="mt-3 aria-disabled:text-muted">
              Cancel
            </Button>
          </div>
        ) : null}
      </dialog>
    </>
  );
}
