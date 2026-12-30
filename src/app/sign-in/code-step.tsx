"use client";

import { useActionState, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button } from "@/components/button";
import { ClockIcon, ErrorIcon, InfoIcon } from "@/components/icons";
import { TextField } from "@/components/text-field";
import { verifyCode } from "@/lib/auth/actions";
import type { RefusedAnswer } from "@/lib/auth/check-answers";
import { codeStepView, INITIAL_VERIFY_STATE, removeCodeSpacing, RESEND_WAIT_SECONDS, resendLabel, type VerifyCodeState } from "@/lib/auth/sign-in-state";

type VerifyState = VerifyCodeState & { requestId: number };

const INITIAL_VERIFY: VerifyState = { ...INITIAL_VERIFY_STATE, requestId: 0 };

/** A busy button keeps focus: it is marked aria-disabled, never disabled. */
const BUSY = "aria-disabled:bg-disabled aria-disabled:text-muted";

// No try/catch here: a correct code ends in a redirect, which Next.js delivers
// as a rejection that must reach the router.
async function verifyCodeFromBrowser(previous: VerifyState, formData: FormData): Promise<VerifyState> {
  const requestId = Number(formData.get("requestId"));
  return { ...(await verifyCode(previous, formData)), requestId };
}

/**
 * The code step, shared by sign-in (USE-12) and the create-account step
 * (USE-106), which differ only in the words given here: from the heading to
 * the code's own button. "Send a new code" is `ResendCode`, drawn after it
 * with the security check's slot between the two (USE-103), so the slot
 * stays where it is when the step changes. `receivedAt` is when the current
 * code request was answered: it names the request, so what was typed and
 * answered for an earlier code can be told apart from the current one.
 */
export function CodeStep({
  email,
  receivedAt,
  next,
  message,
  spamLine,
  submitLabel,
  busyLabel,
  onChange,
}: {
  email: string;
  receivedAt: number;
  next: string;
  message: string;
  spamLine?: ReactNode;
  submitLabel: string;
  busyLabel: string;
  onChange: () => void;
}) {
  const [verify, verifyAction, verifying] = useActionState(verifyCodeFromBrowser, INITIAL_VERIFY);
  const [typed, setTyped] = useState({ requestId: 0, code: "" });
  const codeField = useRef<HTMLInputElement>(null);
  const signInButton = useRef<HTMLButtonElement>(null);
  // Set at the press, before React draws the busy label. The button is only
  // marked busy, so a press, Space or Enter on it, or Enter in the field
  // would still submit the form: this stops each of them until the answer.
  const checking = useRef(false);

  // Before the answer is painted, so a press as soon as it shows is heard.
  useLayoutEffect(() => {
    if (!verifying) checking.current = false;
  }, [verifying, verify]);

  const requestId = receivedAt;
  // An old code and its message never show beside a newly sent code.
  const { code, error: codeError, notice: codeNotice, refusal: codeRefusal, info: codeInfo } = codeStepView(requestId, typed, verify);

  useEffect(() => {
    if (verify.error) codeField.current?.focus();
    // Busy is not about what was typed: nothing in the field needs changing,
    // and on a phone the keyboard would come back up over the notice. Nor is
    // a stopped account (USE-116), nor no room for a new one (USE-106).
    else if (verify.notice || verify.refusal || verify.info) signInButton.current?.focus();
  }, [verify]);

  return (
    <div className="mt-10">
      <h1 className="font-serif text-heading font-medium">Check your email</h1>
      <p className="mt-4 text-body-sm">{message}</p>
      {spamLine}
      <p className="mt-2 flex flex-wrap items-center gap-x-3 text-body-sm text-muted">
        <span className="break-all">{email}</span>
        {/* Underlined because it sits in a line of text and must not rely on colour alone. */}
        <Button variant="text" className="underline underline-offset-2" onClick={onChange}>
          Change
        </Button>
      </p>

      <form
        action={verifyAction}
        onSubmit={(event) => {
          // React sends nothing for a submit whose default was prevented.
          if (checking.current || verifying) event.preventDefault();
          else checking.current = true;
        }}
        noValidate
        className="mt-4"
      >
        <input type="hidden" name="email" value={email} />
        <input type="hidden" name="next" value={next} />
        <input type="hidden" name="requestId" value={requestId} />
        <TextField
          // A new field for each code sent, so the cursor lands in it again.
          key={requestId}
          ref={codeField}
          id="code"
          name="code"
          type="text"
          label="10-digit code"
          error={codeError}
          answer={verify}
          notice={codeNotice}
          refusal={codeRefusal}
          info={codeInfo}
          value={code}
          // Spaces and invisible characters, typed or pasted, are dropped as
          // they arrive. No maxLength: a paste with a space at either end must
          // not be cut short before they go.
          onChange={(event) => setTyped({ requestId, code: removeCodeSpacing(event.target.value) })}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          required
          autoFocus
          inputClassName="font-mono text-code tracking-[0.12em]"
        />
        {/* Marked busy, never disabled, so focus stays on it while the code is checked. */}
        <Button ref={signInButton} type="submit" variant="primary" aria-disabled={verifying || undefined} className={`mt-6 ${BUSY}`}>
          {verifying ? busyLabel : submitLabel}
        </Button>
      </form>
    </div>
  );
}

