// Characters that act on a terminal, or that it shows as nothing, for the
// tests of how the local stack's refusals print a file's or a variable's name
// (USE-304): scripts/stack-guard.test.ts, db-start's, db-stop's and
// db-reset's tests, and tests/global-setup.test.ts; and of how the backup
// drill prints them and Docker's words, and how db:start repeats a line from
// Docker (USE-307), in backup-drill's and db-start's tests too. Each is
// written by its code point, so that none sits unseen in this file, beside
// the escape a refusal prints in its place, written out by hand.

/** A kind of character, its code point, and the four hex digits of its escape. */
export type OddCharacter = [kind: string, point: number, hex: string];

export const ODD_CHARACTERS: OddCharacter[] = [
  ["ESC", 0x1b, "001b"],
  ["BEL", 0x07, "0007"],
  ["a newline", 0x0a, "000a"],
  ["a carriage return", 0x0d, "000d"],
  ["a backspace, another C0 control character", 0x08, "0008"],
  ["CSI, a C1 control character", 0x9b, "009b"],
  ["NEL, another C1 control character", 0x85, "0085"],
  ["U+202E, a direction override", 0x202e, "202e"],
  ["U+2067, a direction isolate", 0x2067, "2067"],
  ["U+200F, a right-to-left mark", 0x200f, "200f"],
];

/** A made-up name, and the name as a refusal prints it. */
export type PrintedName = { name: string; printed: string };

/**
 * A made-up name: `before`, the character, then `[2J`, which after an ESC
 * clears the screen. And the name as a refusal prints it: in double quotes,
 * with the character as a backslash, `u` and its four hex digits.
 */
export function oddName(before: string, [, point, hex]: OddCharacter): PrintedName {
  return { name: `${before}${String.fromCodePoint(point)}[2J`, printed: `"${before}\\u${hex}[2J"` };
}

/** Whether text holds only printable ASCII and line ends, as a refusal should. */
export const onlyPrintable = (text: string) => /^[\x20-\x7e\n]*$/.test(text);
