import { CODE_LENGTH } from "@/lib/auth/sign-in-state";

// Reading the sign-in code out of an email, apart from tests/db/mail.ts so
// that the run's global setup can use it too (USE-229): mail.ts reads the
// stack's details with vitest's `inject`, which only a test file has.

export type Mail = { subject: string; text: string; html: string };

// How the code emails print the code: one digit at a time, with a zero-width
// non-joiner between each two (USE-170, decision 147). The mail catcher's text
// view decodes the template's `&zwnj;` into the character itself.
const SEPARATOR = "\u200C";
// Not part of a longer run, so a code printed with an extra digit is not found.
const PRINTED_CODE = new RegExp(`(?<![\\d${SEPARATOR}])\\d(?:${SEPARATOR}\\d){${CODE_LENGTH - 1}}(?![\\d${SEPARATOR}])`, "g");

/**
 * The sign-in code in an email as a person copies it, separators and all. It
 * must be printed exactly once, separated as designed; and no run of more than
 * two digits may be left anywhere in the email (its only other number is
 * "10 minutes"), so nothing in it reads as a phone number to a mail app.
 * Messages never quote the code.
 */
export function copiedCodeIn(mail: Pick<Mail, "text">): string {
  const printed = mail.text.match(PRINTED_CODE) ?? [];
  if (printed.length !== 1) throw new Error(`mail: expected the code printed once with its separators, found ${printed.length}`);
  if (/\d{3,}/.test(mail.text)) throw new Error("mail: three or more digits side by side, which a mail app can take for a phone number");
  return printed[0];
}

/** The sign-in code in an email, as its 10 digits. */
export function codeIn(mail: Pick<Mail, "text">): string {
  return copiedCodeIn(mail).replaceAll(SEPARATOR, "");
}