/**
 * "Send a new code", and what follows it on the code step. `waitFrom` starts
 * the wait between codes: when the current code was asked for, or when a
 * request was last turned away as "later" (USE-103). `answer` is the reply to
 * a refused request (docs/DESIGN.md, "Security check (USE-103)", section 5),
 * shown 8px below the button until the next press. The button is never
 * `disabled`, only marked so, so it keeps focus through the wait and the
 * answer; a press then sends nothing. `resendAction` asks for a new code for
 * `email`; it is the page's own.
 */
export function ResendCode({
  email,
  waitFrom,
  resendAction,
  resending,
  answer,
  footer,
}: {
  email: string;
  waitFrom: number;
  resendAction: (formData: FormData) => void;
  resending: boolean;
  answer?: RefusedAnswer;
  footer?: ReactNode;
}) {
  const [now, setNow] = useState(0);
  // The answer goes as soon as the button is pressed again.
  const [pressedAfter, setPressedAfter] = useState<RefusedAnswer | null>(null);
  // Set at the press, before React draws "Sending…". The button is only
  // marked busy, so a second press, Space or Enter on it would still send
  // the form: this stops each of them until the answer (USE-288).
  const pressed = useRef(false);

  // Before the answer is painted, so a press as soon as it shows is heard.
  useLayoutEffect(() => {
    if (!resending) pressed.current = false;
  }, [resending, waitFrom, answer]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);

  // Before the first tick the clock is unset, which counts as the full wait.
  const elapsed = now > waitFrom ? Math.floor((now - waitFrom) / 1000) : 0;
  const secondsLeft = Math.max(0, RESEND_WAIT_SECONDS - elapsed);
  const unavailable = resending || secondsLeft > 0;
  const shown = answer && pressedAfter !== answer ? answer : undefined;

  return (
    <>
      <form
        action={resendAction}
        onSubmit={(event) => {
          // Waiting or busy: a press sends nothing.
          if (pressed.current || unavailable) return event.preventDefault();
          pressed.current = true;
          if (answer) setPressedAfter(answer);
        }}
        className="mt-3"
      >
        <input type="hidden" name="email" value={email} />
        <input type="hidden" name="intent" value="resend" />
        {/* Tabular figures, so the button's width does not jitter as the seconds change. */}
        <Button type="submit" variant="outlined" aria-disabled={unavailable || undefined} className="tabular-nums aria-disabled:text-muted">
          {resending ? "Sending…" : resendLabel(secondsLeft)}
        </Button>
        {/* Always present, so the answer is announced once when it appears. */}
        <div role="alert" className="empty:hidden">
          {shown ? <AnswerLine answer={shown} /> : null}
        </div>
        {/* Said once, when the wait ends. The ticking label itself is not announced. It
            stays through a press, so a refused request that leaves the button usable
            doesn't say it again (USE-103). */}
        <p role="status" className="sr-only">
          {secondsLeft === 0 ? "You can send a new code now." : ""}
        </p>
      </form>
      {footer}
    </>
  );
}

/** One of the Text field's answer looks, on its own line (docs/DESIGN.md, "Security check (USE-103)", section 5). */
function AnswerLine({ answer }: { answer: RefusedAnswer }) {
  const look = { notice: "text-pending", info: "text-foreground", refusal: "text-danger" }[answer.kind];
  const Icon = { notice: ClockIcon, info: InfoIcon, refusal: ErrorIcon }[answer.kind];
  return (
    <p data-fade-in className={`mt-2 flex items-start gap-2 text-label ${look}`}>
      <BesideLine>
        <Icon />
      </BesideLine>
      <span className="min-w-0 wrap-break-word">{answer.text}</span>
    </p>
  );
}
