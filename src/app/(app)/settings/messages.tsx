import type { ReactNode, Ref } from "react";

import { BesideLine } from "@/components/beside-line";
import { TEXT_LINK } from "@/components/button";
import { ErrorIcon, InfoIcon } from "@/components/icons";
import { LateAlert } from "@/components/late-alert";
import { SIGN_IN_PATH } from "@/lib/auth/routes";

/** An error in `label` size and `danger`, with its icon. */
export function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p data-fade-in className="flex items-start gap-2 text-label text-danger">
      <BesideLine>
        <ErrorIcon />
      </BesideLine>
      <span className="min-w-0 wrap-break-word">{children}</span>
    </p>
  );
}

/**
 * A refusal another try can't change, in `label` size and `foreground`, with
 * the information icon: never the error's icon or colour, and no "Try again"
 * (USE-110, the review account's refusals, as the add sheet's item limit).
 */
export function InfoLine({ children }: { children: ReactNode }) {
  return (
    <p data-fade-in className="flex items-start gap-2 text-label text-foreground">
      <BesideLine>
        <InfoIcon />
      </BesideLine>
      <span className="min-w-0 wrap-break-word">{children}</span>
    </p>
  );
}

const SIGNED_OUT = "You've been signed out. Sign in again to continue.";

/** Where a press found the session gone: the message, then a way back in. The item page's words. */
export function SignedOut() {
  return (
    <>
      <SignedOutLine />
      <SignInAgain />
    </>
  );
}

/**
 * The same, where "Try again" found it out: the link takes focus as it shows
 * (USE-250), and a screen reader that lands there drops what was waiting to
 * be said. So the message is said 2 seconds later, outside any other alert
 * (USE-392). `answer` is the reply that it came with.
 */
export function SignedOutAnswer({ ref, answer }: { ref: Ref<HTMLAnchorElement>; answer: object }) {
  return (
    <>
      <SignedOutLine />
      <LateAlert words={SIGNED_OUT} answer={answer} />
      <SignInAgain ref={ref} />
    </>
  );
}

function SignedOutLine() {
  return <ErrorLine>{SIGNED_OUT}</ErrorLine>;
}

function SignInAgain({ ref }: { ref?: Ref<HTMLAnchorElement> }) {
  return (
    // A plain link, so the sign-in page loads as a new document.
    <a ref={ref} href={SIGN_IN_PATH} className={TEXT_LINK}>
      Sign in again
    </a>
  );
}
