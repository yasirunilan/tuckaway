// Texts for the database's search words (USE-145, USE-157): units that make
// Postgres's parser slow, made-up prose in several scripts, and the rules'
// numbers and characters. USE-143 dropped private.search_words with the
// readable columns, and tests/db/search-words.test.ts, which compared it with
// to_tsvector, with it. tests/db/words-parity.test.ts compares the app's twin
// of the rules (src/lib/search/words/pieces.ts) with the function's answers on
// them, recorded before (tests/fixtures/search-words-answers.json). Every text
// is made up. The units, RULE_TEXTS and the prose are frozen: they feed the
// "search" set of src/lib/search/words/version.test.ts and the recorded
// answers, so new ones go in a list of their own.

import { readFileSync } from "node:fs";

import { GUESS_UNITS, seededRandom } from "./word-cases";

/**
 * Units that, repeated, make Postgres's parser guess far ahead and go back:
 * the cutter's GUESS_UNITS, and those found by the USE-135 fuzzer and the
 * USE-145 plan (comments, attributes, underscores, versions, scientific
 * numbers before an "@", accents, CJK before an "@"). Kept apart from
 * GUESS_UNITS, which feeds the cutter's version digest.
 *
 * The nine before the mixes came from USE-157: "1E@", whose capital "E" a
 * narrower class for the "@" rule would miss, and the host and path guesses
 * that USE-157's search under the changed function found slowest, each of
 * which reads to the end of its stretch ("x_" is README health check 24's
 * text since).
 *
 * The last four are mixes found in USE-145's review: chains of "@" that each
 * end at "<!--", one stretch of 253 or 254 characters at a time. After an
 * "@" the parser starts a second parser where the next character is, and one
 * that starts at "<" reads a comment to the end of its piece, so each "@"
 * read up to 2,048 characters more until private.search_words put a space
 * between an "@" and a "<".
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
  "1E@",
  "x_",
  "a_",
  "e_",
  "_e_e",
  "1-a_1_",
  "1.a_1_",
  "./~/./~/",
  "/./.",
  "1e@".repeat(83) + "<!-- ",
  "a1@".repeat(83) + "<!-- ",
  "e1@".repeat(83) + "<!-- ",
  "1e@".repeat(82) + "<!--<!-- ",
];

/** Texts whose words change when one of the rules below is left out. */
export const RULE_TEXTS: readonly string[] = [
  // The space between "@" and "<": without it, the stretch is cut elsewhere.
  "a".repeat(200) + "@<" + "b".repeat(100),
  // The stretches.
  "a".repeat(600),
  // The pieces' length: a literal <style> hides the words after it, to the end of its piece.
  "<style> " + "word ".repeat(300) + "hidden " + "word ".repeat(150) + "kept",
  // The space before a later piece: this one starts at "./configure", which Postgres reads as "/configure".
  "word ".repeat(409) + "./configure",
  // USE-157's one difference: all six stand-ins come after a "/", so each "@" of the link but the last reads "$".
  "app/[slug]/page.tsx app/(shop)/cart routes/$id.tsx src/**/*.ts https://social.example/@kim@example.org",
];

/**
 * The unit of README health check 24's text, the slowest known since USE-157:
 * at each "_" the parser guesses a host, which reads to the end of its
 * stretch. Until USE-157 it was "1e@", whose chains of "@" the function now
 * reads without the parser's second parsers.
 */
export const PROBE_UNIT = "x_";

/** The text of README health check 24: 200,000 characters of the slowest unit known. */
export const PROBE_TEXT = PROBE_UNIT.repeat(100_000);

/** A unit as a test names it: a long one as its repeated start and the rest, `"1e@"×83 + "<!-- "`. */
export function unitName(unit: string): string {
  const start = unit.slice(0, 3);
  let count = 0;
  while (unit.startsWith(start, count * start.length)) count++;
  return count < 4 ? JSON.stringify(unit) : `${JSON.stringify(start)}×${count} + ${JSON.stringify(unit.slice(count * start.length))}`;
}

