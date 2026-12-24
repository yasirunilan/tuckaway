import type { ReactNode } from "react";

import { FOCUS } from "@/components/button";
import { Disclosure } from "@/components/disclosure";
import { LOST_APP_ASK, LOST_APP_FIRST, LOST_APP_LATER, LOST_APP_SUMMARY, lostAppMailto } from "@/lib/auth/second-step-state";

// A text link inside a sentence, as the guide's (src/app/(app)/ways-to-save.tsx),
// that may break anywhere rather than run past the edge of a narrow screen.
const ADDRESS_LINK = `text-accent underline underline-offset-2 wrap-anywhere ${FOCUS}`;

/**
 * The address as the link's text, with a break point after the "@" and before
 * each dot after it, where a long address wraps first. `<wbr>` adds nothing to
 * a copied address.
 */
function breakable(address: string): ReactNode[] {
  const at = address.indexOf("@") + 1;
  const [first, ...rest] = address.slice(at).split(".");
  return [address.slice(0, at), <wbr key="at" />, first, ...rest.flatMap((part, index) => [<wbr key={index} />, `.${part}`])];
}

/**
 * "Lost your authenticator app?", on the app-code step and in Settings while
 * the authenticator app is on (docs/DESIGN.md "5. A lost phone", USE-221):
 * whom to email and what happens next, in the same words in both places, and
 * nothing about the account. The address is this Tuckaway's contact address,
 * from its settings, shown exactly as set; with none set the panel names
 * "whoever runs this Tuckaway" instead, with no link.
 */
export function LostAuthenticatorApp({ contactEmail, className }: { contactEmail: string | null; className?: string }) {
  return (
    <Disclosure summary={LOST_APP_SUMMARY} tone="muted" className={className}>
      <div className="mt-2 space-y-3 text-body-sm text-muted">
        <p>{LOST_APP_FIRST}</p>
        <p>
          {contactEmail ? (
            <>
              {LOST_APP_ASK.before}
              <a href={lostAppMailto(contactEmail)} translate="no" className={ADDRESS_LINK}>
                {breakable(contactEmail)}
              </a>
              {LOST_APP_ASK.after}
            </>
          ) : (
            `${LOST_APP_ASK.before}${LOST_APP_ASK.nobody}${LOST_APP_ASK.after}`
          )}
        </p>
        {LOST_APP_LATER.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
      </div>
    </Disclosure>
  );
}
