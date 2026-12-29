import type { ReactNode, Ref } from "react";

import { BesideLine } from "@/components/beside-line";
import { TEXT_LINK } from "@/components/button";
import { ErrorIcon, InfoIcon } from "@/components/icons";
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

/** Where a press found the session gone: the message, then a way back in. The item page's words. */
export function SignedOut() {
  return (
    <>
      <SignedOutLine />
      <SignInAgain />
    </>
  );
}

/** The message alone, for an alert whose link takes focus and so stands outside it: it isn't read twice (USE-250). */
export function SignedOutLine() {
  return <ErrorLine>You&apos;ve been signed out. Sign in again to continue.</ErrorLine>;
}

export function SignInAgain({ ref }: { ref?: Ref<HTMLAnchorElement> }) {
  return (
    // A plain link, so the sign-in page loads as a new document.
    <a ref={ref} href={SIGN_IN_PATH} className={TEXT_LINK}>
      Sign in again
    </a>
  );
}
