"use client";

import Link from "next/link";
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button, BUTTON_LINK, TEXT_LINK } from "@/components/button";
import { ClockIcon, DownloadIcon, InfoIcon, KeyIcon, ListIcon, PhoneIcon, WarningIcon } from "@/components/icons";
import { KeptMessage, KeptSize } from "@/components/kept-message";
import { useSecurityCheck } from "@/components/security-check";
import { TextField } from "@/components/text-field";
import {
  AI_LINE,
  BACKUPS_LINE,
  APP_CODE_FORMAT_TEXT,
  ASK_NOW_TEXT,
  checkSession,
  CODE_LINE_END,
  CODE_TITLE,
  codeParagraph,
  DELETE_ACCOUNT_PATH,
  emailMeLabel,
  EXPORT_LINE,
  itemsLine,
  pageParagraph,
  PAGE_TITLE,
  REVIEW_ACCOUNT_LINE,
  runDeleteAccount,
  SEND_PROBLEM_TEXT,
  sendDeleteCode,
  SIGN_IN_LINE,
  SIGNED_IN_JUST_NOW_TEXT,
  signedInJustNow,
  TOKENS_LINE,
  WARNING_LINE,
  WHEN_LINE,
  type DeleteProblem,
  type SendProblem,
} from "@/lib/account/delete-state";
import { deleteAccount } from "@/lib/auth/actions";
import { deleteCheckAnswer } from "@/lib/auth/check-answers";
import { markMaybeDeleted } from "@/lib/auth/ended-marker";
import { appCodeSchema } from "@/lib/auth/second-step-state";
import { signInAgainFromForm } from "@/lib/auth/sign-in-again";
import { CODE_FORMAT_MESSAGE, codeSchema, removeCodeSpacing, resendLabel } from "@/lib/auth/sign-in-state";
import { clearAllImportRecords } from "@/lib/import/manifest";
import { markSignedOut } from "@/lib/import/writer";
import { emptyKept } from "@/lib/share/sign-out";

import { BusyLine } from "../busy-line";
import { ReviewAccountLine } from "../review-account-line";
import { useSave } from "../save-provider";
import { ErrorLine, InfoLine } from "../settings/messages";
import { StaleNotice } from "../stale-notice";

// "Delete your account" (USE-105, docs/DESIGN.md "Delete your account"):
// the export first, what goes and when, then a new code from the email. Two
// views on one address. What each answer leads to is in
// src/lib/account/delete-state.ts; the deletion itself is the server
// function `deleteAccount`.
//
// Never in an attribute or a live region: a code, or anything saved. The
// address is page text only.
//
// USE-103: a code request carries the security check's token. Its slot sits
// between each view's upper and lower parts, in the same place in the tree,
// so the widget is never drawn again when the view changes.

const SECTION_LABEL = "text-label font-medium text-muted";
/** A busy button keeps focus: it is marked aria-disabled, never disabled. */
const BUSY = "aria-disabled:bg-disabled aria-disabled:text-muted";
/** Full width on a phone; from 768px as wide as the label plus 20px a side, side by side. */
const PAIR = "md:w-auto! md:px-5";
/** The error area: 12px below the line above. The buttons after it: 24px below that line, or 12px below a message in the area. */
const AREA = "peer mt-3 empty:hidden";
const BUTTONS = "mt-6 flex flex-col gap-3 peer-[:not(:empty)]:mt-3 md:flex-row";

const fetcher = (input: string, init: RequestInit) => fetch(input, init);

/** The fixed text, while the page is read. `backups` as on the page. */
export function DeleteAccountIntro({ backups = false }: { backups?: boolean }) {
  return (
    <div className="px-4 md:px-0">
      <h1 className="mt-6 font-serif text-heading font-medium">{PAGE_TITLE}</h1>
      <p className="mt-3 text-body-sm">{pageParagraph(backups)}</p>
      <div aria-hidden="true" className="mt-8 h-40 rounded-control bg-sunken" />
    </div>
  );
}

