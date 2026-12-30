"use client";

import { useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore, type FormEvent, type KeyboardEvent, type ReactNode } from "react";

import { BesideLine } from "@/components/beside-line";
import { BUTTON_LINK, Button, TEXT_LINK } from "@/components/button";
import { Disclosure } from "@/components/disclosure";
import { CheckCircleIcon, CheckIcon, ClockIcon, CopyIcon, InfoIcon, KeyIcon, OpenInAppIcon, PadlockIcon, UploadIcon } from "@/components/icons";
import { KeptMessage } from "@/components/kept-message";
import { TextField } from "@/components/text-field";
import { BUSY_SECOND_STEP_TEXT, BUSY_SETUP_KEY_TEXT } from "@/lib/auth/busy-words";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { cancelSecondStepSetup, confirmSecondStep, readSecondStep, startSecondStep, turnOffSecondStep } from "@/lib/auth/second-step";
import {
  closable,
  givesUp,
  sectionForFragment,
  setupOf,
  sheetAnnouncement,
  signInTooOld,
  turnOffAnswer,
  type CodeField,
  type CodeProblem,
  type Focus,
  type KeyProblem,
  type SecondStepAction,
  type SecondStepScreen,
  type Setup,
  type Sheet,
} from "@/lib/auth/second-step-screen";
import {
  APP_CODE_BUSY_MESSAGE,
  APP_CODE_FORMAT_MESSAGE,
  APP_CODE_LABEL,
  APP_CODE_WRONG_AGAIN_MESSAGE,
  appCodeSchema,
  SETUP_CODE_WRONG_AGAIN_MESSAGE,
  wrongCodeMessage,
} from "@/lib/auth/second-step-state";
import { signInAgainFromForm } from "@/lib/auth/sign-in-again";
import { removeCodeSpacing } from "@/lib/auth/sign-in-state";
import { isSessionBusyError } from "@/lib/auth/session-busy";
import { IMPORT_LINE, tokenLine } from "@/lib/auth/sign-out-everywhere";
import { clearAllImportRecords } from "@/lib/import/manifest";
import { markSignedOut } from "@/lib/import/writer";
import { savedAt } from "@/lib/items/detail-view";
import { explainFailure } from "@/lib/tokens/call";

import { LostAuthenticatorApp } from "../../sign-in/app-code/lost-app";
import { BusyLine } from "../busy-line";
import { useFocusHandOver } from "../focus-hand-over";
import { ReviewAccountLine } from "../review-account-line";
import { useLeavingSheet } from "../sheet-leaving";
import { SHEET_BODY, SHEET_BODY_NO_HANDLE, SHEET_HEADER, SheetClose, SheetHandle } from "../sheet-parts";
import { ErrorLine, InfoLine, SignedOutAnswer } from "./messages";
import { SECTION } from "./section-styles";
import { copyText } from "./token-sheet";

// The settings page's "Sign-in" section and its sheet (USE-49, docs/DESIGN.md
// "Authenticator app second step"): whether the authenticator app is on,
// turning it on (2a to 2d) and turning it off. What each answer leads to is in
// src/lib/auth/second-step-screen.ts; this draws it and makes the calls.
//
// The setup key is drawn on 2b only, as text, and the QR code only as an
// image from a `blob:` address that this page made and revokes. Neither is
// ever in an attribute (the one-tap link's `href` aside), a live region, the
// dialog's description, storage, a log or Tuckaway's own address. Nothing
// here acts on the page becoming hidden: switching to the authenticator app
// and back keeps the sheet, the key and what was typed.

/** Where "Sign in again" leads back to: this section, with its heading in view and focused. */
const BACK_TO_SECTION = "/settings#sign-in";
/** A busy button keeps focus: it is marked aria-disabled, never disabled. */
const BUSY = "aria-disabled:bg-disabled aria-disabled:text-muted";
// A word too long for the line breaks only at a syllable, with a hyphen, at
// most once, with at least 4 letters on each side ("authenti- / cator" at
// 320px with 200% text). Never without a hyphen.
const HEADING = "min-w-0 font-serif text-heading font-medium hyphens-auto [hyphenate-limit-chars:8_4_4] wrap-break-word outline-none";

const fetcher = (input: string, init: RequestInit) => fetch(input, init);

/** The element each focus target names. The page holds one settings screen, so each id is this section's own. */
const FOCUS_IDS: Record<Exclude<Focus["target"], "tokens">, string> = {
  opener: "second-step-opener",
  cancel: "second-step-cancel",
  sign_in_again: "second-step-sign-in-again",
  heading: "second-step-sheet-heading",
  field: "second-step-code",
  primary: "second-step-primary",
  done: "second-step-done",
};

/** What the account sentence on the out-of-date notice says: what was not done. */
export type AccountChangedWhat = "not_turned_on" | "not_turned_off" | null;

/** "Phone" is a device whose main pointer is a finger, not a narrow window (docs/DESIGN.md, 2b). */
function usePhone(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia("(pointer: coarse)");
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia("(pointer: coarse)").matches,
    () => false,
  );
}

/** The key in groups of four, separated by single spaces; lines break only between groups. */
export function keyGroups(key: string): string {
  return (key.match(/.{1,4}/g) ?? []).join(" ");
}

const KEY_PROBLEMS: Record<Exclude<KeyProblem, "signed_out" | "review_account" | "session_busy">, string> = {
  offline: "Couldn't get a setup key. Nothing changed. Check your connection and try again.",
  server_error: "Couldn't get a setup key. Nothing changed. Something went wrong on our side. Try again.",
};

// The shared review account, which can't have an authenticator app (USE-110,
// docs/DESIGN.md "Review account"): the line in place of "Turn on", and the
// setup key view's answer if the sheet was opened anyway, which another try
// can't change. The owner's approved words.
export const REVIEW_AUTHENTICATOR_LINE = "The authenticator app can't be turned on for this shared review account. With any other account, you can turn it on here.";
export const REVIEW_AUTHENTICATOR_TEXT = "Couldn't get a setup key: the authenticator app can't be turned on for this shared review account. Nothing changed.";

