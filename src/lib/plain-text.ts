// What a short piece of text the owner writes may contain when it is later
// shown back on its own line: a capture token's label (threat 59) and an
// item's title (threat 162). It must not be able to hide, reorder or imitate
// the text around it.
//
// The same lists and the same joiner rule are checks in the database:
// `capture_tokens_label_is_plain` and `private.is_plain_title` in the
// migrations. `tests/db/tokens.test.ts` and `tests/db/correct.test.ts` run one
// set of cases through both and fail if they ever disagree. Change them
// together.

type Range = readonly [first: number, last: number];

/** Never allowed: characters that draw nothing but change what is drawn. */
export const REFUSED: readonly Range[] = [
  [0x0000, 0x001f], // C0 controls: tab, line breaks, escape
  [0x007f, 0x009f], // delete and the C1 controls
  [0x00ad, 0x00ad], // soft hyphen
  [0x061c, 0x061c], // Arabic letter mark
  [0x180e, 0x180e], // Mongolian vowel separator
  [0x200b, 0x200b], // zero-width space
  [0x200e, 0x200f], // left-to-right and right-to-left marks
  [0x2028, 0x202e], // line and paragraph separators; direction embeddings and overrides
  [0x2060, 0x206f], // word joiner, invisible operators, direction isolates
  [0xfeff, 0xfeff], // byte order mark
  [0xfff9, 0xfffb], // interlinear annotation marks
  [0x1d173, 0x1d17a], // musical format controls
  [0xe0000, 0xe007f], // tag characters
];

/** Allowed, but a text made only of these shows nothing. */
export const BLANK: readonly Range[] = [
  [0x0020, 0x0020], // space
  [0x00a0, 0x00a0], // no-break space
  [0x034f, 0x034f], // combining grapheme joiner
  [0x115f, 0x1160], // Hangul fillers
  [0x1680, 0x1680], // Ogham space mark
  [0x17b4, 0x17b5], // Khmer inherent vowels
  [0x180b, 0x180d], // Mongolian variation selectors
  [0x180f, 0x180f],
  [0x2000, 0x200a], // the fixed-width spaces
  [0x202f, 0x202f], // narrow no-break space
  [0x205f, 0x205f], // medium mathematical space
  [0x2800, 0x2800], // blank Braille pattern
  [0x3000, 0x3000], // ideographic space
  [0x3164, 0x3164], // Hangul filler
  [0xfe00, 0xfe0f], // variation selectors
  [0xffa0, 0xffa0], // halfwidth Hangul filler
  [0xe0100, 0xe01ef], // variation selectors supplement
];

/**
 * The zero-width non-joiner and joiner. Real text needs them: Sinhala
 * conjuncts, Persian words, and emoji made of two pictures. They are allowed
 * only directly between two visible characters, where all they can do is
 * change how those two join.
 */
export const JOINERS: readonly Range[] = [[0x200c, 0x200d]];

export const within = (ranges: readonly Range[], point: number) => ranges.some(([first, last]) => point >= first && point <= last);

/** In none of the three lists. `undefined` is the place before the start or after the end. */
const visible = (point: number | undefined) => point !== undefined && !within(REFUSED, point) && !within(BLANK, point) && !within(JOINERS, point);

/**
 * A character that draws nothing but can hide, join or reorder text: one of
 * the three lists, the plain space alone excepted.
 */
export const isInvisible = (point: number) => point !== 0x20 && (within(REFUSED, point) || within(BLANK, point) || within(JOINERS, point));

/** The text without its invisible characters (`isInvisible`). */
export const withoutInvisible = (text: string): string =>
  Array.from(text)
    .filter((character) => !isInvisible(character.codePointAt(0) ?? 0))
    .join("");

/** The text's code points, as the database counts characters. */
export const codePoints = (text: string): number[] => Array.from(text, (character) => character.codePointAt(0) ?? 0);

/**
 * True for a text of 1 to `max` characters, counted by code point, none of
 * them a control or an invisible format character, at least one that can be
 * seen, and a joiner or non-joiner only directly between two visible
 * characters: not at either end, not beside another one, and not beside a
 * space, a filler or a variation selector.
 *
 * The lists are the characters known to be used for this, not a proof that
 * every other character is visible in every font.
 */
export function isPlainText(text: string, max: number): boolean {
  if (!text.isWellFormed()) return false;
  const points = codePoints(text);
  if (points.length < 1 || points.length > max) return false;
  if (points.some((point) => within(REFUSED, point))) return false;
  if (points.some((point, at) => within(JOINERS, point) && !(visible(points[at - 1]) && visible(points[at + 1])))) return false;
  return points.some(visible);
}
