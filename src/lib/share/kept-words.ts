import type { EndedShare, ShareKind } from "./kept";

// Every word home and Settings say about shares kept on this phone (USE-402),
// from docs/DESIGN.md, "Shares saved later". The owner approved
// them on 30 December 2026. Nothing that was shared is ever part of them: only
// a number, a kind and a time.

const one = (count: number) => count === 1;

/** Home, how many shares wait: its two lines. */
export function waitingLines(count: number): { line1: string; line2: string } {
  return one(count)
    ? { line1: "1 share kept on this phone isn't saved yet", line2: "It will be saved by itself later, even if you close Tuckaway." }
    : { line1: `${count} shares kept on this phone aren't saved yet`, line2: "They will be saved by themselves later, even if you close Tuckaway." };
}

/** Said, never shown, when shares that waited are saved while home is open. */
export function nowSavedText(count: number): string {
  return one(count) ? "1 share kept on this phone is now saved." : `${count} shares kept on this phone are now saved.`;
}

/** Settings, under the account. */
export function settingsLine(count: number): string {
  return one(count) ? "1 share kept on this phone isn't saved yet. Signing out removes it." : `${count} shares kept on this phone aren't saved yet. Signing out removes them.`;
}

const WHAT: Record<ShareKind, string> = { link: "A link", note: "A note", image: "An image" };

/** Home, a share that ended without being saved, line 1. `when`: `whenInSentence`'s words (src/lib/items/time.ts). */
export function endedLine(kind: ShareKind, when: string): string {
  return `${WHAT[kind]} shared ${when} wasn't saved`;
}

const NOT_SAVED = "It couldn't be saved. If you still want it, share it again.";

/** The same, line 2: why, and what to do. */
export const ENDED_WHY: Record<EndedShare["cause"], string> = {
  expired: "It was kept on this phone for 24 hours without being saved. If you still want it, share it again.",
  daily_limit: "Your daily saving limit was reached. If you still want it, share it again.",
  item_limit: "Your library is full. Delete items you don't need, then share it again.",
  storage_full: "Your space for images was full. Delete images you don't need, then share it again.",
  refused: "Tuckaway refused it, and sharing it again won't help.",
  too_large: "It couldn't be made small enough to save.",
  unreadable: "Tuckaway couldn't read it as an image.",
  account_changed: NOT_SAVED,
  other: NOT_SAVED,
};

/** The button under each of those lines. */
export const DISMISS = "Dismiss";