const TURN_ON_PROBLEMS: Record<CodeProblem, string> = {
  signed_out: "You've been signed out, so the authenticator app is still off. Sign in again to continue.",
  server_error: "Couldn't turn on the authenticator app. Nothing changed. Something went wrong on our side. Try again.",
  offline: "Couldn't turn on the authenticator app. Nothing changed. Check your connection, then try the newest code from your app.",
  unknown: "Couldn't reach Tuckaway, so it isn't known whether the authenticator app was turned on. When you're back online, reload this page to see.",
  // Never answered when turning on, which signs nothing out of its own; the server error's words if it were.
  failed_after_signout: "Couldn't turn on the authenticator app. Nothing changed. Something went wrong on our side. Try again.",
};

// Only `server_error` says nothing changed: the server answers it only before
// the other devices are asked to sign out (decision 96). With no usable
// answer the page cannot know whether they were.
const TURN_OFF_PROBLEMS: Record<CodeProblem, string> = {
  signed_out: "You've been signed out, so the authenticator app is still on. Sign in again to continue.",
  server_error: "Couldn't turn off the authenticator app. Nothing changed: it's still on. Something went wrong on our side. Try again.",
  offline: "Couldn't turn off the authenticator app: it's still on. Your other devices may have been signed out. Check your connection, then try the newest code from your app.",
  unknown: "Couldn't reach Tuckaway, so it isn't known whether the authenticator app was turned off. When you're back online, reload this page to see.",
  failed_after_signout: "Couldn't turn off the authenticator app: it's still on. Your other devices may have been signed out. Try again with the newest code from your app.",
};

const DONE_LINES = {
  turned_on: { first: "Turned on.", second: "Your other devices are signed out. Each one needs both codes to get back in." },
  turned_off: {
    first: "Turned off.",
    second: "Your other devices are signed out. Each one needs only a new code from your email to get back in. You can delete the Tuckaway entry from your authenticator app.",
  },
  cancelled: { first: "Setup cancelled. Nothing changed.", second: "If you added Tuckaway to your authenticator app, delete that entry. Its codes won't work." },
} as const;

type SecondStepProps = {
  owner: string;
  screen: SecondStepScreen;
  act(action: SecondStepAction): void;
  /** When this session's email sign-in happened, as the page was drawn; null when not known. */
  signedInAt: number | null;
  /** Live capture tokens, counted from the list the page already holds; null when it could not be read. */
  activeTokens: number | null;
  /** An import is running or paused on this device: signing in again stops it. */
  importOnDevice: boolean;
  timeZone: string | undefined;
  headingClassName: string;
  /** The session is another account's now: the out-of-date notice takes the screen. */
  onAccountChanged(what: AccountChangedWhat): void;
  /** "See your capture tokens": show the token section. */
  onSeeTokens(): void;
  /** For tests: whether this is a phone. In the app it is read from the device. */
  phone?: boolean;
  /** The shared review account (USE-110), which the database refuses an authenticator app: a line in place of "Turn on". */
  reviewAccount?: boolean;
  /** This Tuckaway's contact address for "Lost your authenticator app?" (USE-221), or null when it has none. */
  contactEmail: string | null;
};

/** While the page is read: the label, and a stand-in for the lines. No paragraph and no button. */
export function SecondStepLoading({ headingClassName }: { headingClassName: string }) {
  return (
    <section aria-labelledby="sign-in-heading" aria-busy="true" className={SECTION}>
      <h2 id="sign-in-heading" tabIndex={-1} className={`outline-none ${headingClassName}`}>
        Sign-in
      </h2>
      <div aria-hidden="true" className="mx-4 mt-4 h-14 rounded-control bg-sunken md:mx-0" />
    </section>
  );
}

