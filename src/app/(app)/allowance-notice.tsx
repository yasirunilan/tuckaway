"use client";

import { createContext } from "react";

import { BesideLine } from "@/components/beside-line";
import { PauseCircleIcon } from "@/components/icons";
import type { DataBudget } from "@/lib/limits/data-budget";
import { allowanceTime, homeNotice } from "@/lib/limits/data-budget-words";

// The image allowance's notice on home and in Settings (docs/DESIGN.md,
// "Image allowance (USE-166)", section 1), and what the rows learn from it.
// The words are in src/lib/limits/data-budget-words.ts.

/**
 * True while the account's image allowance is reached, as the server said.
 * Image rows read it: their placeholder shows the pause-circle, and a
 * waiting image the still clock. Links and notes never read it.
 */
export const ImagesPaused = createContext(false);

type NoticeProps = {
  dataBudget: DataBudget;
  now: number;
  /** False for the server's render: the time is added in the browser, in its own time zone. */
  inBrowser: boolean;
  className?: string;
};

/**
 * Two lines with an icon, no box and nothing to press, in the layout of the
 * AI's paused notice (USE-38). Not a live region: it is read in page order.
 * Drawn only when the server says the allowance is reached. The only figure
 * is the allowance itself; never anything of another account's.
 */
export function AllowanceNotice({ dataBudget, now, inBrowser, className = "" }: NoticeProps) {
  const text = homeNotice(dataBudget.budgetBytes, inBrowser ? allowanceTime(dataBudget.resetsAt, now) : null);
  return (
    <div data-fade-in className={`flex items-start gap-2 ${className}`}>
      <BesideLine text="label">
        <PauseCircleIcon size={20} className="text-pending" />
      </BesideLine>
      <div className="min-w-0">
        <p className="text-label font-medium text-pending">{text.line1}</p>
        <p className="mt-1 text-meta text-muted">{text.line2}</p>
      </div>
    </div>
  );
}
