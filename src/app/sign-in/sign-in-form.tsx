"use client";

import { useActionState, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";

import { BesideLine } from "@/components/beside-line";
import { Button } from "@/components/button";
import { PadlockIcon } from "@/components/icons";
import { KeptSpace, useKept } from "@/components/kept-message";
import { NO_POLICY_LINKS, PolicyLinksLine } from "@/components/policy-link";
import { useSecurityCheck } from "@/components/security-check";
import { TextField } from "@/components/text-field";
import { refusedAnswer, type RefusedAnswer } from "@/lib/auth/check-answers";
import { signInNoticeOnce } from "@/lib/auth/ended-marker";
import { requestCode } from "@/lib/auth/request-code";
import { safeNextPath, signUpPathFor } from "@/lib/auth/routes";
import type { Taken } from "@/lib/auth/security-check";
import { emailSchema } from "@/lib/auth/sign-in-state";
import type { PolicyLinks } from "@/lib/auth/sign-up-settings";
import { PRIVACY_LINE } from "@/lib/auth/sign-up-state";
import { noticeOf, removedText } from "@/lib/share/sign-in-news";
import { clearingNow } from "@/lib/share/sign-in-settle";

import { AccountLine } from "./account-line";
import { CodeStep, ResendCode } from "./code-step";
import { GoogleButton } from "./google-button";
import { ShareLine, useSignInNews } from "./share-line";
import { SignInNoticeLine } from "./sign-in-notice";

/**
 * The outcome of a code request. On the code step, `receivedAt` is when the
 * current code was asked for: it names the request, so what was typed and
 * answered for an earlier code can be told apart from the current one.
 * `waitFrom` starts the wait before another code, and `resendAnswer` is the
 * reply to a refused "Send a new code", which leaves the step as it was
 * (USE-103). On the email step, `answer` is the reply to a refused "Send
 * code": not a verdict on the address.
 */
type RequestState =
  | { step: "email"; error?: string; answer?: RefusedAnswer }
  | { step: "code"; email: string; message: string; receivedAt: number; waitFrom: number; resendAnswer?: RefusedAnswer };

const INITIAL_STATE: RequestState = { step: "email" };

/** The form "Send code" belongs to; the button sits after the security check, outside it. */
const EMAIL_FORM = "sign-in-email";

/**
 * Asks the sign-in service itself (threat 145), with the security check's
 * token when there is one (USE-103). An address that fails the browser's own
 * check takes no token. requestCode never throws, and nor does take().
 */
async function ask(previous: RequestState, formData: FormData, take: () => Promise<Taken>): Promise<RequestState> {
  const email = formData.get("email");
  const resend = formData.get("intent") === "resend" && previous.step === "code";
  const taken: Taken = emailSchema.safeParse(email).success ? await take() : { token: undefined };
  const answer = await requestCode(email, { captchaToken: taken.token });
  const now = Date.now();
  if (answer.step === "code") return { ...answer, receivedAt: now, waitFrom: now };
  if (answer.notice === undefined) return { step: "email", error: answer.error };
  // Refused before any address was read. Which words, the browser alone decides.
  const refused = refusedAnswer(taken.missing);
  if (resend) {
    // The code already sent still works, so the step stays, its field
    // untouched. Only "later" starts the wait again.
    return { ...previous, resendAnswer: refused, waitFrom: refused.kind === "notice" ? now : previous.waitFrom };
  }
  return { step: "email", answer: refused };
}

/** The notice never changes while the page is open: there is nothing to subscribe to. */
const noSubscription = () => () => {};

/**
 * `focusEmail`: the email field takes focus as the page loads, after "Use a
 * different account" or "Start again" (USE-49). `google`: this deployment
 * offers "Continue with Google" (USE-119); without it, step 1 is as before.
 * `googleAgain`: the start step sent a press on it back here once (USE-389), so
 * it takes focus and the next press goes through.
 * `signUps`: sign-ups are open (USE-106), so both steps end with "New to
 * Tuckaway? Create an account"; closed, the page is as before.
 * `checkSiteKey`: the security check's site key (USE-103), or null when the
 * deployment has none and the page has no widget.
 * `policyLinks`: the privacy policy's and the terms' addresses (USE-169),
 * linked under the padlock line on the email step only; an unset one has no
 * link, and with neither there is no line.
 */
export function SignInForm({
  next,
  focusEmail = false,
  google = false,
  googleAgain = false,
  signUps = false,
  checkSiteKey = null,
  policyLinks = NO_POLICY_LINKS,
}: {
  next: string;
  focusEmail?: boolean;
  google?: boolean;
  googleAgain?: boolean;
  signUps?: boolean;
  checkSiteKey?: string | null;
  policyLinks?: PolicyLinks;
}) {
  const check = useSecurityCheck(checkSiteKey, "sign_in");
  const [request, requestAction, requesting] = useActionState((previous: RequestState, formData: FormData) => ask(previous, formData, check.take), INITIAL_STATE);

  // The field is controlled so it keeps its text when the form is sent.
  const [email, setEmail] = useState("");
  // "Change" goes back to the email step until the next code request comes back.
  const [changing, setChanging] = useState<RequestState | null>(null);
  // A refusal's words go once the field changes or the next press is made.
  const [answerGone, setAnswerGone] = useState<RequestState | null>(null);
  // The line about a sign-out from elsewhere or everywhere. The server draws
  // none; the browser fills it in once the page has loaded, so it is
  // announced once (SessionSignal removes the markers). Gone once "Send code"
  // is pressed.
  const found = useSyncExternalStore(noSubscription, signInNoticeOnce, () => null);
  // The text about kept shares that a sign-out removed shows in the same
  // frame as the line (USE-403). A sign-out this phone found out by itself has
  // its line from the note, with no marker left. One the page found comes first.
  const news = useSignInNews(next);
  const notice = news === null ? null : (found ?? noticeOf(news.note));
  const removed = news === null ? null : removedText(notice, news.note);
  const [noticeGone, setNoticeGone] = useState(false);
  const shownNotice = noticeGone ? null : notice;
  // The line's space, and the smaller gap under it, stay until the answer (USE-241).
  const keptNotice = useKept(requesting, shownNotice);

  const emailField = useRef<HTMLInputElement>(null);
  const googleLink = useRef<HTMLAnchorElement>(null);
  // A press on "Continue with Google" that waits for this device to be cleared.
  const googleWaits = useRef(false);
  // Set at the press, before React draws "Sending…". The button is only
  // marked busy, so a click on it or Enter in the field would still send the
  // form: this stops each of them until the answer (USE-278).
  const pressed = useRef(false);

  // Before the answer is painted, so a press as soon as it shows is heard.
  useLayoutEffect(() => {
    if (!requesting) pressed.current = false;
  }, [requesting, request]);

  const onCodeStep = request.step === "code" && changing !== request;
  // Said once: after the code step, "Change" brings the email step back without it.
  const [removedGone, setRemovedGone] = useState(false);
  if (onCodeStep && !removedGone) setRemovedGone(true);
  // Shown only while sign-ups are open. It keeps `next` and never the address.
  const accountLine = signUps ? <AccountLine words="New to Tuckaway?" link="Create an account" href={signUpPathFor(safeNextPath(next))} /> : null;

  // An error puts the cursor back in the field it is about. A refusal is no
  // verdict on the address: focus stays on the button that was pressed. In the
  // task that draws the answer: when "Send a new code" doesn't get through, the
  // code step goes and takes the pressed button with it (USE-399).
  useLayoutEffect(() => {
    if (request.step === "email" && request.error) emailField.current?.focus();
  }, [request]);
  // After "Use a different account" or "Start again" the email field takes
  // focus (USE-49). An effect, not autoFocus: it runs once the page is shown,
  // however the router brought it in.
  useEffect(() => {
    if (focusEmail) emailField.current?.focus();
  }, [focusEmail]);
  // The page a press on "Continue with Google" was sent back to: its name is
  // read out at once, and one key presses it again (USE-389).
  useEffect(() => {
    if (googleAgain) googleLink.current?.focus();
  }, [googleAgain]);

  /** While this device is cleared after a sign-out, about 2 seconds at most, a press waits and is then followed once. One that opens a new tab leaves this page, and its clearing, as they are. */
  function pressGoogle(event: MouseEvent<HTMLAnchorElement>) {
    setNoticeGone(true);
    setAnswerGone(request);
    const clearing = clearingNow();
    if (clearing === null || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (googleWaits.current) return;
    googleWaits.current = true;
    const { href } = event.currentTarget;
    void clearing.then(() => {
      googleWaits.current = false;
      window.location.assign(href);
    });
  }

  // Each step is the part above the security check and the part below it.
  // The check's slot stays where it is between them, so its widget is never
  // drawn again when the step changes (USE-103).
  if (onCodeStep && request.step === "code") {
    return (
      <>
        <CodeStep
          key="code-upper"
          email={request.email}
          receivedAt={request.receivedAt}
          next={next}
          message={request.message}
          submitLabel="Sign in"
          busyLabel="Signing in…"
          onChange={() => setChanging(request)}
        />
        {check.slot}
        <ResendCode
          key="code-lower"
          email={request.email}
          waitFrom={request.waitFrom}
          resendAction={requestAction}
          resending={requesting}
          answer={request.resendAnswer}
          footer={accountLine}
        />
      </>
    );
  }

  const answer = request.step === "email" && answerGone !== request ? request.answer : undefined;
  return (
    <>
      <div key="email-upper">
        {/* Filled after the page loads, so its line is announced once. */}
        <div role="status">
          {keptNotice ? (
            <KeptSpace>
              <SignInNoticeLine notice={keptNotice} signUps={signUps} />
            </KeptSpace>
          ) : null}
          <SignInNoticeLine notice={shownNotice} signUps={signUps} />
        </div>
        <form
          id={EMAIL_FORM}
          action={requestAction}
          onSubmit={(event) => {
            // Busy: a second press sends nothing.
            if (pressed.current || requesting) return event.preventDefault();
            pressed.current = true;
            setNoticeGone(true);
            setAnswerGone(request);
          }}
          noValidate
          className={shownNotice || keptNotice ? "mt-6" : "mt-10"}
        >
          <h1 className="font-serif text-heading font-medium">Sign in</h1>
          {/* Reached on the way to a share: one more line says why. If the sign-out removed that very share, there is nothing to see. */}
          {removed !== null && news?.share === "gone" ? null : <ShareLine next={next} share={news?.share ?? null} />}
          {/* A region of its own, after the notice's, so it is announced once and second. */}
          <div role="status">
            {removed !== null && !removedGone ? (
              <p data-fade-in className="mt-2 text-body-sm text-muted">
                {removed}
              </p>
            ) : null}
          </div>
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
              answer={request}
              notice={answer?.kind === "notice" ? answer.text : undefined}
              info={answer?.kind === "info" ? answer.text : undefined}
              refusal={answer?.kind === "refusal" ? answer.text : undefined}
              waiting={requesting}
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setAnswerGone(request);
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
        </form>
      </div>
      {check.slot}
      <div key="email-lower">
        {/* Marked busy, never disabled, so it keeps focus through a wait for the security check. */}
        <Button form={EMAIL_FORM} type="submit" variant="primary" aria-disabled={requesting || undefined} className="mt-6 aria-disabled:bg-disabled aria-disabled:text-muted">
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
              <GoogleButton ref={googleLink} next={next} again={googleAgain} onClick={pressGoogle} />
            </div>
          </>
        ) : null}
        {accountLine}
        <p className="mt-8 flex items-start gap-2 text-meta text-muted">
          <BesideLine>
            <PadlockIcon />
          </BesideLine>
          <span>{PRIVACY_LINE}</span>
        </p>
        {/* From the column's edge, not under the padlock line's text: the policy explains its promise. */}
        <PolicyLinksLine links={policyLinks} className="mt-2" />
      </div>
    </>
  );
}