export function SecondStep({ owner, screen, act, signedInAt, activeTokens, importOnDevice, timeZone, headingClassName, onAccountChanged, onSeeTokens, phone, reviewAccount = false, contactEmail }: SecondStepProps) {
  const devicePhone = usePhone();
  const isPhone = phone ?? devicePhone;
  const dialog = useRef<HTMLDialogElement>(null);
  const hidden = useRef(false);
  const requests = useRef(0);
  const sectionHeading = useRef<HTMLHeadingElement>(null);
  const tryAgain = useRef<HTMLButtonElement>(null);
  const signInAgain = useRef<HTMLAnchorElement>(null);
  const handOver = useFocusHandOver(screen);
  // The setup request the sheet waits for, as the value last drawn says.
  const pending = useRef(screen.pending);
  useEffect(() => {
    pending.current = screen.pending;
  }, [screen.pending]);

  const sheet = screen.sheet;
  const open = sheet.step !== "closed";
  // What the sheet draws. While it slides out it keeps the view it had, as it was (USE-332).
  const shown = useLeavingSheet(dialog, open, { screen, activeTokens, importOnDevice, isPhone });
  const drawn = shown?.screen.sheet;

  // The QR code's `blob:` address is revoked as soon as it leaves the value:
  // the sheet closed, the setup ended, the page was left or changed account.
  // It is the value's, not what the sheet draws: at a close it goes then,
  // while the sheet slides out with the picture it has (USE-332, threat 156).
  const qrUrl = setupOf(sheet)?.qrUrl ?? null;
  useEffect(() => () => void (qrUrl && URL.revokeObjectURL(qrUrl)), [qrUrl]);

  // Next.js keeps a page the person has left, hidden. This runs as it is
  // hidden (and as it unmounts): the setup is given up and its key dropped,
  // and the native dialog, which keeps its own open state, is closed.
  // Switching apps does not hide the page; while the sheet is open nothing
  // here acts on that. Once it has closed, the key and the QR code it still
  // draws as it slides out go at once if the document is hidden (USE-332).
  useLayoutEffect(() => {
    hidden.current = false;
    const element = dialog.current;
    return () => {
      hidden.current = true;
      act({ type: "hidden" });
      element?.close();
    };
  }, [act]);

  // Arriving with #sign-in (after "Sign in again"), or with the guide's
  // #new-items or #capture-tokens (USE-107): the heading comes to the top and
  // takes focus, and the fragment leaves the address. Only the fixed
  // list is acted on; the fragment's text is used for nothing else.
  useEffect(() => {
    const id = sectionForFragment(window.location.hash);
    if (!id) return;
    const heading = document.getElementById(id);
    heading?.scrollIntoView({ block: "start" });
    heading?.focus({ preventScroll: true });
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
  }, []);

  // Whether the sheet is open follows the value and nothing else. In a layout
  // effect, as the focus below is, which needs the dialog open or closed.
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    else if (!open && element.open) element.close();
  }, [open]);

  // Focus goes where the design says after each change, once the dialog has
  // opened or closed, in the task that draws the change: what had focus went
  // with the view it was in, or with the sheet (USE-251).
  const focus = screen.focus;
  useLayoutEffect(() => {
    if (!focus) return;
    if (focus.target === "tokens") return onSeeTokens();
    document.getElementById(FOCUS_IDS[focus.target])?.focus();
    // Each focus request is acted on once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  /**
   * A server function call, with no usable answer told apart from the
   * function's own answers. `session_busy` only when the proxy answered the
   * call itself busy, before any of it ran (USE-226): nothing was checked or
   * changed. Any other failure is `offline`, even when the session check that
   * follows meets busy, because the call may have run and only its reply
   * been lost; the callers ask the state again before saying what changed.
   */
  async function call<T>(run: () => Promise<T>): Promise<T | { ok: false; error: "offline" | "session_busy" | "signed_out" | "account_changed" }> {
    try {
      return await run();
    } catch (error) {
      if (isSessionBusyError(error)) return { ok: false, error: "session_busy" };
      // The sign-in gate redirects a signed-out call before the function can answer: the session check says which it was.
      const why = await explainFailure(fetcher, owner);
      return { ok: false, error: why === "failed" || why === "session_busy" ? "offline" : why };
    }
  }

  function changed(what: AccountChangedWhat) {
    // Nothing from the reply is kept, and the whole screen goes.
    onAccountChanged(what);
  }

  /** The sheet closed and the section shows On: what is known of it is asked once, for the date. */
  async function alreadyOn() {
    act({ type: "already", on: true });
    const now = await call(() => readSecondStep(owner));
    if (now.ok && now.status.on) act({ type: "reloaded", status: now.status });
  }

  async function startSetup() {
    requests.current += 1;
    const request = requests.current;
    act({ type: "key_start", request });
    const result = await call(() => startSecondStep(owner));
    if (result.ok) {
      // The reply for a sheet that has since closed or been left: nothing of
      // it is shown, and the setup it made is removed.
      if (hidden.current || pending.current !== request) {
        void call(() => cancelSecondStepSetup(owner, result.factorId));
        return;
      }
      const qr = URL.createObjectURL(new Blob([result.qrSvg], { type: "image/svg+xml" }));
      act({ type: "key_ready", request, setup: { factorId: result.factorId, key: result.key, qrUrl: qr, link: result.link, replacedUnfinished: result.replacedUnfinished } });
      return;
    }
    if (result.error === "account_changed") return changed("not_turned_on");
    if (result.error === "too_old") return act({ type: "too_old", request });
    if (result.error === "already_on") return void alreadyOn();
    const problem: KeyProblem =
      result.error === "signed_out" || result.error === "offline" || result.error === "review_account" || result.error === "session_busy" ? result.error : "server_error";
    act({ type: "key_failed", request, problem });
  }

  /** The close button on 2b or 2c: the setup is given up and its unverified authenticator removed. */
  function giveUp() {
    if (!givesUp(sheet)) return;
    const setup = setupOf(sheet);
    act({ type: "give_up" });
    if (setup) void removeSetup(setup.factorId);
  }

  async function removeSetup(factorId: string) {
    const result = await call(() => cancelSecondStepSetup(owner, factorId));
    // Turned on after all (a reply that was lost): never shown as cancelled.
    if (!result.ok && result.error === "already_on") void alreadyOn();
  }

  function startAgain() {
    // A sign-in that has become too old asks for a new one first.
    if (signInTooOld(signedInAt, Date.now())) act({ type: "too_old" });
    else void startSetup();
  }

  async function confirm() {
    if (sheet.step !== "code" || sheet.busy) return;
    if (!appCodeSchema.safeParse(sheet.code).success) return act({ type: "check_failed", field: "format" });
    act({ type: "check_start" });
    const result = await call(() => confirmSecondStep(owner, sheet.setup.factorId, sheet.code));
    if (result.ok) return act({ type: "turned_on", since: new Date().toISOString() });
    switch (result.error) {
      case "wrong":
      case "busy":
        return act({ type: "check_failed", field: result.error });
      // Answered before the code was checked: the code field's busy notice, word for word (USE-226).
      case "session_busy":
        return act({ type: "check_failed", field: "busy" });
      case "too_late":
      case "setup_gone":
        return act({ type: "setup_over", reason: result.error });
      case "already_on":
        return void alreadyOn();
      case "signed_out":
        return act({ type: "check_failed", problem: "signed_out" });
      case "account_changed":
        return changed("not_turned_on");
      case "offline": {
        // The request may have reached the server and only the reply was
        // lost, so the state is asked once before anything says "Nothing changed".
        const now = await call(() => readSecondStep(owner));
        if (now.ok) return now.status.on ? act({ type: "turned_on", since: now.status.since ?? new Date().toISOString() }) : act({ type: "check_failed", problem: "offline" });
        if (now.error === "account_changed") return changed("not_turned_on");
        return act({ type: "check_failed", problem: "unknown" });
      }
      default:
        return act({ type: "check_failed", problem: "server_error" });
    }
  }

  async function turnOff() {
    if (sheet.step !== "off" || sheet.busy) return;
    if (!appCodeSchema.safeParse(sheet.code).success) return act({ type: "check_failed", field: "format" });
    act({ type: "check_start" });
    const result = await call(() => turnOffSecondStep(owner, sheet.code));
    if (result.ok) return act({ type: "turned_off" });
    switch (result.error) {
      case "account_changed":
        return changed("not_turned_off");
      // Answered before the code was checked or anything signed out: the code field's busy notice (USE-226).
      case "session_busy":
        return act(turnOffAnswer("busy"));
      case "offline": {
        const now = await call(() => readSecondStep(owner));
        if (now.ok) return now.status.on ? act({ type: "check_failed", problem: "offline" }) : act({ type: "turned_off" });
        if (now.error === "account_changed") return changed("not_turned_off");
        return act({ type: "check_failed", problem: "unknown" });
      }
      default:
        return act(turnOffAnswer(result.error));
    }
  }

  async function reload() {
    if (screen.section.kind !== "unknown" || screen.section.busy) return;
    act({ type: "reload_start" });
    const result = await call(() => readSecondStep(owner));
    // Another failure leaves "Try again" there, with focus on it (USE-250).
    handOver(tryAgain.current, () => {
      const next = result.ok ? document.getElementById(FOCUS_IDS.opener) : signInAgain.current;
      if (next) next.focus();
      // The review account has no "Turn on".
      else if (result.ok) sectionHeading.current?.focus({ preventScroll: true });
    });
    if (result.ok) return act({ type: "reloaded", status: result.status });
    if (result.error === "account_changed") return changed(null);
    act({ type: "reload_failed", signedOut: result.error === "signed_out", ...(result.error === "session_busy" ? { sessionBusy: true as const } : {}) });
  }

  function escape() {
    if (closable(sheet)) act({ type: "close" });
  }

  const section = screen.section;
  const alert = sheet.step === "confirm" || sheet.step === "ended";
  return (
    <section aria-labelledby="sign-in-heading" className={SECTION}>
      {/* Focused, without an outline, after "Sign in again" brings the owner back here, and on the review account after "Try again" (USE-250). */}
      <h2 ref={sectionHeading} id="sign-in-heading" tabIndex={-1} className={`outline-none ${headingClassName}`}>
        Sign-in
      </h2>
      <div className="px-4 md:px-0">
        <p className="mt-4 text-body font-medium">Authenticator app</p>
        {section.kind === "unknown" ? (
          <div className="mt-1">
            {section.signedOut ? (
              <SignedOutAnswer ref={signInAgain} answer={section} />
            ) : (
              <>
                <div role="alert">
                  {section.sessionBusy ? (
                    <BusyLine>{BUSY_SECOND_STEP_TEXT}</BusyLine>
                  ) : (
                    <ErrorLine>Couldn&apos;t check whether the authenticator app is on. Check your connection and try again.</ErrorLine>
                  )}
                </div>
                <Button ref={tryAgain} variant="outlined" onClick={() => void reload()} aria-disabled={section.busy || undefined} className="mt-3 w-auto! aria-disabled:text-muted">
                  Try again<span className="sr-only"> to check the authenticator app</span>
                </Button>
              </>
            )}
          </div>
        ) : (
          <>
            {section.kind === "on" ? (
              <p className="mt-1 flex items-start gap-2 text-meta">
                <BesideLine>
                  <PadlockIcon />
                </BesideLine>
                <span>{section.since ? <>On since <time dateTime={section.since}>{savedAt(section.since, timeZone)?.date ?? ""}</time></> : "On"}</span>
              </p>
            ) : (
              <p className="mt-1 text-meta text-muted">Off</p>
            )}
            {screen.done ? <DoneLineView done={screen.done} activeTokens={activeTokens} onSeeTokens={onSeeTokens} /> : null}
            <p className="mt-3 text-body-sm text-muted">
              {section.kind === "on"
                ? "Signing in needs the code from your email, then the 6-digit code from your authenticator app."
                : "When it's on, signing in also asks for a 6-digit code from an authenticator app on your phone, after the code from your email, so your email alone isn't enough to get in."}
            </p>
            {reviewAccount && section.kind === "off" ? (
              // The database refuses the review account a factor (USE-110), so setup never opens here.
              <ReviewAccountLine text={REVIEW_AUTHENTICATOR_LINE} className="mt-4" />
            ) : (
              <Button
                id={FOCUS_IDS.opener}
                variant="outlined"
                onClick={() => (section.kind === "on" ? act({ type: "open_off" }) : act({ type: "open_on", old: signInTooOld(signedInAt, Date.now()) }))}
                className="mt-4 w-auto!"
              >
                {section.kind === "on" ? "Turn off" : "Turn on"}
                <span className="sr-only"> authenticator app</span>
              </Button>
            )}
            {section.kind === "on" ? (
              <>
                <p className="mt-4 text-meta text-muted">Moving to a new phone? Turn this off with a code from your old phone, then turn it on again with the new one.</p>
                <LostAuthenticatorApp contactEmail={contactEmail} className="mt-1" />
              </>
            ) : null}
          </>
        )}
      </div>

      {/* Each done line and "already on/off" are read out from here once the sheet has closed. Never a key or a code. */}
      <p role="status" className="sr-only">
        {open ? "" : screen.announcement}
      </p>

      <dialog
        ref={dialog}
        // While it slides out, nothing in it, the key and its link included, can be reached (USE-332).
        inert={(!open && shown !== null) || undefined}
        role={open && alert ? "alertdialog" : undefined}
        aria-labelledby={open ? "second-step-sheet-heading" : undefined}
        aria-describedby={open ? describedBy(sheet, importOnDevice) : undefined}
        onKeyDown={(event: KeyboardEvent<HTMLDialogElement>) => {
          if (event.key !== "Escape") return;
          // Handled here, so the browser does not close the dialog on its own.
          event.preventDefault();
          escape();
        }}
        onCancel={(event) => {
          // A close request that got past the key handler. Whether it closes is the value's to say.
          event.preventDefault();
          escape();
        }}
        onClose={(event) => {
          // Closed because the page was left: it stays closed.
          if (hidden.current) return;
          // A close event comes at the next frame. One from a close before,
          // arriving once the sheet has been opened again, is about that close:
          // the sheet stays open (USE-332).
          if (event.currentTarget.open) return;
          // The browser closed it anyway. A view that may not be closed this way comes back.
          if (sheet.step !== "closed" && !closable(sheet)) event.currentTarget.showModal();
          else if (sheet.step !== "closed") act({ type: "close" });
        }}
        // A tap on the scrim lands on the dialog itself; anything inside it lands on a child.
        onClick={(event) => {
          if (event.target === event.currentTarget && closable(sheet)) act({ type: "close" });
        }}
        className="sheet-motion fixed inset-0 m-0 mt-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-none overflow-y-auto rounded-t-sheet border-t border-border bg-background text-foreground backdrop:bg-scrim md:m-auto md:w-[480px] md:rounded-sheet md:border"
      >
        {shown && drawn ? (
          // The setup key and its code are never closed by a tap beside the sheet.
          <div className={drawn.step === "key" || drawn.step === "code" ? SHEET_BODY_NO_HANDLE : SHEET_BODY}>
            <SheetHandle closes={closable(drawn)} />
            {drawn.step === "confirm" ? (
              <ConfirmView sheet={drawn} activeTokens={shown.activeTokens} importOnDevice={shown.importOnDevice} act={act} onContinue={() => void startSetup()} />
            ) : null}
            {drawn.step === "key" ? <KeyView sheet={drawn} phone={shown.isPhone} act={act} onTryAgain={() => void startSetup()} onGiveUp={giveUp} /> : null}
            {drawn.step === "code" ? <CodeView sheet={drawn} focus={shown.screen.focus} act={act} onSubmit={() => void confirm()} onGiveUp={giveUp} /> : null}
            {drawn.step === "ended" ? <EndedView sheet={drawn} importOnDevice={shown.importOnDevice} act={act} onStartAgain={startAgain} /> : null}
            {drawn.step === "off" ? <OffView sheet={drawn} focus={shown.screen.focus} activeTokens={shown.activeTokens} act={act} onSubmit={() => void turnOff()} /> : null}
            {/* After the content. While the sheet is open the page behind it is inert, so "Getting your setup key…" and "Copied…" are read out from in here, and only while they are true. */}
            <p role="status" className="sr-only">
              {sheetAnnouncement(shown.screen)}
            </p>
          </div>
        ) : null}
      </dialog>
    </section>
  );
}

/** The dialog is described by its paragraph, and on 2a, 2d and the turn-off sheet by the lines that show, in order. Never by the key, the QR code or anything that holds them. */
function describedBy(sheet: Sheet, importOnDevice: boolean): string {
  if (sheet.step === "confirm") {
    return ["second-step-text", "second-step-when", "second-step-tokens", sheet.old ? "second-step-sign-in" : null, sheet.old && importOnDevice ? "second-step-import" : null].filter(Boolean).join(" ");
  }
  if (sheet.step === "ended") {
    return ["second-step-text", "second-step-delete", sheet.reason === "too_late" && importOnDevice ? "second-step-import" : null].filter(Boolean).join(" ");
  }
  // Turning off says before the code what it signs out (decision 96).
  if (sheet.step === "off") return "second-step-text second-step-when second-step-tokens";
  return "second-step-text";
}

function Header({ title, onClose, disabled = false }: { title: string; onClose(): void; disabled?: boolean }) {
  return (
    // The close button keeps the design's 48px, and its gap 12px, at every text
    // size, except below 360px: there the gap shrinks at large text, to 6px at
    // 200%, so that the heading has room for "Tuckaway" (USE-387).
    // A word still too long for the line breaks at a syllable (HEADING), so
    // the button stays inside the sheet.
    <div className={`${SHEET_HEADER} gap-[12px] max-[360px]:gap-[clamp(6px,38px_-_1rem,12px)]`}>
      <h2 id={FOCUS_IDS.heading} tabIndex={-1} className={HEADING}>
        {title}
      </h2>
      <SheetClose
        onClose={() => {
          if (!disabled) onClose();
        }}
        busy={disabled}
      />
    </div>
  );
}

/** "Sign in again": what "Sign out" does in the browser (the marker, then this device's import records), then this session ends and the email step loads, leading back here. */
function SignInAgainButton() {
  return (
    <form
      action={signInAgainFromForm}
      onSubmit={() => {
        // The marker first, so a tab that is importing writes no record back after the clear.
        markSignedOut(Date.now());
        void clearAllImportRecords();
      }}
    >
      <input type="hidden" name="next" value={BACK_TO_SECTION} />
      <Button id={FOCUS_IDS.sign_in_again} type="submit" variant="primary">
        Sign in again
      </Button>
    </form>
  );
}

/** A line with a 16px icon aligned with its first line, in `meta` `muted`. */
function Line({ id, icon, children }: { id?: string; icon: ReactNode; children: ReactNode }) {
  return (
    <div id={id} className="flex items-start gap-2">
      <BesideLine>{icon}</BesideLine>
      <div>{children}</div>
    </div>
  );
}

type ConfirmProps = {
  sheet: Extract<Sheet, { step: "confirm" }>;
  activeTokens: number | null;
  importOnDevice: boolean;
  act(action: SecondStepAction): void;
  onContinue(): void;
};

/** 2a. What happens is said before any key exists. */
function ConfirmView({ sheet, activeTokens, importOnDevice, act, onContinue }: ConfirmProps) {
  const tokens = tokenLine(activeTokens);
  return (
    <>
      <Header title="Turn on the authenticator app?" onClose={() => act({ type: "close" })} />
      <p id="second-step-text" className="mt-3 text-body-sm">
        Once it&apos;s on, signing in needs the code from your email and then a 6-digit code from an authenticator app on your phone.
      </p>
      <div className="mt-3 space-y-2 text-meta text-muted">
        <Line id="second-step-when" icon={<ClockIcon />}>
          When you turn it on, your other devices are signed out the next time they load anything, and each needs both codes to get back in. An import running on one of them stops, and what it already saved stays.
        </Line>
        <Line icon={<KeyIcon />}>
          <p id="second-step-tokens">{tokens.text}</p>
          {/* A button, not a link: the page behind a modal cannot be reached until the sheet closes. Not part of the description. */}
          {tokens.link ? (
            <button type="button" onClick={() => act({ type: "see_tokens" })} className={`${TEXT_LINK} text-left underline underline-offset-2`}>
              See your capture tokens
            </button>
          ) : null}
        </Line>
      </div>
      {sheet.old ? (
        <>
          <p id="second-step-sign-in" className="mt-4 flex items-start gap-2 text-body-sm">
            <BesideLine>
              <InfoIcon />
            </BesideLine>
            <span>Turning it on needs a recent sign-in. You&apos;ll sign in again with a code from your email first, then come back here.</span>
          </p>
          {importOnDevice ? (
            <p id="second-step-import" className="mt-2 flex items-start gap-2 text-meta text-muted">
              <BesideLine>
                <UploadIcon />
              </BesideLine>
              <span>{IMPORT_LINE}</span>
            </p>
          ) : null}
        </>
      ) : null}
      <div className="mt-6">
        {sheet.old ? (
          <SignInAgainButton />
        ) : (
          <Button variant="primary" onClick={onContinue}>
            Continue
          </Button>
        )}
      </div>
      <Button id={FOCUS_IDS.cancel} variant="outlined" onClick={() => act({ type: "close" })} className="mt-3">
        Cancel
      </Button>
    </>
  );
}

type KeyProps = {
  sheet: Extract<Sheet, { step: "key" }>;
  phone: boolean;
  act(action: SecondStepAction): void;
  onTryAgain(): void;
  onGiveUp(): void;
};

/** 2b. The key and the QR code, shown once. On a phone the one-tap link leads; on a computer, the QR code. */
function KeyView({ sheet, phone, act, onTryAgain, onGiveUp }: KeyProps) {
  const setup = sheet.setup;
  // A phone without the link gets the computer's order: the QR code first.
  const leadWithLink = phone && setup?.link != null;
  return (
    <>
      <Header title="Add Tuckaway to your authenticator app" onClose={onGiveUp} />
      <p id="second-step-text" className="mt-3 text-body-sm">
        {leadWithLink || (phone && !setup)
          ? "Use the authenticator app on your phone. Any app that makes 6-digit sign-in codes will do."
          : "Scan this code with the authenticator app on your phone. Any app that makes 6-digit sign-in codes will do."}
      </p>
      {setup?.replacedUnfinished ? (
        <p data-fade-in className="mt-4 flex items-start gap-2 text-body-sm">
          <BesideLine>
            <InfoIcon />
          </BesideLine>
          <span>If your app already has a Tuckaway entry from a setup you didn&apos;t finish, delete it. This is a new key, so that entry&apos;s codes won&apos;t work.</span>
        </p>
      ) : null}
      {setup ? (
        <SetupKey sheet={sheet} setup={setup} leadWithLink={leadWithLink} act={act} />
      ) : sheet.problem === "review_account" ? (
        // Nothing to try again: only the reason, read once from the alert region.
        <div role="alert" className="mt-4">
          <InfoLine>{REVIEW_AUTHENTICATOR_TEXT}</InfoLine>
        </div>
      ) : sheet.problem ? (
        <div className="mt-4">
          <div role="alert">
            {sheet.problem === "signed_out" ? (
              <>
                <ErrorLine>You&apos;ve been signed out, so the authenticator app is still off. Sign in again to continue.</ErrorLine>
                {/* A plain link, so the sign-in page loads as a new document. */}
                <a href={SIGN_IN_PATH} className={TEXT_LINK}>
                  Sign in again
                </a>
              </>
            ) : sheet.problem === "session_busy" ? (
              <BusyLine>{BUSY_SETUP_KEY_TEXT}</BusyLine>
            ) : (
              <ErrorLine>{KEY_PROBLEMS[sheet.problem]}</ErrorLine>
            )}
          </div>
          {sheet.problem === "signed_out" ? null : (
            <Button variant="outlined" onClick={onTryAgain} className="mt-3 w-auto!">
              Try again
            </Button>
          )}
        </div>
      ) : (
        <>
          <p className="mt-2 text-meta text-muted">Getting your setup key…</p>
          {/* Stand-ins the size of what they stand for. No "Copy setup key" and no "Next" yet. */}
          <div aria-hidden="true" className="mt-4">
            {phone ? <div className="h-[3.25rem] rounded-control bg-sunken" /> : <div className="size-[216px] rounded-control bg-sunken" />}
            <div className="mt-5 h-24 rounded-control bg-sunken" />
          </div>
        </>
      )}
    </>
  );
}

function SetupKey({ sheet, setup, leadWithLink, act }: { sheet: Extract<Sheet, { step: "key" }>; setup: Setup; leadWithLink: boolean; act(action: SecondStepAction): void }) {
  const keyLabel = useId();
  // Each press says its result again: every second one ends in a no-break space, which is not seen or heard.
  const again = sheet.presses % 2 === 0 ? " " : "";
  async function copy() {
    // Without the spaces between the groups.
    act({ type: "copied", ok: await copyText(setup.key) });
  }
  return (
    <>
      {leadWithLink ? (
        <>
          {/* A plain link that only the owner's tap opens: never opened by script, no target, never an intent: address (decision 85). */}
          <a href={setup.link ?? undefined} className={`mt-4 gap-2 ${BUTTON_LINK.outlined}`}>
            <OpenInAppIcon size={20} />
            Add to authenticator app
          </a>
          <p className="mt-2 text-meta text-muted">If no app opens, copy the setup key below and add it in your app by hand.</p>
        </>
      ) : (
        <>
          <QrPlate setup={setup} className="mt-4" />
          <p className="mt-3 text-meta text-muted">Can&apos;t scan? Add the setup key below in your app by hand.</p>
        </>
      )}
      <p id={keyLabel} className="mt-5 text-label font-medium">
        Setup key
      </p>
      {/* Text, not a field: nothing offers to save it, and it is not translated or spell-checked. A tap selects all of it. Never in a live region or a description. */}
      <div role="group" aria-labelledby={keyLabel} translate="no" spellCheck={false} className="mt-2 rounded-control border border-border bg-sunken p-4 font-mono text-code leading-normal font-normal tracking-[0.12em] select-all">
        {keyGroups(setup.key)}
      </div>
      <Button variant="outlined" onClick={() => void copy()} className="mt-3 flex items-center justify-center gap-2">
        <CopyIcon size={20} />
        Copy setup key
      </Button>
      {/* Its height is kept while empty, so nothing below moves when a result appears. Success is read out from the sheet's status region; failure is an alert. */}
      <div className="mt-2 min-h-5 text-label">
        {sheet.copy === "copied" ? (
          <p data-fade-in className="flex items-start gap-2">
            <BesideLine>
              <CheckIcon />
            </BesideLine>
            <span>Copied. Paste it into your authenticator app.</span>
          </p>
        ) : null}
        <div role="alert" className="empty:hidden">
          {sheet.copy === "failed" ? <ErrorLine>Couldn&apos;t copy. Press and hold the key to select it, then copy it yourself.{again}</ErrorLine> : null}
        </div>
      </div>
      <p className="mt-4 flex items-start gap-2 text-body-sm">
        <BesideLine>
          <InfoIcon />
        </BesideLine>
        <span>Keep a backup: add the same key to a second device or a password manager too. Then losing your phone won&apos;t lock you out.</span>
      </p>
      {leadWithLink ? (
        <Disclosure summary="Show a QR code for another device" tone="accent" className="mt-1 pl-6">
          <QrPlate setup={setup} className="mt-2" />
        </Disclosure>
      ) : null}
      <Button variant="primary" onClick={() => act({ type: "next" })} className="mt-6">
        Next
      </Button>
    </>
  );
}

/** The QR code the sign-in service drew, as an image from a `blob:` address on a white plate in both themes, so scanners read it. */
function QrPlate({ setup, className }: { setup: Setup; className?: string }) {
  return (
    <div className={`w-[216px] rounded-control border border-border bg-[#FFFFFF] p-3 ${className ?? ""}`}>
      {setup.qrUrl.startsWith("blob:") ? (
        // An image cannot run script, and a blob: address names the picture in this page, not the key.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={setup.qrUrl} width={192} height={192} alt="QR code for adding Tuckaway to an authenticator app" className="block size-48" />
      ) : null}
    </div>
  );
}

/** The app code field: USE-31's code field with 6 digits. */
type AppCodeFieldProps = {
  value: string;
  field: CodeField | null;
  /** The last move of focus. Each answer to a code makes a new one, and typing makes none, so it stands for the answer the field's error came with. */
  answer: Focus | null;
  wrongs: number;
  againMessage: string;
  busy: boolean;
  /** After busy or a failed request: the code stays, and is selected when the field takes focus, so the newest code replaces it as it is typed. */
  selectOnFocus: boolean;
  onChange(code: string): void;
};

function AppCodeField({ value, field, answer, wrongs, againMessage, busy, selectOnFocus, onChange }: AppCodeFieldProps) {
  const error = field === "format" ? APP_CODE_FORMAT_MESSAGE : field === "wrong" ? wrongCodeMessage(wrongs, againMessage) : undefined;
  return (
    <TextField
      id={FOCUS_IDS.field}
      name="code"
      type="text"
      label={APP_CODE_LABEL}
      error={error}
      answer={answer}
      notice={field === "busy" ? APP_CODE_BUSY_MESSAGE : undefined}
      value={value}
      // Spaces and invisible characters are dropped as they arrive; no maxLength.
      onChange={(event) => onChange(removeCodeSpacing(event.target.value))}
      onFocus={(event) => {
        if (selectOnFocus) event.currentTarget.select();
      }}
      readOnly={busy}
      waiting={busy}
      inputMode="numeric"
      autoComplete="one-time-code"
      autoCapitalize="none"
      spellCheck={false}
      inputClassName="font-mono text-code tracking-[0.12em]"
    />
  );
}

/** The error area above the primary button: empty until a request fails. While the button waits, `busy`, a problem's space stays. */
function ProblemArea({ problem, busy, words }: { problem: CodeProblem | null; busy: boolean; words: Record<CodeProblem, string> }) {
  return (
    // Always present, so a screen reader announces a problem when it appears.
    <div role="alert" className="mb-3 empty:hidden">
      <KeptMessage waiting={busy} shown={problem}>
        {(said) => (
          <>
            <ErrorLine>{words[said]}</ErrorLine>
            {said === "signed_out" ? (
              // A plain link, so the sign-in page loads as a new document.
              <a href={SIGN_IN_PATH} className={TEXT_LINK}>
                Sign in again
              </a>
            ) : null}
          </>
        )}
      </KeptMessage>
    </div>
  );
}

type CodeProps = { sheet: Extract<Sheet, { step: "code" }>; focus: Focus | null; act(action: SecondStepAction): void; onSubmit(): void; onGiveUp(): void };

/** 2c. The first code from the app turns it on. */
function CodeView({ sheet, focus, act, onSubmit, onGiveUp }: CodeProps) {
  const busy = sheet.busy;
  function submit(event: FormEvent) {
    event.preventDefault();
    // Return in the field does what the button does. Never twice at once.
    if (!busy) onSubmit();
  }
  return (
    <form onSubmit={submit} noValidate>
      <Header title="Enter the code from your app" onClose={onGiveUp} disabled={busy} />
      <p id="second-step-text" className="mt-3 text-body-sm">
        Enter the 6-digit code your authenticator app now shows for Tuckaway. Turning it on signs out your other devices.
      </p>
      <div className="mt-4">
        <AppCodeField
          value={sheet.code}
          field={sheet.field}
          answer={focus}
          wrongs={sheet.wrongs}
          againMessage={SETUP_CODE_WRONG_AGAIN_MESSAGE}
          busy={busy}
          selectOnFocus={sheet.field === "busy" || sheet.problem !== null}
          onChange={(code) => act({ type: "code", code })}
        />
      </div>
      <div className="mt-6">
        <ProblemArea problem={sheet.problem} busy={busy} words={TURN_ON_PROBLEMS} />
        <Button id={FOCUS_IDS.primary} type="submit" variant="primary" aria-disabled={busy || undefined} className={BUSY}>
          {busy ? "Turning on…" : "Turn on"}
        </Button>
      </div>
      <Button
        variant="outlined"
        onClick={() => {
          if (!busy) act({ type: "back" });
        }}
        aria-disabled={busy || undefined}
        className="mt-3 aria-disabled:text-muted"
      >
        Back
      </Button>
    </form>
  );
}

type EndedProps = { sheet: Extract<Sheet, { step: "ended" }>; importOnDevice: boolean; act(action: SecondStepAction): void; onStartAgain(): void };

/** 2d. The setup cannot be finished. */
function EndedView({ sheet, importOnDevice, act, onStartAgain }: EndedProps) {
  const late = sheet.reason === "too_late";
  return (
    <>
      <Header title={late ? "Setup took too long" : "Setup ended"} onClose={() => act({ type: "close" })} />
      <p id="second-step-text" className="mt-3 text-body-sm">
        {late
          ? "Turning on the authenticator app has to be finished within 15 minutes of signing in, so it is still off."
          : "This setup can't be finished, because it was replaced by a newer one or cancelled. The authenticator app is still off."}
      </p>
      <div className="mt-3 space-y-2 text-meta text-muted">
        <p id="second-step-delete" className="flex items-start gap-2">
          <BesideLine>
            <InfoIcon />
          </BesideLine>
          <span>{late ? "Delete the Tuckaway entry you just added to your app. The next setup gives you a new key." : "Delete the Tuckaway entry you added for it. The next setup gives you a new key."}</span>
        </p>
        {late && importOnDevice ? (
          <p id="second-step-import" className="flex items-start gap-2">
            <BesideLine>
              <UploadIcon />
            </BesideLine>
            <span>{IMPORT_LINE}</span>
          </p>
        ) : null}
      </div>
      <div className="mt-6">
        {late ? (
          <SignInAgainButton />
        ) : (
          <Button variant="primary" onClick={onStartAgain}>
            Start again
          </Button>
        )}
      </div>
      <Button variant="outlined" onClick={() => act({ type: "close" })} className="mt-3">
        Close
      </Button>
    </>
  );
}

type OffProps = { sheet: Extract<Sheet, { step: "off" }>; focus: Focus | null; activeTokens: number | null; act(action: SecondStepAction): void; onSubmit(): void };

/**
 * Turning it off needs a current code, and signs out the other devices
 * (decision 96), which the sheet says before the code is entered. A primary
 * button, not a danger one: it can be undone by turning it on again.
 */
function OffView({ sheet, focus, activeTokens, act, onSubmit }: OffProps) {
  const busy = sheet.busy;
  const tokens = tokenLine(activeTokens);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!busy) onSubmit();
  }
  return (
    <form onSubmit={submit} noValidate>
      <Header title="Turn off the authenticator app?" onClose={() => act({ type: "close" })} disabled={busy} />
      <p id="second-step-text" className="mt-3 text-body-sm">
        Enter the 6-digit code your authenticator app shows for Tuckaway. Signing in will then need only the code from your email. Turning it off signs out your other devices.
      </p>
      <div className="mt-3 space-y-2 text-meta text-muted">
        <Line id="second-step-when" icon={<ClockIcon />}>
          When you turn it off, your other devices are signed out the next time they load anything, and each needs a new code from your email to get back in. An import running on one of them stops, and what it already saved stays.
        </Line>
        {/* The token line without its link, as the design says. */}
        <Line icon={<KeyIcon />}>
          <p id="second-step-tokens">{tokens.text}</p>
        </Line>
      </div>
      <div className="mt-4">
        <AppCodeField
          value={sheet.code}
          field={sheet.field}
          answer={focus}
          wrongs={sheet.wrongs}
          againMessage={APP_CODE_WRONG_AGAIN_MESSAGE}
          busy={busy}
          selectOnFocus={sheet.field === "busy" || sheet.problem !== null}
          onChange={(code) => act({ type: "code", code })}
        />
      </div>
      <div className="mt-6">
        <ProblemArea problem={sheet.problem} busy={busy} words={TURN_OFF_PROBLEMS} />
        <Button id={FOCUS_IDS.primary} type="submit" variant="primary" aria-disabled={busy || undefined} className={BUSY}>
          {busy ? "Turning off…" : "Turn off"}
        </Button>
      </div>
      <Button
        id={FOCUS_IDS.cancel}
        variant="outlined"
        onClick={() => {
          if (!busy) act({ type: "close" });
        }}
        aria-disabled={busy || undefined}
        className="mt-3 aria-disabled:text-muted"
      >
        Cancel
      </Button>
    </form>
  );
}

