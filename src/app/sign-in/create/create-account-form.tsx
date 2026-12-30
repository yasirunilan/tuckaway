"use client";

import { useActionState, useEffect, useLayoutEffect, useRef, useState } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button } from "@/components/button";
import { Checkbox } from "@/components/checkbox";
import { InfoIcon, PadlockIcon } from "@/components/icons";
import { PolicyLink } from "@/components/policy-link";
import { useSecurityCheck } from "@/components/security-check";
import { TextField } from "@/components/text-field";
import { refusedAnswer, type RefusedAnswer } from "@/lib/auth/check-answers";
import { requestCode } from "@/lib/auth/request-code";
import { safeNextPath, signInPathFor } from "@/lib/auth/routes";
import type { Taken } from "@/lib/auth/security-check";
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
import { CodeStep, ResendCode } from "../code-step";
import { ClosedView, FullView } from "./closed-view";

// The create-account step (USE-106, docs/DESIGN.md "Create an account").
// "Send code" checks the field and the box here first, then asks the server
// function, which makes the account if it may; then the browser asks the
// sign-in service for the code itself, as sign-in does (threat 145). Every
// address reaches the same code step. Only closed, full for now (USE-104),
// a refusal before the address was read, and a request that never got
// through differ, and those are the same for everyone.
//
// USE-103: each of those requests carries its own security-check token, so
// "Send code" takes two in turn, one for the server function and one for the
// sign-in service, under one "Sending…".

type View =
  | { view: "form"; emailError?: string; agreeError?: string; answer?: RefusedAnswer }
  | { view: "code"; email: string; receivedAt: number; waitFrom: number; resendAnswer?: RefusedAnswer }
  | { view: "closed" }
  | { view: "full"; paragraph: string };

const INITIAL: View = { view: "form" };

/** The form "Send code" belongs to; the button sits after the security check, outside it. */
const CREATE_FORM = "create-account";

// A new object each time, so the effect that moves focus runs again.
const neverGotThrough = (): View => ({ view: "form", emailError: REQUEST_FAILED_MESSAGE });

function formView(reply: Extract<SignUpReply, { step: "form" }>): View {
  return {
    view: "form",
    emailError: reply.errors.includes("invalid_email") ? INVALID_EMAIL_MESSAGE : undefined,
    agreeError: reply.errors.includes("must_agree") ? MUST_AGREE_MESSAGE : undefined,
  };
}

/** Asks the sign-in service for a code for `email`, from the browser, with the check's token. Never throws. */
async function askForCode(email: string, taken: Taken): Promise<View> {
  const asked = await requestCode(email, { captchaToken: taken.token });
  if (asked.step === "code") {
    const now = Date.now();
    return { view: "code", email: asked.email, receivedAt: now, waitFrom: now };
  }
  // Refused before any address was read: the step stays, with words the browser alone chooses.
  if (asked.notice !== undefined) return { view: "form", answer: refusedAnswer(taken.missing) };
  return neverGotThrough();
}

