import { Disclosure } from "@/components/disclosure";
import { LOST_APP_PARAGRAPHS, LOST_APP_SUMMARY } from "@/lib/auth/second-step-state";

/**
 * "Lost your authenticator app?", on the app-code step and in Settings while
 * the authenticator app is on (docs/DESIGN.md "5. A lost phone"): what
 * whoever runs this Tuckaway can do, in the same words in both places, and
 * nothing about the account. No link to the README: the app does not know
 * where its code is kept.
 */
export function LostAuthenticatorApp({ className }: { className?: string }) {
  return (
    <Disclosure summary={LOST_APP_SUMMARY} tone="muted" className={className}>
      <div className="mt-2 space-y-3 text-body-sm text-muted">
        {LOST_APP_PARAGRAPHS.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
      </div>
    </Disclosure>
  );
}
