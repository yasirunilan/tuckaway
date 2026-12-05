"use client";

import { useSearchParams } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";

import { Button } from "@/components/button";
import { PadlockIcon } from "@/components/icons";
import { TextField } from "@/components/text-field";
import { requestCode, verifyCode } from "@/lib/auth/actions";
import {
  INITIAL_REQUEST_STATE,
  INITIAL_VERIFY_STATE,
  REQUEST_FAILED_MESSAGE,
  RESEND_WAIT_SECONDS,
  type RequestCodeState,
} from "@/lib/auth/sign-in-state";

/** The server's reply, stamped with when it arrived so the resend countdown can start from it. */
type RequestState = RequestCodeState & { receivedAt: number };

const INITIAL_STATE: RequestState = { ...INITIAL_REQUEST_STATE, receivedAt: 0 };

async function requestCodeFromBrowser(previous: RequestState, formData: FormData): Promise<RequestState> {
  try {
    return { ...(await requestCode(previous, formData)), receivedAt: Date.now() };
  } catch {
    // The request never reached the server, so this says nothing about any address.
    return { step: "email", error: REQUEST_FAILED_MESSAGE, receivedAt: Date.now() };
  }
}

function countdown(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function SignInForm() {
  // Passed through as typed; the server checks it before redirecting.
  const next = useSearchParams().get("next") ?? "";
  const [request, requestAction, requesting] = useActionState(requestCodeFromBrowser, INITIAL_STATE);
  const [verify, verifyAction, verifying] = useActionState(verifyCode, INITIAL_VERIFY_STATE);

  // Both fields are controlled so they keep their text when a form is sent.
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  // "Change" goes back to the email step until the server next replies.
  const [changing, setChanging] = useState<RequestState | null>(null);
  const [now, setNow] = useState(0);

  const emailField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);

  const onCodeStep = request.step === "code" && changing !== request;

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
    return (
      <form action={requestAction} noValidate className="mt-10">
        <h1 className="font-serif text-heading font-medium">Sign in</h1>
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
        <Button variant="text" onClick={() => setChanging(request)}>
          Change
        </Button>
      </p>

      <form action={verifyAction} noValidate className="mt-4">
        <input type="hidden" name="email" value={request.email} />
        <input type="hidden" name="next" value={next} />
        <TextField
          ref={codeField}
          id="code"
          name="code"
          type="text"
          label="8-digit code"
          error={verify.error}
          value={code}
          // Spaces typed or pasted are ignored.
          onChange={(event) => setCode(event.target.value.replace(/\s/g, ""))}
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
