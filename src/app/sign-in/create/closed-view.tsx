import Link from "next/link";
import type { Ref } from "react";

import { BUTTON_LINK } from "@/components/button";
import { safeNextPath, signInPathFor } from "@/lib/auth/routes";
import { CLOSED_HEADING, CLOSED_PARAGRAPH, FULL_HEADING } from "@/lib/auth/sign-up-state";

type ViewProps = { next: string; headingRef?: Ref<HTMLHeadingElement> };

/**
 * "Sign-ups are closed" (USE-106, docs/DESIGN.md "Create an account",
 * section 7). The same for everyone, whatever address was typed: drawn when
 * the page opens while sign-ups are closed, and when "Send code" is answered
 * that way. It names no reason and no date. `headingRef`: the heading takes
 * focus when this view replaces the form after a reply; it has no outline.
 */
export function ClosedView({ next, headingRef }: ViewProps) {
  return <RefusedView heading={CLOSED_HEADING} paragraph={CLOSED_PARAGRAPH} next={next} headingRef={headingRef} />;
}

/**
 * "Sign-ups are full for now" (USE-104, the same section): new accounts have
 * used their share of the sign-in emails. The closed view's layout, with the
 * paragraph's words worked out in the browser (`fullParagraph`), so the time
 * in them is always the reader's own. Drawn only after "Send code".
 */
export function FullView({ paragraph, next, headingRef }: ViewProps & { paragraph: string }) {
  return <RefusedView heading={FULL_HEADING} paragraph={paragraph} next={next} headingRef={headingRef} />;
}

function RefusedView({ heading, paragraph, next, headingRef }: ViewProps & { heading: string; paragraph: string }) {
  return (
    <div className="mt-10">
      <h1 ref={headingRef} tabIndex={-1} className="font-serif text-heading font-medium outline-none">
        {heading}
      </h1>
      <p className="mt-4 text-body-sm">{paragraph}</p>
      <Link href={signInPathFor(safeNextPath(next))} className={`mt-6 ${BUTTON_LINK.primary}`}>
        Sign in
      </Link>
    </div>
  );
}
