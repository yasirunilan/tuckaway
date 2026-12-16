import Link from "next/link";
import type { Ref } from "react";

import { BUTTON_LINK } from "@/components/button";
import { safeNextPath, signInPathFor } from "@/lib/auth/routes";
import { CLOSED_HEADING, CLOSED_PARAGRAPH } from "@/lib/auth/sign-up-state";

/**
 * "Sign-ups are closed" (USE-106, docs/DESIGN.md "Create an account",
 * section 7). The same for everyone, whatever address was typed: drawn when
 * the page opens while sign-ups are closed, and when "Send code" is answered
 * that way. It names no reason and no date. `headingRef`: the heading takes
 * focus when this view replaces the form after a reply; it has no outline.
 */
export function ClosedView({ next, headingRef }: { next: string; headingRef?: Ref<HTMLHeadingElement> }) {
  return (
    <div className="mt-10">
      <h1 ref={headingRef} tabIndex={-1} className="font-serif text-heading font-medium outline-none">
        {CLOSED_HEADING}
      </h1>
      <p className="mt-4 text-body-sm">{CLOSED_PARAGRAPH}</p>
      <Link href={signInPathFor(safeNextPath(next))} className={`mt-6 ${BUTTON_LINK.primary}`}>
        Sign in
      </Link>
    </div>
  );
}
