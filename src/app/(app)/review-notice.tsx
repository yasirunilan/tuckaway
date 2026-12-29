import { BesideLine } from "@/components/beside-line";
import { InfoIcon } from "@/components/icons";

// Home's notice for the shared review account (USE-110, docs/DESIGN.md
// "Review account"), in the layout of the AI's paused notice in its "off"
// colours (USE-38): two lines with an icon, no box and nothing to press. Not
// a live region and never announced: it is read in page order. The server
// draws it, and only for the account its database marks as the review
// account.

/** The owner's approved words, 20 December 2026. */
export const REVIEW_NOTICE = {
  line1: "This is a shared review account",
  line2: "Anyone who signs in to it can see what's saved here, so don't save anything private. Capture tokens, the authenticator app and account deletion are turned off for it.",
} as const;

export function ReviewNotice({ className = "" }: { className?: string }) {
  return (
    <div data-fade-in className={`flex items-start gap-2 ${className}`}>
      <BesideLine text="label">
        <InfoIcon size={20} className="text-muted" />
      </BesideLine>
      <div className="min-w-0">
        <p className="text-label font-medium text-foreground">{REVIEW_NOTICE.line1}</p>
        <p className="mt-1 text-meta text-muted">{REVIEW_NOTICE.line2}</p>
      </div>
    </div>
  );
}
