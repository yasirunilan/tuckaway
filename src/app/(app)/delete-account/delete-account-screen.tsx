"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { Button, BUTTON_LINK, TEXT_LINK } from "@/components/button";
import { ClockIcon, DownloadIcon, InfoIcon, KeyIcon, ListIcon, PhoneIcon, WarningIcon } from "@/components/icons";
import { TextField } from "@/components/text-field";
import {
  AI_LINE,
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
  PAGE_PARAGRAPH,
  PAGE_TITLE,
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
import { markMaybeDeleted } from "@/lib/auth/ended-marker";
import { appCodeSchema } from "@/lib/auth/second-step-state";
import { signInAgainFromForm } from "@/lib/auth/sign-in-again";
import { CODE_FORMAT_MESSAGE, codeSchema, removeCodeSpacing, resendLabel } from "@/lib/auth/sign-in-state";
import { clearAllImportRecords } from "@/lib/import/manifest";
import { markSignedOut } from "@/lib/import/writer";

import { StaleNotice } from "../item-list";
import { useSave } from "../save-provider";
import { ErrorLine } from "../settings/messages";

// "Delete your account" (USE-105, docs/DESIGN.md "Delete your account"):
// the export first, what goes and when, then a new code from the email. Two
// views on one address. What each answer leads to is in
// src/lib/account/delete-state.ts; the deletion itself is the server
// function `deleteAccount`.
//
// Never in an attribute or a live region: a code, or anything saved. The
// address is page text only.

const SECTION_LABEL = "border-b border-border pb-2 text-caps font-medium tracking-[0.06em] text-muted uppercase";
/** A busy button keeps focus: it is marked aria-disabled, never disabled. */
const BUSY = "aria-disabled:bg-disabled aria-disabled:text-muted";
/** Full width on a phone; from 768px as wide as the label plus 20px a side, side by side. */
const PAIR = "md:w-auto! md:px-5";
/** The error area: 12px below the line above. The buttons after it: 24px below that line, or 12px below a message in the area. */
const AREA = "peer mt-3 empty:hidden";
const BUTTONS = "mt-6 flex flex-col gap-3 peer-[:not(:empty)]:mt-3 md:flex-row";

const fetcher = (input: string, init: RequestInit) => fetch(input, init);

/** The fixed text, while the page is read. */
export function DeleteAccountIntro() {
  return (
    <div className="px-4 md:px-0">
      <h1 className="mt-6 font-serif text-heading font-medium">{PAGE_TITLE}</h1>
      <p className="mt-3 text-body-sm">{PAGE_PARAGRAPH}</p>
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
  /** For tests: the view to start in. */
  initial?: { view: "code"; sentAt: number; waitSeconds?: number; deleting?: boolean; problem?: DeleteProblem };
};

export function DeleteAccountScreen(props: DeleteAccountScreenProps) {
  const { state, dispatch } = useSave();
  const [notDeleted, setNotDeleted] = useState(false);
  if (state.stale) return <StaleNotice accountNotDeleted={notDeleted} />;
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

function DeleteAccount({ owner, email, items, authenticator, emailSignInAge = null, initial, onAccountChanged }: DeleteAccountScreenProps & { onAccountChanged(): void }) {
  const [sent, setSent] = useState<Sent | null>(initial ? { at: initial.sentAt, waitSeconds: initial.waitSeconds ?? 60 } : null);
  // "Email me a code" within a minute of an email-code sign-in: view 1 stays and counts down.
  const [signInWait, setSignInWait] = useState<Sent | null>(null);
  const [sending, setSending] = useState(false);
  const [sendProblem, setSendProblem] = useState<SendProblem | null>(null);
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

  // Where focus goes after an answer, and the button kept in view.
  useEffect(() => {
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
    const answer = await sendDeleteCode(email ?? "", owner);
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
    else setSendProblem(answer.problem);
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
      markSignedOut,
      clearImportRecords: clearAllImportRecords,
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
        <h1 className="mt-6 font-serif text-heading font-medium">{PAGE_TITLE}</h1>
        <p className="mt-3 text-body-sm">{PAGE_PARAGRAPH}</p>

        <p className={`mt-8 ${SECTION_LABEL}`}>Keep a copy</p>
        <p className="mt-4 text-body-sm text-muted">{EXPORT_LINE}</p>
        {/* Not prefetched: the export page counts what has been saved as soon as it opens. */}
        <Link href="/export" prefetch={false} className={`mt-3 gap-2 md:w-fit! md:px-5 ${BUTTON_LINK.outlined}`}>
          <DownloadIcon size={20} />
          Download everything
        </Link>

        <p className={`mt-8 ${SECTION_LABEL}`}>What is deleted</p>
        <ul className="mt-4 space-y-3 text-body-sm">
          <Line icon={<ListIcon className="mt-0.5" />}>{itemsLine(items)}</Line>
          <Line icon={<KeyIcon className="mt-0.5" />}>{TOKENS_LINE}</Line>
          <Line icon={<PhoneIcon className="mt-0.5" />}>{SIGN_IN_LINE}</Line>
          <Line icon={<ClockIcon className="mt-0.5" />}>{WHEN_LINE}</Line>
          <Line icon={<InfoIcon className="mt-0.5" />}>{AI_LINE}</Line>
        </ul>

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
        {/* Always present, so a screen reader announces a problem when it appears. */}
        <div role="alert" className={AREA}>
          {sendProblem ? <Problem text={SEND_PROBLEM_TEXT[sendProblem]} signInAgain={sendProblem === "signed_out"} /> : null}
          {signInWait ? (
            <p className="flex items-start gap-2 text-label text-foreground">
              <InfoIcon className="mt-0.5" />
              <span>{SIGNED_IN_JUST_NOW_TEXT}</span>
            </p>
          ) : null}
        </div>
        <div className={BUTTONS}>
          {/* Not the danger colour: sending a code deletes nothing. Tabular figures, so the countdown does not jitter. */}
          <Button
            variant="primary"
            onClick={() => void send()}
            aria-disabled={sending || signInWaitLeft > 0 || undefined}
            className={`tabular-nums ${BUSY} ${PAIR}`}
          >
            {sending ? "Sending…" : emailMeLabel(signInWaitLeft)}
          </Button>
          <Link href="/settings" prefetch={false} className={`${BUTTON_LINK.outlined} ${PAIR}`}>
            Cancel
          </Link>
        </div>
        {/* Said once, when the wait ends. The ticking label itself is not announced. */}
        <p role="status" className="sr-only">
          {signInWait && signInWaitLeft === 0 && !sending ? ASK_NOW_TEXT : ""}
        </p>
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
          notice={codeProblem?.kind === "notice" ? codeProblem.text : undefined}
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
            notice={appCodeProblem?.kind === "notice" ? appCodeProblem.text : undefined}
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
        <WarningIcon size={20} />
        <span>{WARNING_LINE}</span>
      </p>
      <div role="alert" className={AREA}>
        {areaProblem ? <Problem text={areaProblem.text} signInAgain={areaProblem.signInAgain === true} /> : null}
        {sendProblem ? <Problem text={SEND_PROBLEM_TEXT[sendProblem]} signInAgain={sendProblem === "signed_out"} /> : null}
      </div>
      <div className={`${BUTTONS} md:flex-wrap`}>
        <Button ref={deleteButton} variant="danger" onClick={() => void confirm()} aria-disabled={deleting || undefined} className={`${BUSY} ${PAIR}`}>
          {deleting ? "Deleting…" : "Delete account"}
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
          {sending ? "Sending…" : resendLabel(secondsLeft)}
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
      {/* Said once, when the wait ends. The ticking label itself is not announced. */}
      <p role="status" className="sr-only">
        {secondsLeft === 0 && !sending ? "You can send a new code now." : ""}
      </p>
    </div>
  );
}

function Line({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      {icon}
      <span>{children}</span>
    </li>
  );
}

/** A failure in the error area, and "Sign in again" under it when the session is gone, leading back here. */
function Problem({ text, signInAgain }: { text: string; signInAgain: boolean }) {
  return (
    <>
      <ErrorLine>{text}</ErrorLine>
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
