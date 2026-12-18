import { FOCUS } from "@/components/button";
import { ExternalLinkIcon } from "@/components/icons";
import type { PolicyLinks } from "@/lib/auth/sign-up-settings";

// A link to the privacy policy or the terms of use, on the public site
// (docs/DESIGN.md, "Policy links (USE-169)"). One part for the create step,
// in `accent`, and for sign-in and Settings, in `muted`, so they can't drift
// apart. It opens in a new tab: the public pages have no way back into the
// app, and an installed app has no back button.

const TONES = { accent: "text-accent", muted: "text-muted" } as const;

export type PolicyLinkTone = keyof typeof TONES;

export const NO_POLICY_LINKS: PolicyLinks = { privacyUrl: null, termsUrl: null };

export function PolicyLink({ href, tone, children }: { href: string; tone: PolicyLinkTone; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex min-h-11 items-center text-label font-medium ${TONES[tone]} underline underline-offset-2 ${FOCUS}`}
    >
      {/* One run of text, so when the words wrap the icon follows the last word, not the column's edge. */}
      <span>
        {children}
        <span className="sr-only"> (opens in a new tab)</span>
        <ExternalLinkIcon className="ml-1 inline-block align-[-3px]" />
      </span>
    </a>
  );
}

export function hasPolicyLink(links: PolicyLinks): boolean {
  return links.privacyUrl !== null || links.termsUrl !== null;
}

/**
 * "Privacy policy", then "Terms of use", in `muted`: each only when its
 * address is set, and nothing at all, not even the line, when neither is.
 * Each link is already 44px tall, so rows that wrap need no gap.
 */
export function PolicyLinksLine({ links, className = "" }: { links: PolicyLinks; className?: string }) {
  if (!hasPolicyLink(links)) return null;
  return (
    <p className={`flex flex-wrap gap-x-4 ${className}`}>
      {links.privacyUrl ? (
        <PolicyLink href={links.privacyUrl} tone="muted">
          Privacy policy
        </PolicyLink>
      ) : null}
      {links.termsUrl ? (
        <PolicyLink href={links.termsUrl} tone="muted">
          Terms of use
        </PolicyLink>
      ) : null}
    </p>
  );
}
