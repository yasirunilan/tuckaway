import { REQUEST_LATER_MESSAGE } from "./sign-in-state";

// What a page says after a code request the security check could have
// refused (USE-103; docs/DESIGN.md, "Security check (USE-103)", section 4).
// The words are the designer's of 17 December 2026. Kept apart from the
// widget's own module so the server can read them too, and safe for the
// browser.

/**
 * Why the browser had no token to send: the box was showing and not
 * finished when the wait ended (`unfinished`), or the check never got as
 * far (`unavailable`: no script, still loading, an error, or a browser
 * Cloudflare does not support).
 */
export type MissingToken = "unfinished" | "unavailable";

/** Under Cloudflare's box, while a press waits on a check that isn't finished. */
export const CHECK_WAITING_MESSAGE = "Finish the security check above to send the code.";

export const CHECK_UNFINISHED_MESSAGE = "Tuckaway couldn't send a code, because the security check wasn't finished. Finish the check, then try again.";
// Names the domain, because a content blocker needs it.
export const CHECK_UNAVAILABLE_MESSAGE =
  "Tuckaway couldn't send a code, because the security check didn't load. Reload the page and try again. If a content blocker is on, allow challenges.cloudflare.com.";

// The delete page's words for the same two cases (USE-105's page). Anything
// else it is refused with keeps that page's own busy words.
export const DELETE_CHECK_UNFINISHED_MESSAGE =
  "Couldn't send a code, because the security check wasn't finished. Nothing was deleted. Finish the check, then try again.";
export const DELETE_CHECK_UNAVAILABLE_MESSAGE =
  "Couldn't send a code, because the security check didn't load. Nothing was deleted. Reload the page and try again. If a content blocker is on, allow challenges.cloudflare.com.";

/** How a refusal is drawn on sign-in and create: a Text field variant, never an error. */
export type RefusedAnswer = { kind: "notice" | "info" | "refusal"; text: string };

/**
 * The words for a code request that was refused before any address was
 * read. Only the browser's own knowledge picks between them, so they are
 * the same for every address (threat 37). With a token sent, or no widget
 * on the page, it is always the one "later" wording, whichever check
 * refused.
 */
export function refusedAnswer(missing: MissingToken | undefined): RefusedAnswer {
  if (missing === "unfinished") return { kind: "info", text: CHECK_UNFINISHED_MESSAGE };
  if (missing === "unavailable") return { kind: "refusal", text: CHECK_UNAVAILABLE_MESSAGE };
  return { kind: "notice", text: REQUEST_LATER_MESSAGE };
}

/** The delete page's words for the two cases, or undefined for its own busy words. */
export function deleteCheckAnswer(missing: MissingToken | undefined): string | undefined {
  if (missing === "unfinished") return DELETE_CHECK_UNFINISHED_MESSAGE;
  if (missing === "unavailable") return DELETE_CHECK_UNAVAILABLE_MESSAGE;
  return undefined;
}