/** The line after a change: no box, no close button, no fading. It stays until the page is left or "Turn on" or "Turn off" is pressed again. */
function DoneLineView({ done, activeTokens, onSeeTokens }: { done: keyof typeof DONE_LINES; activeTokens: number | null; onSeeTokens(): void }) {
  const { first, second } = DONE_LINES[done];
  const Icon = done === "cancelled" ? InfoIcon : CheckCircleIcon;
  const tokens = tokenLine(activeTokens);
  return (
    <div className="mt-3">
      {/* Focus comes here after a change: the button that was pressed is now the other one. */}
      <div id={FOCUS_IDS.done} tabIndex={-1} className="flex items-start gap-2 outline-none">
        <BesideLine text="label">
          <Icon />
        </BesideLine>
        <div>
          <p className="text-label font-medium">{first}</p>
          <p className="text-meta text-muted">{second}</p>
        </div>
      </div>
      {done === "turned_on" || done === "turned_off" ? (
        <div className="mt-2 flex items-start gap-2 text-meta text-muted">
          <BesideLine>
            <KeyIcon />
          </BesideLine>
          <div>
            <p>{tokens.text}</p>
            {tokens.link ? (
              <button type="button" onClick={onSeeTokens} className={`${TEXT_LINK} text-left underline underline-offset-2`}>
                See your capture tokens
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