/**
 * The break characters of private.search_words, as ranges of code points:
 * ASCII white space, CJK and full-width punctuation, and general punctuation.
 * Each ends every guess of the parser that does not begin at "<", and none is
 * a letter, a digit or a joiner. tests/db/search-words.test.ts checked each
 * against ts_parse, and that the function's class was exactly these, until
 * USE-143 dropped the function.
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

/** The most characters of each text the function reads: the most any field may hold. */
export const TEXT_CHARS = 200_000;

/** The longest stretch with no break character; a space goes after every such stretch. */
export const STRETCH_CHARS = 255;

/**
 * The most characters parsed at once. A piece ends right after its last break
 * character, and each piece after a text's first is parsed after a space, as
 * the parser reaches it in the whole text: just after a break, in its blank state.
 */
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

/**
 * `text` with a space after every 255th code point of a stretch with no break
 * character: the function's stretch rule, written apart from its SQL, which
 * adds the spaces block by block as it reads the text (USE-157).
 */
export function cutStretches(text: string): string {
  return cutStretchesAt(text, STRETCH_CHARS);
}

/**
 * The stretch rule at another length, such as the documented fallback's 128.
 * A function of its own, so that cutStretches keeps one argument:
 * `texts.map(cutStretches)` would pass each index as the length.
 */
export function cutStretchesAt(text: string, stretch: number): string {
  let cut = "";
  let run = 0;
  for (const char of text) {
    cut += char;
    if (isBreak(char.codePointAt(0)!)) {
      run = 0;
    } else if (++run === stretch) {
      cut += " ";
      run = 0;
    }
  }
  return cut;
}

/**
 * The "@" rule (USE-157), as a pattern that both Postgres's regex engine and
 * JavaScript read the same: an "@" that ASCII letters or digits, or none,
 * and then another "@" follow. Such an "@" can never begin an address, but
 * after it Postgres's parser starts a second parser, which reaches the next
 * such "@" and starts a third. In each piece the function reads every such
 * "@" as a stand-in: with "$", "x.yz/@a@b@c.example" as
 * "x.yz/$a$b@c.example", and "x.yz/@@b" as "x.yz/$@b".
 */
export const AT_RULE = "@(?=[A-Za-z0-9]*@)";

/**
 * The stand-ins for the "@" rule, in the order the function tries them: it
 * takes the first that nowhere in the piece comes after a "/" and a run of
 * link characters, the only place a link's path could hold it already, and
 * when all six do, the first, without putting it back. Paths, routes and
 * globs count as well as links, so ordinary text can get there:
 * "app/[slug]/page.tsx", "app/(shop)/cart", "routes/$id.tsx" and
 * "src/*.ts" hold all six. None is named in the parser's tables, none is
 * a letter, a digit, a joiner or a space, and each is a link character, as
 * "@" is. Only a link's path can hold one inside a word.
 */
export const STAND_INS: readonly string[] = ["$", "*", "(", ")", "[", "]"];

/**
 * The characters Postgres's parser takes in a link (p_isurlchar), as ranges
 * of code points: ASCII 0x21 to 0x7E without `"`, `<`, `>`, `\`, `^`, a
 * backtick, `{`, `|` and `}`, 85 characters. The function's class
 * `[]!#-;=?-[_a-z~]` is these.
 */
export const URL_CHAR_RANGES: readonly (readonly [number, number])[] = [
  [0x21, 0x21],
  [0x23, 0x3b],
  [0x3d, 0x3d],
  [0x3f, 0x5b],
  [0x5d, 0x5d],
  [0x5f, 0x5f],
  [0x61, 0x7a],
  [0x7e, 0x7e],
];

/**
 * What the function reads the "<" of an unclosed "<!--" as: a "<!--" that no
 * "-->" starting 4 or more characters later closes reads to the end of its
 * piece and fails, and a failed "<" is a blank. "^" is named nowhere in the
 * parser's tables and, like "<", is not a link character, so it is a blank in
 * every state.
 */
export const COMMENT_STAND_IN = "^";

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
