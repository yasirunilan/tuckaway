import type { ReactNode } from "react";

import { FOCUS, PRESS } from "./button";
import { ChevronDownIcon } from "./icons";

const TONES = { muted: "text-muted", accent: "text-accent" } as const;

/**
 * The disclosure of docs/DESIGN.md ("8. New parts", USE-49): a native
 * `details` and `summary`, so Enter and Space open and close it and a screen
 * reader hears whether it is open. The summary is a text button at least 48px
 * tall with a chevron that points up while open; with reduced motion it
 * changes without turning. Closed until pressed.
 */
export function Disclosure({ summary, tone, className, children }: { summary: string; tone: keyof typeof TONES; className?: string; children: ReactNode }) {
  return (
    <details className={`group ${className ?? ""}`}>
      <summary
        className={`-mx-2 inline-flex min-h-12 cursor-pointer list-none items-center gap-1 rounded-control px-2 text-label font-medium ${TONES[tone]} ${PRESS} ${FOCUS} [&::-webkit-details-marker]:hidden`}
      >
        {summary}
        <ChevronDownIcon className="group-open:rotate-180 motion-safe:transition-transform" />
      </summary>
      {children}
    </details>
  );
}
