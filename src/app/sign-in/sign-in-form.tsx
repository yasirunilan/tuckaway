"use client";

import { useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/button";
import { PadlockIcon } from "@/components/icons";
import { TextField } from "@/components/text-field";
import { signInNoticeOnce } from "@/lib/auth/ended-marker";
import { requestCode } from "@/lib/auth/request-code";
import { safeNextPath, signUpPathFor } from "@/lib/auth/routes";
import { INITIAL_REQUEST_STATE, type RequestCodeState } from "@/lib/auth/sign-in-state";
import { PRIVACY_LINE } from "@/lib/auth/sign-up-state";
import { leadsToShare } from "@/lib/share/sign-in";

import { AccountLine } from "./account-line";
import { CodeStep } from "./code-step";
import { GoogleButton } from "./google-button";
import { SignInNoticeLine } from "./sign-in-notice";

/**
 * The outcome of a code request, stamped with when it arrived. The stamp
 * starts the resend countdown and names the request, so what was typed and
 * answered for an earlier code can be told apart from the current one.
 */
type RequestState = RequestCodeState & { receivedAt: number };

const INITIAL_STATE: RequestState = { ...INITIAL_REQUEST_STATE, receivedAt: 0 };

// The browser asks the sign-in service itself (threat 145); requestCode never throws.
async function requestCodeFromBrowser(_previous: RequestState, formData: FormData): Promise<RequestState> {
  return { ...(await requestCode(formData.get("email"))), receivedAt: Date.now() };
}

/** The notice never changes while the page is open: there is nothing to subscribe to. */
const noSubscription = () => () => {};

/**
 * `focusEmail`: the email field takes focus as the page loads, after "Use a
 * different account" or "Start again" (USE-49). `google`: this deployment
 * offers "Continue with Google" (USE-119); without it, step 1 is as before.
 * `signUps`: sign-ups are open (USE-106), so both steps end with "New to
 * Tuckaway? Create an account"; closed, the page is as before.
 */
export function SignInForm({ next, focusEmail = false, google = false, signUps = false }: { next: string; focusEmail?: boolean; google?: boolean; signUps?: boolean }) {
  const [request, requestAction, requesting] = useActionState(requestCodeFromBrowser, INITIAL_STATE);

  // The field is controlled so it keeps its text when the form is sent.
  const [email, setEmail] = useState("");
  // "Change" goes back to the email step until the next code request comes back.
  const [changing, setChanging] = useState<RequestState | null>(null);
  // The line about a sign-out from elsewhere or everywhere. The server draws
  // none; the browser fills it in once the page has loaded, so it is
  // announced once (SessionSignal removes the markers). Gone once "Send code"
  // is pressed.
  const notice = useSyncExternalStore(noSubscription, signInNoticeOnce, () => null);
  const [noticeGone, setNoticeGone] = useState(false);

  const emailField = useRef<HTMLInputElement>(null);

  const onCodeStep = request.step === "code" && changing !== request;
  // Reached on the way to a share: one more line says why.
  const fromShare = leadsToShare(next);
  // Shown only while sign-ups are open. It keeps `next` and never the address.
  const accountLine = signUps ? <AccountLine words="New to Tuckaway?" link="Create an account" href={signUpPathFor(safeNextPath(next))} /> : null;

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

  if (!onCodeStep) {
    const showNotice = notice !== null && !noticeGone;
    return (
      <>
        {/* Filled after the page loads, so its line is announced once. */}
        <div role="status">
          <SignInNoticeLine notice={showNotice ? notice : null} signUps={signUps} />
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
        {accountLine}
        <p className="mt-8 flex items-start gap-2 text-meta text-muted">
          <PadlockIcon className="mt-px" />
          <span>{PRIVACY_LINE}</span>
        </p>
        </form>
      </>
    );
  }

  if (request.step !== "code") return null;
  return (
    <CodeStep
      email={request.email}
      receivedAt={request.receivedAt}
      next={next}
      message={request.message}
      submitLabel="Sign in"
      busyLabel="Signing in…"
      onChange={() => setChanging(request)}
      resendAction={requestAction}
      resending={requesting}
      footer={accountLine}
    />
  );
}
