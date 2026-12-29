import type { ReactNode, Ref } from "react";

import { BesideLine } from "@/components/beside-line";
import { ClockIcon } from "@/components/icons";

type Props = {
  children: ReactNode;
  className?: string;
  /** For a place whose failure line takes focus: the line is then focusable by script only. */
  ref?: Ref<HTMLParagraphElement>;
  tabIndex?: number;
};

/**
 * Tuckaway is busy (USE-162, USE-226), in a place that already shows its
 * failures: the Notice look, never `danger` or the error icon, even where
 * that place's errors are red. The 16px clock, top-aligned with the first
 * line, and the words are both `pending` (docs/DESIGN.md, "Tuckaway is busy
 * in the other places (USE-226)", section 1). Laid out as the error line is,
 * so it takes that line's place without moving anything, and it fades in as
 * that line does (look A's moment 14, USE-312).
 */
export function BusyLine({ children, className = "", ref, tabIndex }: Props) {
  return (
    <p ref={ref} tabIndex={tabIndex} data-fade-in className={`flex items-start gap-2 text-label text-pending ${tabIndex === undefined ? "" : "outline-none"} ${className}`}>
      <BesideLine>
        <ClockIcon />
      </BesideLine>
      <span className="min-w-0 wrap-break-word">{children}</span>
    </p>
  );
}