type DeleteAccountScreenProps = {
  /** Whose page this is, from the server. Every call the page makes names them. */
  owner: string;
  /** The signed-in address, or null when the session does not say. */
  email: string | null;
  /** How many items the account holds, or null when that could not be read. */
  items: number | null;
  /** Whether the account has an authenticator app: deleting then asks for its code too. */
  authenticator: boolean;
  /** How long before the page was drawn this session signed in with an email code, on the server's clock; null when it did not. */
  emailSignInAge?: number | null;
  /** The security check's site key (USE-103), or null when the deployment has none. */
  checkSiteKey?: string | null;
  /**
   * The shared review account (USE-110), which can't be deleted from the app:
   * view 1's explanation with a line in place of the form. No code is asked
   * for and the security check isn't loaded.
   */
  reviewAccount?: boolean;
  /** Whether this deployment keeps backups (USE-47): the backups line shows only then. */
  backups?: boolean;
  /** For tests: the view to start in. */
  initial?: { view: "code"; sentAt: number; waitSeconds?: number; deleting?: boolean; problem?: DeleteProblem };
};

export function DeleteAccountScreen(props: DeleteAccountScreenProps) {
  const { state, dispatch } = useSave();
  const [notDeleted, setNotDeleted] = useState(false);
  if (state.stale) return <StaleNotice accountNotDeleted={notDeleted} />;
  if (props.reviewAccount) return <ReviewAccount items={props.items} backups={props.backups === true} />;
  return (
    <DeleteAccount
      {...props}
      onAccountChanged={() => {
        setNotDeleted(true);
        dispatch({ type: "account_changed" });
      }}
    />
  );
}

type Sent = { at: number; waitSeconds: number };

/** A problem with "Email me a code" or "Send a new code", and its words. */
type SendTrouble = { problem: SendProblem; text: string };

