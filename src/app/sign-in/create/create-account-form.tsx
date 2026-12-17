"use client";

import { useActionState, useEffect, useRef, useState } from "react";

import { Button, FOCUS } from "@/components/button";
import { Checkbox } from "@/components/checkbox";
import { ExternalLinkIcon, InfoIcon, PadlockIcon } from "@/components/icons";
import { TextField } from "@/components/text-field";
import { requestCode } from "@/lib/auth/request-code";
import { safeNextPath, signInPathFor } from "@/lib/auth/routes";
import { emailSchema, INVALID_EMAIL_MESSAGE, REQUEST_FAILED_MESSAGE } from "@/lib/auth/sign-in-state";
import { startSignUp } from "@/lib/auth/sign-up-actions";
import {
  AGREE_LABEL,
  AGREE_VALUE,
  EMAIL_SHARE_REASONS,
  fullParagraph,
  MUST_AGREE_MESSAGE,
  PRIVACY_LINE,
  SIGN_UP_CODE_MESSAGE,
  SIGN_UP_SPAM_LINE,
  type SignUpReply,
} from "@/lib/auth/sign-up-state";
import { leadsToShare } from "@/lib/share/sign-in";

import { AccountLine } from "../account-line";
import { CodeStep } from "../code-step";
import { ClosedView, FullView } from "./closed-view";

// The create-account step (USE-106, docs/DESIGN.md "Create an account").
// "Send code" checks the field and the box here first, then asks the server
// function, which makes the account if it may; then the browser asks the
// sign-in service for the code itself, as sign-in does (threat 145). Every
// address reaches the same code step. Only closed, full for now (USE-104),
// and a request that never got through, differ, and those are the same for
// everyone.

type View =
  | { view: "form"; emailError?: string; agreeError?: string }
  | { view: "code"; email: string; receivedAt: number }
  | { view: "closed" }
  | { view: "full"; paragraph: string };

const INITIAL: View = { view: "form" };

// A new object each time, so the effect that moves focus runs again.
const neverGotThrough = (): View => ({ view: "form", emailError: REQUEST_FAILED_MESSAGE });

function formView(reply: Extract<SignUpReply, { step: "form" }>): View {
  return {
    view: "form",
    emailError: reply.errors.includes("invalid_email") ? INVALID_EMAIL_MESSAGE : undefined,
    agreeError: reply.errors.includes("must_agree") ? MUST_AGREE_MESSAGE : undefined,
  };
}

/** Asks the sign-in service for a code for `email`, from the browser. Never throws. */
async function askForCode(email: string): Promise<View> {
  const asked = await requestCode(email);
  return asked.step === "code" ? { view: "code", email: asked.email, receivedAt: Date.now() } : neverGotThrough();
}

async function send(previous: View, formData: FormData): Promise<View> {
  // "Send a new code" on the code step: only a new code, for the same address.
  if (formData.get("intent") === "resend" && previous.view === "code") return askForCode(previous.email);

  const email = emailSchema.safeParse(formData.get("email"));
  const agreed = formData.get("agree") === AGREE_VALUE;
  if (!email.success || !agreed) {
    return { view: "form", emailError: email.success ? undefined : INVALID_EMAIL_MESSAGE, agreeError: agreed ? undefined : MUST_AGREE_MESSAGE };
  }

  let reply: SignUpReply;
  try {
    reply = await startSignUp(null, formData);
  } catch {
    return neverGotThrough();
  }
  if (reply.step === "form") return formView(reply);
  if (reply.step === "refused") {
    // The words are worked out here, in the browser, so the time in them is the reader's own.
    if ("resetsAt" in reply && EMAIL_SHARE_REASONS.includes(reply.reason)) return { view: "full", paragraph: fullParagraph(reply.reason, reply.resetsAt, Date.now()) };
    return { view: "closed" };
  }
  if (reply.step === "failed") return neverGotThrough();
  return askForCode(reply.email);
}

