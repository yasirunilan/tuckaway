// The note on what is sent to an AI provider, above the ways to save in the
// guide (docs/DESIGN.md, "First screen: ways to save (USE-107)", section 3).
// It is drawn from what the server knew when the page was drawn and never
// changes while the page is open. Every fact it rests on is either the
// account's own setting or a deployment setting; nothing is stored to draw it.

/** What the note depends on. */
export type AiNoteFacts = {
  /** "Don't analyze new items", or null when it could not be read. */
  skipAi: boolean | null;
  /** Whether a search sends what is typed to the AI provider (`searchSendsQueries`, threat 27). */
  searchSendsQueries: boolean;
  /** The deployment's privacy policy address (USE-169), or null when it has none. */
  privacyUrl: string | null;
};

/** The two links of line 2: to the setting in Settings, and to the privacy policy. */
export type AiNoteLink = { link: "skip-ai" } | { link: "privacy" };
export type AiNotePart = string | AiNoteLink;

export type AiNote = { icon: "info" | "eye-off"; parts: AiNotePart[] };

export const AI_NOTE_HEADING = "What's sent to an AI provider";

const SKIP_AI: AiNoteLink = { link: "skip-ai" };
const PRIVACY: AiNoteLink = { link: "privacy" };

/**
 * Line 2 of the note, in parts. Without a privacy policy address the clause
 * that holds the link is left out, and the sentence before it ends there.
 * While search sends what is typed and the setting is known, the note says
 * so: it never lets "Don't analyze new items" read as covering search.
 */
export function aiNote({ skipAi, searchSendsQueries, privacyUrl }: AiNoteFacts): AiNote {
  const policy = privacyUrl !== null;
  if (skipAi === null) {
    return {
      icon: "info",
      parts: ["Unless ", SKIP_AI, " is on in Settings, what you save is sent to an AI provider, so that it can be described and found by search.", ...(policy ? [" The ", PRIVACY, " names the providers."] : [])],
    };
  }
  if (skipAi) {
    const notSent = [SKIP_AI, " is on, so what you save isn't sent to an AI provider, and search finds it by its link and your note."];
    if (searchSendsQueries) {
      return { icon: "eye-off", parts: [...notSent, " What you type in search is still sent, to find items by meaning", ...(policy ? ["; the ", PRIVACY, " names the providers."] : ["."])] };
    }
    return { icon: "eye-off", parts: [...notSent, ...(policy ? [" The ", PRIVACY, " says more."] : [])] };
  }
  const sent = searchSendsQueries
    ? "What you save and what you type in search are sent to an AI provider, so that your items can be described and found."
    : "What you save is sent to an AI provider, so that it can be described and found by search.";
  return { icon: "info", parts: [sent, " To keep new items from it, turn on ", SKIP_AI, " in Settings", ...(policy ? ["; the ", PRIVACY, " names the providers."] : ["."])] };
}