function DeleteAccount({
  owner,
  email,
  items,
  authenticator,
  emailSignInAge = null,
  checkSiteKey = null,
  backups = false,
  initial,
  onAccountChanged,
}: DeleteAccountScreenProps & { onAccountChanged(): void }) {
  // At most 400px from 768px, left aligned, so it isn't stretched across the 640px column.
  const check = useSecurityCheck(checkSiteKey, "delete_account", "md:max-w-[400px]");
  const [sent, setSent] = useState<Sent | null>(initial ? { at: initial.sentAt, waitSeconds: initial.waitSeconds ?? 60 } : null);
  // "Email me a code" within a minute of an email-code sign-in: view 1 stays and counts down.
  const [signInWait, setSignInWait] = useState<Sent | null>(null);
  const [sending, setSending] = useState(false);
  const [sendProblem, setSendProblem] = useState<SendTrouble | null>(null);
  const [code, setCode] = useState("");
  const [appCode, setAppCode] = useState("");
  const [deleting, setDeleting] = useState(initial?.deleting ?? false);
  const [problem, setProblem] = useState<DeleteProblem | null>(initial?.problem ?? null);
  const [now, setNow] = useState(0);
  // Set at once, before React draws "Sending…" or "Deleting…", so a second press in between sends nothing.
  const working = useRef(false);
  // After a busy notice or a failed request the code stays; the next focus selects it.
  const selectNext = useRef(false);
  const codeField = useRef<HTMLInputElement>(null);
  const appCodeField = useRef<HTMLInputElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const ids = { paragraph: useId() };
  // When the page loaded, on the browser's clock: only the time since is added to the server's sign-in age.
  const loadedAt = useRef<number | null>(null);

  useEffect(() => {
    loadedAt.current = Date.now();
  }, []);

  const counting = sent ?? signInWait;
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [counting]);

  // While "Deleting…" shows, the top bar's links do nothing. The browser's own Back cannot be stopped.
  useEffect(() => {
    if (!deleting) return;
    const onClick = (event: globalThis.MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("header a") : null;
      if (!link) return;
      event.preventDefault();
      event.stopPropagation();
    };
    // Before the app's own handlers, which follow the link.
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [deleting]);

  // Where focus goes after an answer, in the task that draws it (USE-251), and the button kept in view.
  useLayoutEffect(() => {
    if (!problem) return;
    if (problem.place === "code" && problem.kind === "error") codeField.current?.focus();
    // A wrong or busy app code has used up the email code too; the next thing to type is a new app code.
    else if (problem.place === "app_code") appCodeField.current?.focus();
    else {
      deleteButton.current?.focus();
      deleteButton.current?.scrollIntoView({ block: "nearest" });
    }
  }, [problem]);

  // Before the first tick the clock is unset, which counts as the full wait.
  const left = (wait: Sent | null) => (wait ? Math.max(0, wait.waitSeconds - (now > wait.at ? Math.floor((now - wait.at) / 1000) : 0)) : 0);
  const secondsLeft = left(sent);
  const signInWaitLeft = left(signInWait);

  async function send() {
    if (working.current || signInWaitLeft > 0) return;
    const pressedAt = Date.now();
    working.current = true;
    setSending(true);
    setSendProblem(null);
    setSignInWait(null);
    // "Sending…" shows while the security check makes its token.
    const taken = await check.take();
    const answer = await sendDeleteCode(email ?? "", owner, { captchaToken: taken.token });
    working.current = false;
    setSending(false);
    if (answer.sent && answer.withinMinute && !sent && signedInJustNow(emailSignInAge, pressedAt - (loadedAt.current ?? pressedAt))) {
      // The newest code is the one this session signed in with, and it is spent.
      setSignInWait({ at: Date.now(), waitSeconds: answer.waitSeconds });
      return;
    }
    if (answer.sent) {
      // A new code: what was typed for the last one, and its answer, go.
      setSent({ at: Date.now(), waitSeconds: answer.waitSeconds });
      setCode("");
      setAppCode("");
      setProblem(null);
      return;
    }
    if (answer.problem === "account_changed") onAccountChanged();
    else {
      // Refused before the address was read, with no token to send: the
      // browser alone knows why, and says so (USE-103). Otherwise the page's own words.
      const why = answer.problem === "busy" && answer.beforeAddress ? deleteCheckAnswer(taken.missing) : undefined;
      setSendProblem({ problem: answer.problem, text: why ?? SEND_PROBLEM_TEXT[answer.problem] });
    }
  }

  async function confirm() {
    if (working.current || deleting) return;
    setSendProblem(null);
    // Checked here first: nothing is sent for a code of the wrong shape.
    if (!codeSchema.safeParse(code).success) {
      setProblem({ place: "code", kind: "error", text: CODE_FORMAT_MESSAGE });
      return;
    }
    if (authenticator && !appCodeSchema.safeParse(appCode).success) {
      setProblem({ place: "app_code", kind: "error", text: APP_CODE_FORMAT_TEXT });
      return;
    }
    working.current = true;
    setDeleting(true);
    setProblem(null);
    const outcome = await runDeleteAccount({
      call: () => deleteAccount(owner, code, authenticator ? appCode : null),
      check: () => checkSession(fetcher, owner),
      withAppCode: authenticator,
      markSignedOut,
      clearImportRecords: clearAllImportRecords,
      emptyKept: () => emptyKept(owner, "deleted"),
      markMaybeDeleted,
      leave: (path) => window.location.replace(path),
      now: Date.now,
    });
    // The page is on its way to sign-in: "Deleting…" stays until it goes.
    if (outcome === "left") return;
    working.current = false;
    setDeleting(false);
    if (outcome === "account_changed") {
      onAccountChanged();
      return;
    }
    selectNext.current = true;
    // The email code was right and is spent: it can't be used again.
    if (outcome.place === "app_code" && outcome.emailCodeUsed) setCode("");
    setProblem(outcome);
  }

  const selectOnFocus = (event: { currentTarget: HTMLInputElement }) => {
    if (!selectNext.current) return;
    selectNext.current = false;
    event.currentTarget.select();
  };

  if (!sent) {
    return (
      <div className="px-4 md:px-0">
        <Fragment key="ask-upper">
          <h1 className="mt-6 font-serif text-heading font-medium">{PAGE_TITLE}</h1>
          <p className="mt-3 text-body-sm">{pageParagraph(backups)}</p>
          <WhatGoes items={items} backups={backups} />

          <p className="mt-6 text-meta text-muted">
            {email ? (
              <>
                We&apos;ll email a code to <bdi className="wrap-anywhere">{email}</bdi>.
              </>
            ) : (
              <>We&apos;ll email you a code.</>
            )}{" "}
            {CODE_LINE_END}
          </p>
        </Fragment>
        {/* The security check, 16px below the code line, only while Cloudflare shows its box (USE-103). */}
        {check.slot}
        <Fragment key="ask-lower">
          {/* Always present, so a screen reader announces a problem when it appears. */}
          <div role="alert" className={AREA}>
            <KeptMessage waiting={sending} shown={sendProblem}>
              {(trouble) => <SendProblemLines trouble={trouble} />}
            </KeptMessage>
            <KeptMessage waiting={sending} shown={signInWait}>
              {() => (
                <p data-fade-in className="flex items-start gap-2 text-label text-foreground">
                  <BesideLine>
                    <InfoIcon />
                  </BesideLine>
                  <span>{SIGNED_IN_JUST_NOW_TEXT}</span>
                </p>
              )}
            </KeptMessage>
          </div>
          <div className={BUTTONS}>
            {/* Not the danger colour: sending a code deletes nothing. Tabular figures, so the countdown does not jitter. */}
            <Button
              variant="primary"
              onClick={() => void send()}
              aria-disabled={sending || signInWaitLeft > 0 || undefined}
              className={`tabular-nums ${BUSY} ${PAIR}`}
            >
              <KeptSize waiting={sending}>{sending ? "Sending…" : emailMeLabel(signInWaitLeft)}</KeptSize>
            </Button>
            <Link href="/settings" prefetch={false} className={`${BUTTON_LINK.outlined} ${PAIR}`}>
              Cancel
            </Link>
          </div>
          {/* Said once, when the wait ends. The ticking label itself is not announced. */}
          <p role="status" className="sr-only">
            {signInWait && signInWaitLeft === 0 && !sending ? ASK_NOW_TEXT : ""}
          </p>
        </Fragment>
      </div>
    );
  }

  const fieldProblem = (place: "code" | "app_code") => (problem?.place === place ? problem : null);
  const codeProblem = fieldProblem("code");
  const appCodeProblem = fieldProblem("app_code");
  const areaProblem = problem?.place === "area" ? problem : null;
  // The note first, so a screen reader hears an error before the paragraph.
  const describedBy = (id: string, field: { text: string } | null) => [field ? `${id}-note` : null, ids.paragraph].filter(Boolean).join(" ");
  const paragraph = codeParagraph(authenticator);

  return (
    <div className="px-4 md:px-0">
      <Fragment key="code-upper">
        <h1 className="mt-6 font-serif text-heading font-medium">{CODE_TITLE}</h1>
        <p id={ids.paragraph} className="mt-3 text-body-sm">
          {paragraph.before}
          {email ? <bdi className="wrap-anywhere">{email}</bdi> : "your email"}
          {paragraph.after}
        </p>
        <div className="mt-4">
          <TextField
            // A new field for each code sent, so the cursor lands in it again.
            key={sent.at}
            ref={codeField}
            id="delete-code"
            name="code"
            type="text"
            label="10-digit code"
            error={codeProblem?.kind === "error" ? codeProblem.text : undefined}
            answer={codeProblem}
            notice={codeProblem?.kind === "notice" ? codeProblem.text : undefined}
            waiting={deleting}
            value={code}
            // Spaces and invisible characters, typed or pasted, are dropped as
            // they arrive. No maxLength: a paste with a space at either end must
            // not be cut short before they go.
            onChange={(event) => setCode(removeCodeSpacing(event.target.value))}
            onFocus={selectOnFocus}
            aria-describedby={describedBy("delete-code", codeProblem)}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            inputClassName="font-mono text-code tracking-[0.12em]"
          />
        </div>
        {authenticator ? (
          <div className="mt-4">
            <TextField
              key={sent.at}
              ref={appCodeField}
              id="delete-app-code"
              name="app-code"
              type="text"
              label="6-digit code from your authenticator app"
              error={appCodeProblem?.kind === "error" ? appCodeProblem.text : undefined}
              answer={appCodeProblem}
              notice={appCodeProblem?.kind === "notice" ? appCodeProblem.text : undefined}
              waiting={deleting}
              value={appCode}
              onChange={(event) => setAppCode(removeCodeSpacing(event.target.value))}
              onFocus={selectOnFocus}
              inputMode="numeric"
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              inputClassName="font-mono text-code tracking-[0.12em]"
            />
          </div>
        ) : null}
        <p className="mt-4 flex items-start gap-2 text-body-sm font-medium">
          <BesideLine>
            <WarningIcon size={20} />
          </BesideLine>
          <span>{WARNING_LINE}</span>
        </p>
      </Fragment>
      {/* The security check, 16px below the warning line and above the whole button group, at every width (USE-103). */}
      {check.slot}
      <Fragment key="code-lower">
        <div role="alert" className={AREA}>
          {/* "Delete account" takes both messages away at its press, "Send a new code" only its own. */}
          <KeptMessage waiting={deleting} shown={areaProblem}>
            {(area) => (area.info ? <InfoLine>{area.text}</InfoLine> : <Problem text={area.text} signInAgain={area.signInAgain === true} />)}
          </KeptMessage>
          <KeptMessage waiting={deleting || sending} shown={sendProblem}>
            {(trouble) => <SendProblemLines trouble={trouble} />}
          </KeptMessage>
        </div>
        <div className={`${BUTTONS} md:flex-wrap`}>
          <Button ref={deleteButton} variant="danger" onClick={() => void confirm()} aria-disabled={deleting || undefined} className={`${BUSY} ${PAIR}`}>
            <KeptSize waiting={deleting}>{deleting ? "Deleting…" : "Delete account"}</KeptSize>
          </Button>
          {/* Tabular figures, so the button's width does not jitter as the seconds change. */}
          <Button
            variant="outlined"
            onClick={() => {
              if (!deleting && secondsLeft === 0) void send();
            }}
            aria-disabled={deleting || sending || secondsLeft > 0 || undefined}
            className={`tabular-nums aria-disabled:text-muted ${PAIR}`}
          >
            <KeptSize waiting={deleting || sending}>{sending ? "Sending…" : resendLabel(secondsLeft)}</KeptSize>
          </Button>
          <Link
            href="/settings"
            prefetch={false}
            aria-disabled={deleting || undefined}
            onClick={(event: MouseEvent<HTMLAnchorElement>) => {
              if (deleting) event.preventDefault();
            }}
            className={`${BUTTON_LINK.outlined} aria-disabled:text-muted ${PAIR}`}
          >
            Cancel
          </Link>
        </div>
        {/* Said once, when the wait ends. The ticking label itself is not announced. It
            stays through a press, so a refused request that leaves the button usable
            doesn't say it again (USE-103). */}
        <p role="status" className="sr-only">
          {secondsLeft === 0 ? "You can send a new code now." : ""}
        </p>
      </Fragment>
    </div>
  );
}

