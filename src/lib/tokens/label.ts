import { isPlainText } from "@/lib/plain-text";

// What a capture token's label may contain. The label is the one piece of
// text an owner writes that is later shown back in a list where they decide
// which token to revoke, so it must not be able to hide, reorder or imitate
// what is on that line. The rule is in `src/lib/plain-text.ts`, shared with
// item titles (USE-50).
//
// The same rule is a check on the table (`capture_tokens_label_is_plain` in
// the migrations), because the owner can also set a label through the
// database API. `tests/db/tokens.test.ts` runs one set of labels through both
// and fails if they ever disagree. Change them together.

export const LABEL_MAX_LENGTH = 100;

/**
 * True for a label that may be stored as it is: 1 to 100 characters, counted
 * by code point as the database counts them, none of them a control or an
 * invisible format character, at least one that can be seen, and a joiner or
 * non-joiner only directly between two visible characters.
 */
export function isPlainLabel(label: string): boolean {
  return isPlainText(label, LABEL_MAX_LENGTH);
}