export function CreateAccountForm({ next, termsUrl, privacyUrl, termsVersion }: { next: string; termsUrl: string; privacyUrl: string; termsVersion: string }) {
  const [state, action, sending] = useActionState(send, INITIAL);
  // Both are kept when "Change" goes back from the code step.
  const [email, setEmail] = useState("");
  const [agreed, setAgreed] = useState(false);
  // "Change" shows the form again until the next answer comes back.
  const [changing, setChanging] = useState<View | null>(null);
  // The box's error clears as soon as the box is ticked.
  const [agreeErrorGone, setAgreeErrorGone] = useState<View | null>(null);

  const emailField = useRef<HTMLInputElement>(null);
  const agreeBox = useRef<HTMLInputElement>(null);
  const closedHeading = useRef<HTMLHeadingElement>(null);

  const fromShare = leadsToShare(next);
  const signIn = signInPathFor(safeNextPath(next));

  // An error moves focus to what it is about: the field first, when both are wrong.
  useEffect(() => {
    if (state.view === "form" && state.emailError) emailField.current?.focus();
    else if (state.view === "form" && state.agreeError) agreeBox.current?.focus();
    else if (state.view === "closed" || state.view === "full") closedHeading.current?.focus();
  }, [state]);

  if (state.view === "closed") return <ClosedView next={next} headingRef={closedHeading} />;
  if (state.view === "full") return <FullView paragraph={state.paragraph} next={next} headingRef={closedHeading} />;

  if (state.view === "code" && changing !== state) {
    return (
      <CodeStep
        email={state.email}
        receivedAt={state.receivedAt}
        next={next}
        message={SIGN_UP_CODE_MESSAGE}
        spamLine={
          <p className="mt-2 flex items-start gap-2 text-meta text-muted">
            <InfoIcon className="mt-px" />
            <span>{SIGN_UP_SPAM_LINE}</span>
          </p>
        }
        submitLabel="Continue"
        busyLabel="Checking…"
        onChange={() => setChanging(state)}
        resendAction={(formData) => {
          formData.set("intent", "resend");
          action(formData);
        }}
        resending={sending}
      />
    );
  }

  const emailError = state.view === "form" ? state.emailError : undefined;
  const agreeError = state.view === "form" && agreeErrorGone !== state ? state.agreeError : undefined;

  return (
    <form action={action} noValidate className="mt-10">
      <h1 className="font-serif text-heading font-medium">Create an account</h1>
      {fromShare ? <p className="mt-2 text-body-sm text-muted">Create an account to save what you shared. Nothing is saved until you do.</p> : null}
      <input type="hidden" name="terms" value={termsVersion} />
      <div className="mt-6">
        <TextField
          ref={emailField}
          id="email"
          name="email"
          type="email"
          label="Email"
          placeholder="name@example.com"
          helper="We'll email you a 10-digit code. There is no password."
          error={emailError}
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
      <Checkbox
        ref={agreeBox}
        id="agree"
        name="agree"
        value={AGREE_VALUE}
        label={AGREE_LABEL}
        error={agreeError}
        checked={agreed}
        onChange={(event) => {
          setAgreed(event.target.checked);
          if (event.target.checked) setAgreeErrorGone(state);
        }}
        className="mt-5"
      />
      {/* Outside the box's label, so a tap meant for the box never opens a page. */}
      {/* In px, as the box and its gap are, so the links line up with the box's text at 200% text too. */}
      <p className={`${agreeError ? "mt-2" : "mt-1"} flex flex-wrap gap-x-4 pl-[36px]`}>
        <PolicyLink href={termsUrl}>Terms of use</PolicyLink>
        <PolicyLink href={privacyUrl}>Privacy policy</PolicyLink>
      </p>
      {/* USE-103's bot check goes here, 16px below the links, if it ever shows anything. */}
      <Button type="submit" variant="primary" disabled={sending} className="mt-6">
        {sending ? "Sending…" : "Send code"}
      </Button>
      <AccountLine words="Already have an account?" link="Sign in" href={signIn} />
      <p className="mt-8 flex items-start gap-2 text-meta text-muted">
        <PadlockIcon className="mt-px" />
        <span>{PRIVACY_LINE}</span>
      </p>
    </form>
  );
}

// Opens in a new tab, so the typed address and the tick are still there on return.
function PolicyLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex min-h-11 items-center text-label font-medium text-accent underline underline-offset-2 ${FOCUS}`}
    >
      {/* One run of text, so when the words wrap the icon follows the last word, not the column's edge. */}
      <span>
        {children}
        <span className="sr-only"> (opens in a new tab)</span>
        <ExternalLinkIcon className="ml-1 inline-block align-[-3px]" />
      </span>
    </a>
  );
}