async function send(previous: View, formData: FormData, take: () => Promise<Taken>): Promise<View> {
  // "Send a new code" on the code step: only a new code, for the same address.
  if (formData.get("intent") === "resend" && previous.view === "code") {
    const taken = await take();
    const asked = await requestCode(previous.email, { captchaToken: taken.token });
    const now = Date.now();
    if (asked.step === "code") return { view: "code", email: asked.email, receivedAt: now, waitFrom: now };
    if (asked.notice === undefined) return neverGotThrough();
    // The code already sent still works, so the step stays, its field
    // untouched. Only "later" starts the wait again.
    const refused = refusedAnswer(taken.missing);
    return { ...previous, resendAnswer: refused, waitFrom: refused.kind === "notice" ? now : previous.waitFrom };
  }

  const email = emailSchema.safeParse(formData.get("email"));
  const agreed = formData.get("agree") === AGREE_VALUE;
  if (!email.success || !agreed) {
    return { view: "form", emailError: email.success ? undefined : INVALID_EMAIL_MESSAGE, agreeError: agreed ? undefined : MUST_AGREE_MESSAGE };
  }

  // The first token is the server function's. Empty when there is none: the
  // server refuses that, as it refuses a bad one.
  const first = await take();
  formData.set("bot_token", first.token ?? "");
  let reply: SignUpReply;
  try {
    reply = await startSignUp(null, formData);
  } catch {
    return neverGotThrough();
  }
  if (reply.step === "form") return formView(reply);
  // The security check's refusal comes first: it is decided before room is
  // read, and the step stays with the "later" notice, never the full or
  // closed view.
  if (reply.step === "refused" && reply.reason === "later") return { view: "form", answer: refusedAnswer(first.missing) };
  if (reply.step === "refused") {
    // The words are worked out here, in the browser, so the time in them is the reader's own.
    if ("resetsAt" in reply && EMAIL_SHARE_REASONS.includes(reply.reason)) return { view: "full", paragraph: fullParagraph(reply.reason, reply.resetsAt, Date.now()) };
    return { view: "closed" };
  }
  if (reply.step === "failed") return neverGotThrough();
  // The second is the sign-in service's: a token works once.
  return askForCode(reply.email, await take());
}

