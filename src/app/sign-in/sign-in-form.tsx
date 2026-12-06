"use client";

import { useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/button";
import { PadlockIcon } from "@/components/icons";
import { TextField } from "@/components/text-field";
import { requestCode, verifyCode } from "@/lib/auth/actions";
import { signInNoticeOnce } from "@/lib/auth/ended-marker";
import {
  codeStepView,
  INITIAL_REQUEST_STATE,
  INITIAL_VERIFY_STATE,
  REQUEST_FAILED_MESSAGE,
  RESEND_WAIT_SECONDS,
  type RequestCodeState,
  type VerifyCodeState,
} from "@/lib/auth/sign-in-state";
import { leadsToShare } from "@/lib/share/sign-in";

import { SignInNoticeLine } from "./sign-in-notice";

/**
 * The server's reply, stamped with when it arrived. The stamp starts the
 * resend countdown and names the request, so what was typed and answered for
 * an earlier code can be told apart from the current one.
 */
type RequestState = RequestCodeState & { receivedAt: number };
type VerifyState = VerifyCodeState & { requestId: number };

const INITIAL_STATE: RequestState = { ...INITIAL_REQUEST_STATE, receivedAt: 0 };
const INITIAL_VERIFY: VerifyState = { ...INITIAL_VERIFY_STATE, requestId: 0 };

async function requestCodeFromBrowser(previous: RequestState, formData: FormData): Promise<RequestState> {
  try {
    return { ...(await requestCode(previous, formData)), receivedAt: Date.now() };
  } catch {
    // The request never reached the server, so this says nothing about any address.
    return { step: "email", error: REQUEST_FAILED_MESSAGE, receivedAt: Date.now() };
  }
}

// No try/catch here: a correct code ends in a redirect, which Next.js delivers
// as a rejection that must reach the router.
async function verifyCodeFromBrowser(previous: VerifyState, formData: FormData): Promise<VerifyState> {
  const requestId = Number(formData.get("requestId"));
  return { ...(await verifyCode(previous, formData)), requestId };
}

/** The notice never changes while the page is open: there is nothing to subscribe to. */
const noSubscription = () => () => {};

function countdown(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function SignInForm({ next }: { next: string }) {
  const [request, requestAction, requesting] = useActionState(requestCodeFromBrowser, INITIAL_STATE);
  const [verify, verifyAction, verifying] = useActionState(verifyCodeFromBrowser, INITIAL_VERIFY);

  // Both fields are controlled so they keep their text when a form is sent.
  const [email, setEmail] = useState("");
  const [typed, setTyped] = useState({ requestId: 0, code: "" });
  // "Change" goes back to the email step until the server next replies.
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

  const onCodeStep = request.step === "code" && changing !== request;
  // Reached on the way to a share: one more line says why.
  const fromShare = leadsToShare(next);
  const requestId = request.receivedAt;
  // An old code and its error never show beside a newly sent code.
  const { code, error: codeError } = codeStepView(requestId, typed, verify);

  useEffect(() => {
    if (!onCodeStep) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [onCodeStep]);

  // An error puts the cursor back in the field it is about.
  useEffect(() => {
    if (request.step === "email" && request.error) emailField.current?.focus();
  }, [request]);
  useEffect(() => {
    if (verify.error) codeField.current?.focus();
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
            helper="We'll email you an 8-digit code. There is no password."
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
          label="8-digit code"
          error={codeError}
          value={code}
          // Spaces typed or pasted are ignored.
          onChange={(event) => setTyped({ requestId, code: event.target.value.replace(/\s/g, "") })}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          required
          autoFocus
          inputClassName="font-mono text-code tracking-[0.12em]"
        />
        <Button type="submit" variant="primary" disabled={verifying} className="mt-6">
          {verifying ? "Signing in…" : "Sign in"}
        </Button>
      </form>

      <form action={requestAction} className="mt-3">
        <input type="hidden" name="email" value={request.email} />
        <Button type="submit" variant="outlined" disabled={requesting || secondsLeft > 0}>
          {requesting ? "Sending…" : secondsLeft > 0 ? `Send a new code in ${countdown(secondsLeft)}` : "Send a new code"}
        </Button>
        {/* Said once, when the wait ends. The ticking label itself is not announced. */}
        <p role="status" className="sr-only">
          {secondsLeft === 0 && !requesting ? "You can send a new code now." : ""}
        </p>
      </form>
    </div>
  );
}
