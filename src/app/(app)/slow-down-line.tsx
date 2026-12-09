import { ErrorIcon, PauseCircleIcon } from "@/components/icons";
import type { SlowDown } from "@/lib/limits/slow-down";

/**
 * A request turned away for the account's request limits (USE-116), in a
 * place that already shows refusals: for a minute, as that place's error
 * line; for the day, a wait with a known end, so the pause circle in
 * `pending` and the text in `foreground`, never the error colour
 * (docs/DESIGN.md, "Limits", section 0).
 */
export function SlowDownLine({ slowDown, children }: { slowDown: SlowDown; children: string }) {
  if (!slowDown.forTheDay) {
    return (
      <p className="flex items-start gap-2 text-label text-danger">
        <ErrorIcon className="mt-0.5" />
        <span>{children}</span>
      </p>
    );
  }
  return (
    <p className="flex items-start gap-2 text-label text-foreground">
      <PauseCircleIcon className="mt-0.5 text-pending" />
      <span>{children}</span>
    </p>
  );
}
