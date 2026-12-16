import { toLexemes } from "./english";

/*
 * The rules of the database's `private.search_words`
 * (20261211100000_search_words_stand_ins.sql) for cutting a text before its
 * words are made, applied in the app (USE-138): the same words come out, and
 * hostile text is read in small pieces. USE-143 dropped the function;
 * tests/db/words-parity.test.ts compares the app with the answers it gave,
 * recorded in tests/fixtures/search-words-answers.json, and
 * docs/ARCHITECTURE.md, section 4, says why each rule is
 * there. Two of the function's rules are left out: its comment rule, which
 * changes no word, and its byte budget, in whose place terms.ts limits what
 * is stored. Lengths are counted in code points, as Postgres counts them.
 */

/** The most characters read of a text: the most any field may hold. */
const TEXT_CHARS = 200_000;
/** A space goes after this many characters with no break. */
const STRETCH_CHARS = 255;
/** The most characters cut into words at once. */
const PIECE_CHARS = 2048;

/** The break characters: ASCII white space, CJK and full-width punctuation, general punctuation. */
const BREAK = /[\t-\r 　-。〈-】〔-〟！-／：-＠［-｀｛-､‐-‧‰-⁞]/;

/** An "@" that can never begin an address: ASCII letters or digits, or none, and then another "@" follow it. */
const CHAINED_AT = /@(?=[A-Za-z0-9]*@)/g;
/** A character the parser takes in a link. */
const LINK_CHAR = /[\]!#-;=?-[_a-z~]/;
/** What the function may read such an "@" as. */
const STAND_INS = "$*()[]";

/** The text's characters, with a space after every 255th character of a stretch with no break. */
function cutStretches(text: string): string[] {
  const chars: string[] = [];
  let run = 0;
  for (const char of text) {
    chars.push(char);
    if (BREAK.test(char)) run = 0;
    else if (++run === STRETCH_CHARS) {
      chars.push(" ");
      run = 0;
    }
  }
  return chars;
}

/**
 * The function's one difference from Postgres (USE-157): in a piece where
 * all six stand-ins come after a "/" and a run of link characters, it cannot
 * put the "@" back, so each reads "$" in a link's words. With a stand-in
 * free the words are the ones written, so nothing is replaced here.
 */
function readChainedAts(piece: string): string {
  if (!piece.includes("@")) return piece;
  const held = new Set<string>();
  let inPath = false;
  for (const char of piece) {
    if (inPath && STAND_INS.includes(char)) held.add(char);
    if (char === "/") inPath = true;
    else if (!LINK_CHAR.test(char)) inPath = false;
  }
  return held.size === STAND_INS.length ? piece.replace(CHAINED_AT, "$") : piece;
}

/** The first `most` characters of the text, in the pieces its words are made from. */
function pieces(text: string, most: number): string[] {
  const read = Array.from(text.toWellFormed()).slice(0, most).join("");
  const chars = cutStretches(read.replaceAll("@<", "@ <"));
  const cut: string[] = [];
  let start = 0;
  while (start < chars.length) {
    let end = chars.length;
    if (end - start > PIECE_CHARS) {
      // Right after its last break; a whole piece if it had none, as in the function.
      const last = chars.slice(start, start + PIECE_CHARS).findLastIndex((char) => BREAK.test(char));
      end = start + (last === -1 ? PIECE_CHARS : last + 1);
    }
    // A later piece is read after a space: so the parser reaches it in the whole text.
    cut.push((start === 0 ? "" : " ") + readChainedAts(chars.slice(start, end).join("")));
    start = end;
  }
  return cut;
}

/** The lexemes of the first `most` characters of a text, each once, in the order they are first read. */
export function pieceLexemes(text: string, most = TEXT_CHARS): string[] {
  const lexemes = new Set<string>();
  for (const piece of pieces(text, most)) for (const lexeme of toLexemes(piece).keys()) lexemes.add(lexeme);
  return [...lexemes];
}
