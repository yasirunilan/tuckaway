"use client";

import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/button";
import { TextField } from "@/components/text-field";
import { verifyCode } from "@/lib/auth/actions";
import { codeStepView, INITIAL_VERIFY_STATE, removeCodeSpacing, RESEND_WAIT_SECONDS, resendLabel, type VerifyCodeState } from "@/lib/auth/sign-in-state";

type VerifyState = VerifyCodeState & { requestId: number };

const INITIAL_VERIFY: VerifyState = { ...INITIAL_VERIFY_STATE, requestId: 0 };

// No try/catch here: a correct code ends in a redirect, which Next.js delivers
// as a rejection that must reach the router.
async function verifyCodeFromBrowser(previous: VerifyState, formData: FormData): Promise<VerifyState> {
  const requestId = Number(formData.get("requestId"));
  return { ...(await verifyCode(previous, formData)), requestId };
}

/**
 * The code step, shared by sign-in (USE-12) and the create-account step
 * (USE-106), which differ only in the words given here. `receivedAt` is when
 * the current code request was answered: it starts the resend countdown and
 * names the request, so what was typed and answered for an earlier code can
 * be told apart from the current one. `resendAction` asks for a new code for
 * `email`; it is the page's own.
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
  resendAction,
  resending,
  footer,
}: {
  email: string;
  receivedAt: number;
  next: string;
  message: string;
  spamLine?: ReactNode;
  submitLabel: string;
  busyLabel: string;
  onChange: () => void;
  resendAction: (formData: FormData) => void;
  resending: boolean;
  footer?: ReactNode;
}) {
  const [verify, verifyAction, verifying] = useActionState(verifyCodeFromBrowser, INITIAL_VERIFY);
  const [typed, setTyped] = useState({ requestId: 0, code: "" });
  const [now, setNow] = useState(0);
  const codeField = useRef<HTMLInputElement>(null);
  const signInButton = useRef<HTMLButtonElement>(null);

  const requestId = receivedAt;
  // An old code and its message never show beside a newly sent code.
  const { code, error: codeError, notice: codeNotice, refusal: codeRefusal, info: codeInfo } = codeStepView(requestId, typed, verify);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (verify.error) codeField.current?.focus();
    // Busy is not about what was typed: nothing in the field needs changing,
    // and on a phone the keyboard would come back up over the notice. Nor is
    // a stopped account (USE-116), nor no room for a new one (USE-106).
    else if (verify.notice || verify.refusal || verify.info) signInButton.current?.focus();
  }, [verify]);

  // Before the first tick the clock is unset, which counts as the full wait.
  const elapsed = now > receivedAt ? Math.floor((now - receivedAt) / 1000) : 0;
  const secondsLeft = Math.max(0, RESEND_WAIT_SECONDS - elapsed);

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

      <form action={verifyAction} noValidate className="mt-4">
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
        <Button ref={signInButton} type="submit" variant="primary" disabled={verifying} className="mt-6">
          {verifying ? busyLabel : submitLabel}
        </Button>
      </form>

      <form action={resendAction} className="mt-3">
        <input type="hidden" name="email" value={email} />
        {/* Tabular figures, so the button's width does not jitter as the seconds change. */}
        <Button type="submit" variant="outlined" disabled={resending || secondsLeft > 0} className="tabular-nums">
          {resending ? "Sending…" : resendLabel(secondsLeft)}
        </Button>
        {/* Said once, when the wait ends. The ticking label itself is not announced. */}
        <p role="status" className="sr-only">
          {secondsLeft === 0 && !resending ? "You can send a new code now." : ""}
        </p>
      </form>
      {footer}
    </div>
  );
}
