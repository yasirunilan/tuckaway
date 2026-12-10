// Texts for the database's search words (USE-145): units that make Postgres's
// parser slow, made-up prose in several scripts, and the rule's numbers.
// tests/db/search-words.test.ts stores them through the app's own paths and
// compares private.search_words with to_tsvector. USE-138 reuses them to
// compare the app's twin of the rule with the function. Every text is made up.

import { readFileSync } from "node:fs";

import { GUESS_UNITS, seededRandom } from "./word-cases";

/**
 * Units that, repeated, make Postgres's parser guess far ahead and go back:
 * the cutter's GUESS_UNITS, and those found by the USE-135 fuzzer and the
 * USE-145 plan (comments, attributes, underscores, versions, scientific
 * numbers before an "@", accents, CJK before an "@"). Kept apart from
 * GUESS_UNITS, which feeds the cutter's version digest.
 */
export const INDEX_UNITS: readonly string[] = [
  ...GUESS_UNITS,
  "<!--",
  "a.bc/<!--",
  "e_x",
  "a1-b2.",
  "1e@",
  "@1e",
  "1a@",
  "1x@",
  "a<!--b ",
  "<a '",
  "<!D ",
  "é-1-",
  "中@1",
];

/**
 * The break characters of private.search_words, as ranges of code points:
 * ASCII white space, CJK and full-width punctuation, and general punctuation.
 * Each ends every guess of the parser that does not begin at "<", and none is
 * a letter, a digit or a joiner. tests/db/search-words.test.ts checks each
 * against ts_parse, and that the function's class is exactly these.
 */
export const BREAK_RANGES: readonly (readonly [number, number])[] = [
  [0x09, 0x0d],
  [0x20, 0x20],
  [0x3000, 0x3002],
  [0x3008, 0x3011],
  [0x3014, 0x301f],
  [0xff01, 0xff0f],
  [0xff1a, 0xff20],
  [0xff3b, 0xff40],
  [0xff5b, 0xff64],
  [0x2010, 0x2027],
  [0x2030, 0x205e],
];

/** The longest stretch with no break character; a space goes after every such stretch. */
export const STRETCH_CHARS = 255;

/** The most characters parsed at once. A piece ends right after its last break character. */
export const PIECE_CHARS = 2048;

/** The pieces' tsvectors are joined while their sizes, summed, stay within this many bytes. */
export const BUDGET_BYTES = 1_000_000;

/** Whether a code point is one of the break characters. */
export function isBreak(codePoint: number): boolean {
  return BREAK_RANGES.some(([low, high]) => codePoint >= low && codePoint <= high);
}

/** The longest run of code points with no break character in `text`. */
export function longestStretch(text: string): number {
  let longest = 0;
  let run = 0;
  for (const char of text) {
    run = isBreak(char.codePointAt(0)!) ? 0 : run + 1;
    longest = Math.max(longest, run);
  }
  return longest;
}

/** A random CJK ideograph from U+4E00 to U+8DFF: one UTF-16 unit, a letter to the parser. */
function ideograph(random: () => number): string {
  return String.fromCodePoint(0x4e00 + Math.floor(random() * 0x4000));
}

/**
 * `length` characters of hyphenated compounds: 40 parts of 10 random CJK
 * ideographs each, joined by "-", a space after each compound. Postgres keeps
 * a lexeme for each part and one for the compound, all different, so about
 * 177,000 characters make a tsvector larger than Postgres takes. The USE-135
 * fuzzer's construction; seed 1234 gives tsvectorLimitTexts()'s first text.
 */
export function hyphenatedCjk(length: number, seed = 1234): string {
  const random = seededRandom(seed);
  const letter = () => String.fromCodePoint(0x4e00 + Math.floor(random() * (0x9fff - 0x4e00)));
  let text = "";
  while (text.length < length) {
    const parts = Array.from({ length: 40 }, () => Array.from({ length: 10 }, letter).join(""));
    text += parts.join("-") + " ";
  }
  return text.slice(0, length);
}

/**
 * Made-up Chinese-like prose: words of two to four random ideographs, three
 * to ten to a clause, each clause ended by "，" or, one time in three, "。".
 * No clause passes 40 characters. Each clause is one token to Postgres, so
 * the text is dense: 200,000 characters take about two thirds of the budget.
 */
export function chineseProse(length: number, seed = 7): string {
  const random = seededRandom(seed);
  let text = "";
  while (text.length < length) {
    const words = 3 + Math.floor(random() * 8);
    for (let w = 0; w < words; w++) {
      const size = 2 + Math.floor(random() * 3);
      for (let k = 0; k < size; k++) text += ideograph(random);
    }
    text += random() < 1 / 3 ? "。" : "，";
  }
  return text.slice(0, length);
}

/**
 * Made-up Japanese-like prose: clauses of 6 to 35 hiragana and ideographs,
 * each ended by "、" or, one time in four, "。". Those two are its only break
 * characters.
 */
export function japaneseProse(length: number, seed = 11): string {
  const random = seededRandom(seed);
  let text = "";
  while (text.length < length) {
    const size = 6 + Math.floor(random() * 30);
    for (let k = 0; k < size; k++) text += random() < 0.5 ? String.fromCodePoint(0x3041 + Math.floor(random() * 80)) : ideograph(random);
    text += random() < 1 / 4 ? "。" : "、";
  }
  return text.slice(0, length);
}

/** Made-up Cyrillic prose: words of 2 to 9 random letters, nearly all different, 4 to 15 to a sentence. */
export function cyrillicProse(length: number, seed = 13): string {
  const random = seededRandom(seed);
  const letter = () => String.fromCodePoint(0x0430 + Math.floor(random() * 32));
  let text = "";
  while (text.length < length) {
    const count = 4 + Math.floor(random() * 12);
    const words = Array.from({ length: count }, () => Array.from({ length: 2 + Math.floor(random() * 8) }, letter).join(""));
    words[0] = words[0][0].toUpperCase() + words[0].slice(1);
    text += words.join(" ") + ". ";
  }
  return text.slice(0, length);
}

const VOCABULARY = readFileSync(new URL("./snowball-voc-en.txt", import.meta.url), "utf8")
  .split("\n")
  .filter((word) => /^[a-z]+$/.test(word));

/** Made-up English prose: words of Snowball's test vocabulary at random, 5 to 20 to a sentence, some with a comma. */
export function englishProse(length: number, seed = 17): string {
  const random = seededRandom(seed);
  const word = () => VOCABULARY[Math.floor(random() * VOCABULARY.length)];
  let text = "";
  while (text.length < length) {
    const count = 5 + Math.floor(random() * 16);
    const words = Array.from({ length: count }, word);
    words[0] = words[0][0].toUpperCase() + words[0].slice(1);
    if (count > 8 && random() < 1 / 3) words[Math.floor(count / 2)] += ",";
    text += words.join(" ") + ". ";
  }
  return text.slice(0, length);
}
