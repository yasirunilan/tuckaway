import { BesideLine } from "@/components/beside-line";
import { InfoIcon } from "@/components/icons";

// One line for the shared review account (USE-110, docs/DESIGN.md "Review
// account"), drawn as the token section's limit line is: a 16px information
// icon, then the words in `body-sm`. In place of a control the database
// refuses the account: never a disabled control, and never a link. No id, no
// focus and not a live region: it is read in page order. The words are next
// to each place's other words.

export function ReviewAccountLine({ text, className = "" }: { text: string; className?: string }) {
  return (
    <p className={`flex items-start gap-2 text-body-sm ${className}`}>
      <BesideLine>
        <InfoIcon />
      </BesideLine>
      <span>{text}</span>
    </p>
  );
}