/**
 * View 1 for the shared review account: what deleting does, as for anyone,
 * with a line in place of the code line, the buttons and the error area,
 * which aren't drawn. The top bar's "Back" is the way out.
 */
function ReviewAccount({ items, backups }: { items: number | null; backups: boolean }) {
  return (
    <div className="px-4 md:px-0">
      <h1 className="mt-6 font-serif text-heading font-medium">{PAGE_TITLE}</h1>
      <p className="mt-3 text-body-sm">{pageParagraph(backups)}</p>
      <ReviewAccountLine text={REVIEW_ACCOUNT_LINE} className="mt-4" />
      <WhatGoes items={items} backups={backups} />
    </div>
  );
}

/** "Keep a copy" and "What is deleted", 32px below what comes before them. `backups` as on the page. */
function WhatGoes({ items, backups }: { items: number | null; backups: boolean }) {
  return (
    <>
      <p className={`mt-8 ${SECTION_LABEL}`}>Keep a copy</p>
      <p className="mt-2 text-body-sm text-muted">{EXPORT_LINE}</p>
      {/* Not prefetched: the export page counts what has been saved as soon as it opens. */}
      <Link href="/export" prefetch={false} className={`mt-3 gap-2 md:w-fit! md:px-5 ${BUTTON_LINK.outlined}`}>
        <DownloadIcon size={20} />
        Download everything
      </Link>

      <p className={`mt-8 ${SECTION_LABEL}`}>What is deleted</p>
      <ul className="mt-2 space-y-3 text-body-sm">
        <Line icon={<ListIcon />}>{itemsLine(items)}</Line>
        <Line icon={<KeyIcon />}>{TOKENS_LINE}</Line>
        <Line icon={<PhoneIcon />}>{SIGN_IN_LINE}</Line>
        <Line icon={<ClockIcon />}>{WHEN_LINE}</Line>
        <Line icon={<InfoIcon />}>{AI_LINE}</Line>
        {backups ? <Line icon={<ClockIcon />}>{BACKUPS_LINE}</Line> : null}
      </ul>
    </>
  );
}

function Line({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      <BesideLine>{icon}</BesideLine>
      <span>{children}</span>
    </li>
  );
}

/** Why "Email me a code" or "Send a new code" sent none. */
function SendProblemLines({ trouble }: { trouble: SendTrouble }) {
  return <Problem text={trouble.text} signInAgain={trouble.problem === "signed_out"} busy={trouble.problem === "session_busy"} />;
}

/** A failure in the error area, and "Sign in again" under it when the session is gone, leading back here. */
/** `busy`: Tuckaway is busy (USE-226), drawn as the notice it is, never as an error. */
function Problem({ text, signInAgain, busy = false }: { text: string; signInAgain: boolean; busy?: boolean }) {
  return (
    <>
      {busy ? <BusyLine>{text}</BusyLine> : <ErrorLine>{text}</ErrorLine>}
      {signInAgain ? (
        <form action={signInAgainFromForm}>
          <input type="hidden" name="next" value={DELETE_ACCOUNT_PATH} />
          <button type="submit" className={TEXT_LINK}>
            Sign in again
          </button>
        </form>
      ) : null}
    </>
  );
}
