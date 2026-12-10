import { lowerWord } from "./chars";
import {
  ASCIIHWORD,
  ASCIIPARTHWORD,
  ASCIIWORD,
  DECIMAL_T,
  EMAIL,
  FILEPATH,
  HOST,
  HWORD,
  NUMHWORD,
  NUMPARTHWORD,
  NUMWORD,
  PARTHWORD,
  SCIENTIFIC,
  SIGNEDINT,
  UNSIGNEDINT,
  URL_T,
  URLPATH,
  VERSIONNUMBER,
  scanTokens,
  WORD_T,
} from "./parser";
import { stemEnglish } from "./porter2";
import { STOP_WORDS } from "./stopwords";

/*
 * Postgres's `english` configuration (pg_ts_config_map): words go through the
 * English stemmer with its stop words; numbers, links, addresses, hosts,
 * paths and versions through `simple`, which only lower-cases. Blanks, tags,
 * entities and protocol heads ("https://") are dropped and take no position.
 */
const STEMMED = new Set([ASCIIWORD, WORD_T, ASCIIHWORD, HWORD, ASCIIPARTHWORD, PARTHWORD]);
const SIMPLE = new Set([NUMWORD, NUMHWORD, NUMPARTHWORD, EMAIL, URL_T, HOST, URLPATH, FILEPATH, VERSIONNUMBER, SIGNEDINT, UNSIGNEDINT, DECIMAL_T, SCIENTIFIC]);

/**
 * A token of this many UTF-8 bytes or more is dropped, with no position
 * (MAXSTRLEN, as Postgres 17.6 to 17.11 compare it). Postgres 17.12 keeps a
 * token of exactly 2,047 bytes; see "Word cutter in the app" in
 * docs/ARCHITECTURE.md.
 */
const MAX_WORD_BYTES = 2047;
/**
 * A lexeme of more than this many bytes is left out, but its word keeps its
 * position (ts_parse.c from Postgres 17.11). Lower-casing can make a word
 * longer: "Ⱥ" (2 bytes) becomes "ⱥ" (3). Postgres 17.6, on the local stack,
 * stops with a server crash on such a word instead.
 */
const MAX_LEXEME_BYTES = 2047;
/** A word longer than this, in UTF-8 bytes, is lower-cased but not stemmed or checked against the stop words. */
const MAX_STEMMED_BYTES = 1000;
/** Positions above this are all stored as this (MAXENTRYPOS - 1). */
export const MAX_POSITION = 16383;
/** A lexeme keeps at most this many positions (MAXNUMPOS - 1). */
const MAX_POSITIONS = 255;

function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/** A token that is dropped with no position. */
const DROPPED = false;

/** What one token becomes: its lexeme, null for a stop word or a lexeme too long to keep (a position, no lexeme), or DROPPED. */
function lexemeOf(stemmed: boolean, text: string): string | null | typeof DROPPED {
  const bytes = utf8Length(text);
  if (bytes >= MAX_WORD_BYTES) return DROPPED;
  const lower = lowerWord(text);
  let lexeme: string;
  if (!stemmed || bytes > MAX_STEMMED_BYTES) lexeme = lower;
  else if (lower === "" || STOP_WORDS.has(lower)) return null;
  else lexeme = stemEnglish(lower) || lower;
  return lexeme === "" || utf8Length(lexeme) > MAX_LEXEME_BYTES ? null : lexeme;
}

const isIndexed = (type: number): boolean => STEMMED.has(type) || SIMPLE.has(type);

/**
 * The lexemes of a text and the positions of each, the same as
 * `to_tsvector('english', text)`: positions from 1 in the order the words
 * come, a stop word taking a position of its own, each lexeme's positions in
 * order, at most 255 of them, and none above 16,383.
 *
 * Text that is not well formed has its lone surrogates replaced first.
 */
export function toLexemes(text: string): Map<string, number[]> {
  const lexemes = new Map<string, number[]>();
  // A text repeats its words: each token as written is worked out once.
  const stemmedSeen = new Map<string, string | null | typeof DROPPED>();
  const simpleSeen = new Map<string, string | null | typeof DROPPED>();
  let pos = 0;

  scanTokens(text, isIndexed, (type, token) => {
    const stemmed = STEMMED.has(type);
    const seen = stemmed ? stemmedSeen : simpleSeen;
    let lexeme = seen.get(token);
    if (lexeme === undefined) {
      lexeme = lexemeOf(stemmed, token);
      seen.set(token, lexeme);
    }
    if (lexeme === DROPPED) return;
    pos++;
    if (lexeme === null) return;

    const at = Math.min(pos, MAX_POSITION);
    const positions = lexemes.get(lexeme);
    if (!positions) lexemes.set(lexeme, [at]);
    else {
      const last = positions[positions.length - 1];
      if (positions.length < MAX_POSITIONS && last !== MAX_POSITION && last !== at) positions.push(at);
    }
  });
  return lexemes;
}

/** The lexemes of a text, without their positions. */
export function lexemeSet(text: string): Set<string> {
  return new Set(toLexemes(text).keys());
}
