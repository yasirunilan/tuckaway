import { failureOf, saveImage, saveText, type Fetcher, type SaveResult } from "./client";
import { notSavedAnnouncement } from "./not-saved";
import type { SaveAction, Sending } from "./state";

// Sending a save whose row is on home, the first time and at "Try again"
// alike, and what the shared state is told of its answer (USE-172).

/**
 * Sends `sending` exactly as it was first sent, its item id included, so a
 * second send saves once. A link or a note asks to finish even if the page
 * closes meanwhile. Never throws.
 */
export function sendSave(fetcher: Fetcher, sending: Sending, owner: string | null): Promise<SaveResult> {
  return sending.kind === "text" ? saveText(fetcher, sending.input, owner, { keepalive: true }) : saveImage(fetcher, sending.input, owner);
}

/**
 * What the state is told once the save of row `id` has answered. `now`, in
 * the browser's time zone, gives a limit's time in what is read out.
 */
export function answerOf(id: string, result: SaveResult, now: number): SaveAction {
  if (result.outcome === "saved") return { type: "saved", id, skipAi: result.skipAi };
  const error = failureOf(result);
  // Another account, or signed out: the draft comes back in the sheet, whose
  // alert says why. A busy answer (USE-162) is never one of them: the client
  // decides it first, before a 5xx and before a sign-out, and it stays on its
  // row.
  if (error === "account_changed" || error === "signed_out") return { type: "fail", id, error, announce: "" };
  return { type: "fail", id, error, announce: notSavedAnnouncement(error, now) };
}
