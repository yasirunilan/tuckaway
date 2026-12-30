"use client";

import { BesideLine } from "@/components/beside-line";
import { InfoIcon } from "@/components/icons";
import { settingsLine } from "@/lib/share/kept-words";

import { useWaitingShares } from "../kept-shares";

/**
 * Under the account in Settings, while shares of this account wait on this
 * phone: signing out removes them (USE-402; docs/DESIGN.md, "Shares saved
 * later"). Not a live region, and signing out has no further step.
 */
export function KeptLine({ owner }: { owner: string }) {
  const waiting = useWaitingShares(owner);
  if (waiting === 0) return null;
  return (
    <p data-fade-in className="mt-2 flex items-start gap-2 px-4 text-meta text-muted md:px-0">
      <BesideLine>
        <InfoIcon />
      </BesideLine>
      <span className="min-w-0">{settingsLine(waiting)}</span>
    </p>
  );
}
