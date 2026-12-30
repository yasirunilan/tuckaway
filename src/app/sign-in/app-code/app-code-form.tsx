"use client";

import { unstable_rethrow } from "next/navigation";
import { useActionState, useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/components/button";
import { LateAlert } from "@/components/late-alert";
import { TextField } from "@/components/text-field";
import { verifyAppCode } from "@/lib/auth/actions";
import {
  APP_CODE_BUSY_MESSAGE,
  APP_CODE_FAILED_MESSAGE,
  APP_CODE_FORMAT_MESSAGE,
  APP_CODE_LABEL,
  APP_CODE_OFFLINE_MESSAGE,
  APP_CODE_VIEWS,
  appCodeSchema,
  INITIAL_APP_CODE_STATE,
  wrongCodeMessage,
  type AppCodeAnswer,
} from "@/lib/auth/second-step-state";
import { failedOnTheNetwork, signInAgainFromForm } from "@/lib/auth/sign-in-again";
import { removeCodeSpacing } from "@/lib/auth/sign-in-state";
import { leadsToShare } from "@/lib/share/sign-in";

import { ErrorLine } from "../../(app)/settings/messages";
import { LostAuthenticatorApp } from "./lost-app";

// The app-code step of sign-in (USE-49, docs/DESIGN.md "4. Sign-in, the
// app-code step"): after the email code, a code from the owner's
// authenticator app. Its words are in src/lib/auth/second-step-state.ts.
//
// What was typed stays in the field while the owner switches to the
// authenticator app and back: nothing here acts on the page being hidden, and
// the page never reloads by itself.

/** What a press came to: the server's answer, `offline` for none, and how many wrong codes since the page loaded. */
type FormState = { answer: AppCodeAnswer | "offline" | null; wrongs: number; presses: number };
const INITIAL: FormState = { answer: null, wrongs: 0, presses: 0 };

async function check(previous: FormState, formData: FormData): Promise<FormState> {
  const presses = previous.presses + 1;
  // Checked here before anything is sent; the server checks again.
  if (!appCodeSchema.safeParse(formData.get("code")).success) return { answer: "format", wrongs: previous.wrongs, presses };
  try {
    const { answer = "failed" } = await verifyAppCode(INITIAL_APP_CODE_STATE, formData);
    return { answer, wrongs: previous.wrongs + (answer === "wrong" ? 1 : 0), presses };
  } catch (error) {
    // A correct code ends in a redirect, which Next.js delivers as a rejection that must reach the router.
    unstable_rethrow(error);
    if (failedOnTheNetwork(error)) return { answer: "offline", wrongs: previous.wrongs, presses };
    // The sign-in gate answered instead: this sign-in ended, or was finished
    // in another tab. Loading the page again lets it send the browser where it
    // now belongs, sign-in with its line or `next`. Nothing changes meanwhile.
    window.location.reload();
    return previous;
  }
}

/** "Use a different account" and "Start again": a form post that ends what is left of this sign-in and loads the email step. */
function StartAgain({ next, children, className }: { next: string; children: React.ReactNode; className?: string }) {
  return (
    <form action={signInAgainFromForm} className={className}>
      <input type="hidden" name="next" value={next} />
      {children}
    </form>
  );
}

export function AppCodeForm({ next, email, timedOut, contactEmail }: { next: string; email: string | null; timedOut: boolean; contactEmail: string | null }) {
  const [state, action, checking] = useActionState(check, INITIAL);
  const [code, setCode] = useState("");
  // After busy or a failed request the code stays, and is selected the next
  // time the field takes focus, so the newest code replaces it as it is typed.
  const selectNext = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const viewHeading = useRef<HTMLHeadingElement>(null);
  // Set at the press, before React draws "Signing in…". The button is only
  // marked busy, so a click on it or Enter in the field would still send the
  // form: this stops each of them until the answer (USE-278).
  const pressed = useRef(false);

  // Before the answer is painted, so a press as soon as it shows is heard.
  useLayoutEffect(() => {
    if (!checking) pressed.current = false;
  }, [checking, state]);

  const answer = state.answer;
  const view = timedOut && state.presses === 0 ? "too_late" : answer === "too_late" || answer === "ended" ? answer : null;
  const fromShare = leadsToShare(next);

  // In the task that draws the answer: the view that says it is too late, or
  // that this sign-in ended, takes the form's button with it (USE-399).
  useLayoutEffect(() => {
    if (state.presses === 0) return;
    if (answer === "too_late" || answer === "ended") viewHeading.current?.focus();
    else if (answer === "format" || answer === "wrong") field.current?.focus();
    else if (answer) {
      // Busy and a failed request are not about what was typed: focus goes to "Sign in".
      selectNext.current = true;
      button.current?.focus();
    }
  }, [state, answer]);

  if (view) {
    const words = APP_CODE_VIEWS[view];
    return (
      <div className="mt-10">
        {/* Focused when it replaces the form; a page that loads this way focuses nothing for it. */}
        <h1 ref={viewHeading} tabIndex={-1} className="font-serif text-heading font-medium outline-none">
          {words.heading}
        </h1>
        <p className="mt-4 text-body-sm">{words.paragraph}</p>
        <StartAgain next={next} className="mt-6">
          <Button type="submit" variant="primary">
            Start again
          </Button>
        </StartAgain>
      </div>
    );
  }

  const fieldError = answer === "format" ? APP_CODE_FORMAT_MESSAGE : answer === "wrong" ? wrongCodeMessage(state.wrongs) : undefined;
  const fieldNotice = answer === "busy" ? APP_CODE_BUSY_MESSAGE : undefined;
  const failure = answer === "offline" ? APP_CODE_OFFLINE_MESSAGE : answer === "failed" ? APP_CODE_FAILED_MESSAGE : null;

  return (
    <div className="mt-10">
      {/* At 320px with 200% text "authenticator" is wider than the screen: it breaks at a syllable, as in the app's sheets (USE-314). */}
      <h1 className="font-serif text-heading font-medium wrap-break-word hyphens-auto [hyphenate-limit-chars:8_4_4]">Check your authenticator app</h1>
      {fromShare ? <p className="mt-2 text-body-sm text-muted">Sign in to see what was shared. Nothing is saved until you choose Save.</p> : null}
      <p className="mt-4 text-body-sm">
        Open the authenticator app on your phone and enter the 6-digit code it shows for Tuckaway. Do it within 15 minutes of using the code from your email.
      </p>
      {/* The address that was just typed and confirmed with its code: page text only, nothing else about the account. */}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 text-body-sm text-muted">
        {email ? <span className="break-all">{email}</span> : null}
        <StartAgain next={next}>
          {/* Underlined because it sits in a line of text and must not rely on colour alone.
              Left aligned as that text is, when large text wraps its words. */}
          <Button type="submit" variant="text" className="text-left underline underline-offset-2">
            Use a different account
          </Button>
        </StartAgain>
      </div>

      <form
        action={action}
        // Busy: a second press sends nothing.
        onSubmit={(event) => {
          if (pressed.current || checking) event.preventDefault();
          else pressed.current = true;
        }}
        noValidate
        className="mt-4"
      >
        <input type="hidden" name="next" value={next} />
        <TextField
          ref={field}
          id="app-code"
          name="code"
          type="text"
          label={APP_CODE_LABEL}
          error={fieldError}
          answer={state}
          notice={fieldNotice}
          value={code}
          // Spaces and invisible characters, typed or pasted, are dropped as
          // they arrive. No maxLength: a paste with a space at either end must
          // not be cut short before they go.
          onChange={(event) => setCode(removeCodeSpacing(event.target.value))}
          onFocus={(event) => {
            if (!selectNext.current) return;
            selectNext.current = false;
            event.currentTarget.select();
          }}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          required
          autoFocus
          inputClassName="font-mono text-code tracking-[0.12em]"
        />
        <div className="mt-6">
          {/* Said as the field's messages are: focus moves to the button as it shows, and it stays drawn while the next code is checked (USE-364, USE-230). */}
          <div className="mb-3 empty:hidden">{failure ? <ErrorLine>{failure}</ErrorLine> : null}</div>
          {failure ? <LateAlert words={failure} answer={state} /> : null}
          <Button ref={button} type="submit" variant="primary" aria-disabled={checking || undefined} className="aria-disabled:bg-disabled aria-disabled:text-muted">
            {checking ? "Signing in…" : "Sign in"}
          </Button>
        </div>
      </form>

      <LostAuthenticatorApp contactEmail={contactEmail} className="mt-3" />
    </div>
  );
}
