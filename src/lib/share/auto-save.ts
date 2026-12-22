// When the share page may save without asking (threat 98, decision 187).
//
// Any site can post a form to /share-target, and the service worker cannot
// tell that from a real share. The form's own post stays in the browser tab,
// but Chrome on Android can hand the redirect that follows it to the
// installed app, whose window then opens /share?id=… as a new page load:
// phone check 5 (USE-74, 20 December 2026) saved another site's note that
// way, in a window that was standalone, with a share seconds old (threat 194).
//
// So the page decides by how it was reached, not by who sent the share. It
// saves at once only when all five hold:
// - the browser is on Android, where an installed app's window opens a
//   handed-off address as a new page load; on a computer that is not
//   documented (threat 270), so an installed window there asks;
// - the window is the installed app's (display-mode standalone);
// - the page's own load followed a redirect to exactly this share's address
//   (src/lib/share/arrival.ts), as a share made in that window does through
//   the worker's 303, and a page opened from a hand-off, a link, a reload or
//   Back does not;
// - the worker received the share within the last 60 seconds;
// - the page has not shown this share before.
// Anywhere else it shows what was shared and asks Save or Discard. Nothing
// may redirect a request for a share's address back to a share's address:
// that would make every hand-off count.

export const AUTO_SAVE_WINDOW_MS = 60_000;

export type AutoSaveInput = {
  /** `platformOf(navigator.userAgent, navigator.maxTouchPoints) === "android"` */
  android: boolean;
  /** `matchMedia("(display-mode: standalone)").matches` */
  standalone: boolean;
  /** `arrivedByRedirect(...)`: the page's own load followed a redirect to this share's address. */
  arrivedByRedirect: boolean;
  /** When the worker received the share, or null when there is no share. */
  receivedAt: number | null;
  /** Set once the page has shown this share before. */
  openedAt: number | null | undefined;
  now: number;
};

export function mayAutoSave({ android, standalone, arrivedByRedirect, receivedAt, openedAt, now }: AutoSaveInput): boolean {
  if (!android || !standalone || !arrivedByRedirect || receivedAt === null || openedAt != null) return false;
  const age = now - receivedAt;
  // A share dated in the future is not "just now": the clock or the entry is wrong.
  return age >= 0 && age <= AUTO_SAVE_WINDOW_MS;
}
