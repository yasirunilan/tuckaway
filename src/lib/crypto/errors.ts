import "server-only";

// Why content work is refused because of a key (USE-134). Each error carries
// a fixed code and nothing else: never a setting's value, a row, or anything
// from a request.

/**
 * What is wrong with the main key's settings. `missing`: no key. `malformed`:
 * not `k<id>.<43 base64url characters>` with the id in its one form (`k0`, or
 * `k1` to `k999` with no leading zero), or not 32 bytes written the one way
 * they can be. `check_missing`: no check value. `check_failed`: the check
 * value is not in its form, or does not open with the key, so the key is not
 * the one it was made with. `ids_differ`: the check value names another key
 * id. `made_up_key`: a key with id `k0`, which is for local use and tests
 * only, in production.
 */
export const MAIN_KEY_CODES = ["missing", "malformed", "check_missing", "check_failed", "ids_differ", "made_up_key"] as const;
export type ContentKeyCode = (typeof MAIN_KEY_CODES)[number];

/** The main key cannot be used, so no key is made or opened and nothing is saved. */
export class ContentKeyError extends Error {
  constructor(readonly code: ContentKeyCode) {
    super(`content key refused: ${code}`);
    this.name = "ContentKeyError";
  }
}

/**
 * Why one account's own key cannot be opened. `unwrap_failed`: the stored key
 * does not open with the main key and the account's id: planted by its owner,
 * moved from another account, or wrapped with another main key that has the
 * same id. `other_main_key`: it was wrapped with a main key of another id.
 * `malformed_row`: the database answered with something that is not a
 * wrapped key.
 */
export const ACCOUNT_KEY_CODES = ["unwrap_failed", "other_main_key", "malformed_row"] as const;
export type AccountKeyCode = (typeof ACCOUNT_KEY_CODES)[number];

export class AccountKeyError extends Error {
  constructor(readonly code: AccountKeyCode) {
    super(`account key refused: ${code}`);
    this.name = "AccountKeyError";
  }
}

/** The one line an operator sees when the main key is refused. Fixed text for each code. */
export function contentKeyLogLine(code: ContentKeyCode): string {
  return `content_key refused: ${code}. Saving is refused until CONTENT_KEY and CONTENT_KEY_CHECK are corrected (README, "The content key").`;
}

const reported = new Set<ContentKeyCode>();

/**
 * Write the line for `code` once per process. Anyone who can send a save can
 * make this path run, so it is not written again for every request; a fault
 * of another kind is written once more.
 */
export function reportContentKeyRefused(code: ContentKeyCode, write: (line: string) => void = (line) => console.error(line)): void {
  if (reported.has(code)) return;
  reported.add(code);
  write(contentKeyLogLine(code));
}
