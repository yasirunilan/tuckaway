import { CLASS_RANGES, LOWER_RUNS } from "./char-table";

/**
 * Character classes as Postgres's text-search parser sees them, in the
 * database's locale. ASCII is fixed by the C library; every other character
 * comes from char-table.ts, which is read from the database.
 */
export const LETTER = 1;
export const DIGIT = 2;
export const SPACE = 4;
export const HEX_DIGIT = 8;
/**
 * A character of no width, or one of Postgres's spacing marks: not a letter,
 * but it does not end a word either (`p_isspecial`).
 */
export const JOINER = 16;

const MAX_CODE_POINT = 0x10ffff;

let classes: Uint8Array | null = null;
let lowerMap: Map<number, number> | null = null;

function asciiClass(c: number): number {
  if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) {
    return LETTER | ((c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66) ? HEX_DIGIT : 0);
  }
  if (c >= 0x30 && c <= 0x39) return DIGIT | HEX_DIGIT;
  if (c === 0x20 || (c >= 0x09 && c <= 0x0d)) return SPACE;
  return 0;
}

// Built on first use: one byte for each code point, about 1 MB.
function classTable(): Uint8Array {
  if (classes) return classes;
  const table = new Uint8Array(MAX_CODE_POINT + 1);
  for (let c = 0; c < 0x80; c++) table[c] = asciiClass(c);
  for (let i = 0; i < CLASS_RANGES.length; i += 3) table.fill(CLASS_RANGES[i + 2], CLASS_RANGES[i], CLASS_RANGES[i + 1] + 1);
  classes = table;
  return table;
}

function lowerTable(): Map<number, number> {
  if (lowerMap) return lowerMap;
  const map = new Map<number, number>();
  for (let i = 0; i < LOWER_RUNS.length; i += 4) {
    const [start, count, step, delta] = LOWER_RUNS.slice(i, i + 4);
    for (let k = 0; k < count; k++) map.set(start + k * step, start + k * step + delta);
  }
  lowerMap = map;
  return map;
}

/** The class bits of one code point; 0 for a value outside Unicode, as at the end of the text. */
export function charClass(c: number): number {
  return c >= 0 && c <= MAX_CODE_POINT ? classTable()[c] : 0;
}

/**
 * A word lower-cased the way Postgres's dictionaries do it: one code point at
 * a time with the C library's `towlower`. Not `toLowerCase()`, which treats
 * a final sigma, a dotted capital I and some others differently.
 */
export function lowerWord(word: string): string {
  let ascii = true;
  for (let i = 0; i < word.length && ascii; i++) ascii = word.charCodeAt(i) < 0x80;
  // On text that is all ASCII the two agree, and this is the common case.
  if (ascii) return word.toLowerCase();
  const map = lowerTable();
  let out = "";
  for (const ch of word) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x41 && c <= 0x5a) out += String.fromCharCode(c + 32);
    else {
      const to = map.get(c);
      out += to === undefined ? ch : String.fromCodePoint(to);
    }
  }
  return out;
}

/**
 * The rows char-table.ts was built from, in the form scripts/char-table-sql.mjs
 * hashes: `code:class:lower` for each character outside ASCII whose class is
 * not 0 or which lower-cases to another. For the tests.
 */
export function charTableRows(): string[] {
  const table = classTable();
  const map = lowerTable();
  const rows: string[] = [];
  for (let c = 0x80; c <= MAX_CODE_POINT; c++) {
    if (c >= 0xd800 && c <= 0xdfff) continue;
    const lower = map.get(c) ?? c;
    if (table[c] !== 0 || lower !== c) rows.push(`${c}:${table[c]}:${lower}`);
  }
  return rows;
}
