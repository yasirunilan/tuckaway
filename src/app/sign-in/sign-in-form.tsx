"use client";

import { useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/button";
import { PadlockIcon } from "@/components/icons";
import { TextField } from "@/components/text-field";
import { verifyCode } from "@/lib/auth/actions";
import { signInNoticeOnce } from "@/lib/auth/ended-marker";
import { requestCode } from "@/lib/auth/request-code";
import {
  codeStepView,
  INITIAL_REQUEST_STATE,
  INITIAL_VERIFY_STATE,
  removeCodeSpacing,
  RESEND_WAIT_SECONDS,
  resendLabel,
  type RequestCodeState,
  type VerifyCodeState,
} from "@/lib/auth/sign-in-state";
import { leadsToShare } from "@/lib/share/sign-in";

import { GoogleButton } from "./google-button";
import { SignInNoticeLine } from "./sign-in-notice";

/**
 * The outcome of a code request, stamped with when it arrived. The stamp
 * starts the resend countdown and names the request, so what was typed and
 * answered for an earlier code can be told apart from the current one.
 */
type RequestState = RequestCodeState & { receivedAt: number };
type VerifyState = VerifyCodeState & { requestId: number };

const INITIAL_STATE: RequestState = { ...INITIAL_REQUEST_STATE, receivedAt: 0 };
const INITIAL_VERIFY: VerifyState = { ...INITIAL_VERIFY_STATE, requestId: 0 };

// The browser asks the sign-in service itself (threat 145); requestCode never throws.
async function requestCodeFromBrowser(_previous: RequestState, formData: FormData): Promise<RequestState> {
  return { ...(await requestCode(formData.get("email"))), receivedAt: Date.now() };
}

// No try/catch here: a correct code ends in a redirect, which Next.js delivers
// as a rejection that must reach the router.
async function verifyCodeFromBrowser(previous: VerifyState, formData: FormData): Promise<VerifyState> {
  const requestId = Number(formData.get("requestId"));
  return { ...(await verifyCode(previous, formData)), requestId };
}

/** The notice never changes while the page is open: there is nothing to subscribe to. */
const noSubscription = () => () => {};

/**
 * `focusEmail`: the email field takes focus as the page loads, after "Use a
 * different account" or "Start again" (USE-49). `google`: this deployment
 * offers "Continue with Google" (USE-119); without it, step 1 is as before.
 */
export function SignInForm({ next, focusEmail = false, google = false }: { next: string; focusEmail?: boolean; google?: boolean }) {
  const [request, requestAction, requesting] = useActionState(requestCodeFromBrowser, INITIAL_STATE);
  const [verify, verifyAction, verifying] = useActionState(verifyCodeFromBrowser, INITIAL_VERIFY);

  // Both fields are controlled so they keep their text when a form is sent.
  const [email, setEmail] = useState("");
  const [typed, setTyped] = useState({ requestId: 0, code: "" });
  // "Change" goes back to the email step until the next code request comes back.
  const [changing, setChanging] = useState<RequestState | null>(null);
  const [now, setNow] = useState(0);
  // The line about a sign-out from elsewhere or everywhere. The server draws
  // none; the browser fills it in once the page has loaded, so it is
  // announced once (SessionSignal removes the markers). Gone once "Send code"
  // is pressed.
  const notice = useSyncExternalStore(noSubscription, signInNoticeOnce, () => null);
  const [noticeGone, setNoticeGone] = useState(false);

  const emailField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);
  const signInButton = useRef<HTMLButtonElement>(null);

  const onCodeStep = request.step === "code" && changing !== request;
  // Reached on the way to a share: one more line says why.
  const fromShare = leadsToShare(next);
  const requestId = request.receivedAt;
  // An old code and its message never show beside a newly sent code.
  const { code, error: codeError, notice: codeNotice, refusal: codeRefusal } = codeStepView(requestId, typed, verify);

  useEffect(() => {
    if (!onCodeStep) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [onCodeStep]);

  // An error puts the cursor back in the field it is about.
  useEffect(() => {
    if (request.step === "email" && request.error) emailField.current?.focus();
  }, [request]);
  // After "Use a different account" or "Start again" the email field takes
  // focus (USE-49). An effect, not autoFocus: it runs once the page is shown,
  // however the router brought it in.
  useEffect(() => {
    if (focusEmail) emailField.current?.focus();
  }, [focusEmail]);
  useEffect(() => {
    if (verify.error) codeField.current?.focus();
    // Busy is not about what was typed: nothing in the field needs changing,
    // and on a phone the keyboard would come back up over the notice. Nor is
    // a stopped account (USE-116).
    else if (verify.notice || verify.refusal) signInButton.current?.focus();
  }, [verify]);

  if (!onCodeStep) {
    const showNotice = notice !== null && !noticeGone;
    return (
      <>
        {/* Filled after the page loads, so its line is announced once. */}
        <div role="status">
          <SignInNoticeLine notice={showNotice ? notice : null} />
        </div>
        <form action={requestAction} onSubmit={() => setNoticeGone(true)} noValidate className={showNotice ? "mt-6" : "mt-10"}>
        <h1 className="font-serif text-heading font-medium">Sign in</h1>
        {fromShare ? <p className="mt-2 text-body-sm text-muted">Sign in to save what you shared. Nothing is saved until you do.</p> : null}
        <div className="mt-6">
          <TextField
            ref={emailField}
            id="email"
            name="email"
            type="email"
            label="Email"
            placeholder="name@example.com"
            helper="We'll email you a 10-digit code. There is no password."
            error={request.step === "email" ? request.error : undefined}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={254}
            required
            autoFocus={changing !== null}
          />
        </div>
        <Button type="submit" variant="primary" disabled={requesting} className="mt-6">
          {requesting ? "Sending…" : "Send code"}
        </Button>
        {google ? (
          <>
            {/* "or" is read; its hairlines are decoration. */}
            <div className="mt-6 flex items-center gap-3 text-meta text-muted">
              <span aria-hidden="true" className="h-px flex-1 bg-border" />
              <span>or</span>
              <span aria-hidden="true" className="h-px flex-1 bg-border" />
            </div>
            <div className="mt-4">
              <GoogleButton next={next} onClick={() => setNoticeGone(true)} />
            </div>
          </>
        ) : null}
        <p className="mt-8 flex items-start gap-2 text-meta text-muted">
          <PadlockIcon className="mt-px" />
          <span>Private by default. Only you can see what you save.</span>
        </p>
        </form>
      </>
    );
  }

  // Before the first tick the clock is unset, which counts as the full wait.
  const elapsed = now > request.receivedAt ? Math.floor((now - request.receivedAt) / 1000) : 0;
  const secondsLeft = Math.max(0, RESEND_WAIT_SECONDS - elapsed);

  return (
    <div className="mt-10">
      <h1 className="font-serif text-heading font-medium">Check your email</h1>
      <p className="mt-4 text-body-sm">{request.message}</p>
      <p className="mt-2 flex flex-wrap items-center gap-x-3 text-body-sm text-muted">
        <span className="break-all">{request.email}</span>
        {/* Underlined because it sits in a line of text and must not rely on colour alone. */}
        <Button variant="text" className="underline underline-offset-2" onClick={() => setChanging(request)}>
          Change
        </Button>
      </p>

      <form action={verifyAction} noValidate className="mt-4">
        <input type="hidden" name="email" value={request.email} />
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
          {verifying ? "Signing in…" : "Sign in"}
        </Button>
      </form>

      <form action={requestAction} className="mt-3">
        <input type="hidden" name="email" value={request.email} />
        {/* Tabular figures, so the button's width does not jitter as the seconds change. */}
        <Button type="submit" variant="outlined" disabled={requesting || secondsLeft > 0} className="tabular-nums">
          {requesting ? "Sending…" : resendLabel(secondsLeft)}
        </Button>
        {/* Said once, when the wait ends. The ticking label itself is not announced. */}
        <p role="status" className="sr-only">
          {secondsLeft === 0 && !requesting ? "You can send a new code now." : ""}
        </p>
      </form>
    </div>
  );
}
