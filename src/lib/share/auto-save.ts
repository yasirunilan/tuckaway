// When the share page may save without asking (threat 98).
//
// Any site can post a form to /share-target, and the service worker cannot
// tell that from a real share. So the page saves at once only inside the
// installed app's own window (display-mode standalone), where a form on
// another site never lands, and only straight after the share arrived. In a
// browser tab, after a sign-in that took a while, or on a second look at the
// same share, it asks Save or Discard.
//
// Built as the architect's plan proposes; awaiting the owner's decision.

export const AUTO_SAVE_WINDOW_MS = 60_000;

export type AutoSaveInput = {
  /** `matchMedia("(display-mode: standalone)").matches` */
  standalone: boolean;
  /** When the worker received the share, or null when there is no share. */
  receivedAt: number | null;
  /** Set once the page has shown this share before. */
  openedAt: number | null | undefined;
  now: number;
};

export function mayAutoSave({ standalone, receivedAt, openedAt, now }: AutoSaveInput): boolean {
  if (!standalone || receivedAt === null || openedAt != null) return false;
  const age = now - receivedAt;
  // A share dated in the future is not "just now": the clock or the entry is wrong.
  return age >= 0 && age <= AUTO_SAVE_WINDOW_MS;
}