/** `checkSiteKey`: the security check's site key (USE-103), or null when the deployment has none. */
export function CreateAccountForm({
  next,
  termsUrl,
  privacyUrl,
  termsVersion,
  checkSiteKey = null,
}: {
  next: string;
  termsUrl: string;
  privacyUrl: string;
  termsVersion: string;
  checkSiteKey?: string | null;
}) {
  const check = useSecurityCheck(checkSiteKey, "sign_up");
  const [state, action, sending] = useActionState((previous: View, formData: FormData) => send(previous, formData, check.take), INITIAL);
  // Both are kept when "Change" goes back from the code step.
  const [email, setEmail] = useState("");
  const [agreed, setAgreed] = useState(false);
  // "Change" shows the form again until the next answer comes back.
  const [changing, setChanging] = useState<View | null>(null);
  // The box's error clears as soon as the box is ticked.
  const [agreeErrorGone, setAgreeErrorGone] = useState<View | null>(null);
  // A refusal's words go once the field changes or the next press is made.
  const [answerGone, setAnswerGone] = useState<View | null>(null);

  const emailField = useRef<HTMLInputElement>(null);
  const agreeBox = useRef<HTMLInputElement>(null);
  const closedHeading = useRef<HTMLHeadingElement>(null);
  // Set at the press, before React draws "Sending…". The button is only
  // marked busy, so a click on it or Enter in the field would still send the
  // form: this stops each of them until the answer (USE-278).
  const pressed = useRef(false);

  // Before the answer is painted, so a press as soon as it shows is heard.
  useLayoutEffect(() => {
    if (!sending) pressed.current = false;
  }, [sending, state]);

  const fromShare = leadsToShare(next);
  const signIn = signInPathFor(safeNextPath(next));

  // An error moves focus to what it is about: the field first, when both are
  // wrong. A refusal is no verdict on either: focus stays on "Send code". In
  // the task that draws the answer: the closed and full views take the form's
  // button with them, and so does the code step's going when "Send a new code"
  // doesn't get through (USE-399).
  useLayoutEffect(() => {
    if (state.view === "form" && state.emailError) emailField.current?.focus();
    else if (state.view === "form" && state.agreeError) agreeBox.current?.focus();
    else if (state.view === "closed" || state.view === "full") closedHeading.current?.focus();
  }, [state]);

  // React resets the form after each answer, and that unticks the box in the
  // page while its state stays ticked (seen in Chrome on 17 December 2026,
  // after a "later" answer). The page is put back to the state.
  useEffect(() => {
    if (agreeBox.current) agreeBox.current.checked = agreed;
  }, [state, agreed]);

  if (state.view === "closed") return <ClosedView next={next} headingRef={closedHeading} />;
  if (state.view === "full") return <FullView paragraph={state.paragraph} next={next} headingRef={closedHeading} />;

  // Each view is the part above the security check and the part below it.
  // The check's slot stays where it is between them, so its widget is never
  // drawn again when the view changes (USE-103).
  if (state.view === "code" && changing !== state) {
    return (
      <>
        <CodeStep
          key="code-upper"
          email={state.email}
          receivedAt={state.receivedAt}
          next={next}
          message={SIGN_UP_CODE_MESSAGE}
          spamLine={
            <p className="mt-2 flex items-start gap-2 text-meta text-muted">
              <BesideLine>
                <InfoIcon />
              </BesideLine>
              <span>{SIGN_UP_SPAM_LINE}</span>
            </p>
          }
          submitLabel="Continue"
          busyLabel="Checking…"
          onChange={() => setChanging(state)}
        />
        {check.slot}
        <ResendCode key="code-lower" email={state.email} waitFrom={state.waitFrom} resendAction={action} resending={sending} answer={state.resendAnswer} />
      </>
    );
  }

  const emailError = state.view === "form" ? state.emailError : undefined;
  const agreeError = state.view === "form" && agreeErrorGone !== state ? state.agreeError : undefined;
  const answer = state.view === "form" && answerGone !== state ? state.answer : undefined;

  return (
    <>
      <form
        key="form-upper"
        id={CREATE_FORM}
        action={action}
        onSubmit={(event) => {
          // Busy: a second press sends nothing.
          if (pressed.current || sending) return event.preventDefault();
          pressed.current = true;
          setAnswerGone(state);
        }}
        noValidate
        className="mt-10"
      >
        <h1 className="font-serif text-heading font-medium">Create an account</h1>
        {fromShare ? <p className="mt-2 text-body-sm text-muted">Create an account to see what was shared. Nothing is saved until you choose Save.</p> : null}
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
            answer={state}
            notice={answer?.kind === "notice" ? answer.text : undefined}
            info={answer?.kind === "info" ? answer.text : undefined}
            refusal={answer?.kind === "refusal" ? answer.text : undefined}
            waiting={sending}
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              setAnswerGone(state);
            }}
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
          answer={state}
          checked={agreed}
          onChange={(event) => {
            setAgreed(event.target.checked);
            if (event.target.checked) setAgreeErrorGone(state);
          }}
          className="mt-5"
        />
        {/* Outside the box's label, so a tap meant for the box never opens a page. */}
        {/* Each opens in a new tab, so the typed address and the tick are still there on return. */}
        {/* In px, as the box and its gap are, so the links line up with the box's text at 200% text too. */}
        <p className={`${agreeError ? "mt-2" : "mt-1"} flex flex-wrap gap-x-4 pl-[36px]`}>
          <PolicyLink href={termsUrl} tone="accent">
            Terms of use
          </PolicyLink>
          <PolicyLink href={privacyUrl} tone="accent">
            Privacy policy
          </PolicyLink>
        </p>
      </form>
      {/* The security check, 16px below the links, only while Cloudflare shows its box (USE-103). */}
      {check.slot}
      <div key="form-lower">
        {/* Marked busy, never disabled, so it keeps focus through both waits for the security check. */}
        <Button form={CREATE_FORM} type="submit" variant="primary" aria-disabled={sending || undefined} className="mt-6 aria-disabled:bg-disabled aria-disabled:text-muted">
          {sending ? "Sending…" : "Send code"}
        </Button>
        <AccountLine words="Already have an account?" link="Sign in" href={signIn} />
        <p className="mt-8 flex items-start gap-2 text-meta text-muted">
          <BesideLine>
            <PadlockIcon />
          </BesideLine>
          <span>{PRIVACY_LINE}</span>
        </p>
      </div>
    </>
  );
}
