import type { ReactNode } from "react";

import { TEXT_LINK } from "@/components/button";
import { ErrorIcon } from "@/components/icons";
import { SIGN_IN_PATH } from "@/lib/auth/routes";

/** An error in `label` size and `danger`, with its icon. */
export function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-label text-danger">
      <ErrorIcon className="mt-0.5" />
      <span className="min-w-0 wrap-break-word">{children}</span>
    </p>
  );
}

/** Where a press found the session gone: the message, then a way back in. The item page's words. */
export function SignedOut() {
  return (
    <>
      <ErrorLine>You&apos;ve been signed out. Sign in again to continue.</ErrorLine>
      {/* A plain link, so the sign-in page loads as a new document. */}
      <a href={SIGN_IN_PATH} className={TEXT_LINK}>
        Sign in again
      </a>
    </>
  );
}
