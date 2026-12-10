/**
 * The Snowball English stemmer ("Porter2"), as Snowball v2.2.0 defines it:
 * the version Postgres 17 bundles, and so the one today's search uses.
 *
 * Written from the published description and the algorithm's Snowball source
 * (algorithms/english.sbl at tag v2.2.0), with the same routine names, so a
 * later version can be compared step by step. Snowball is BSD-licensed;
 * THIRD_PARTY_NOTICES.md has the licence.
 *
 * Postgres is the judge: tests/db/words-parity.test.ts compares this stemmer,
 * through the whole cutter, with `to_tsvector('english', …)`.
 *
 * The word is worked on as code points. Snowball counts characters for `hop`
 * and `next`, and a letter outside ASCII is never a vowel, so a Sinhala or an
 * accented letter counts as one consonant here, as it does there.
 */

const code = (s: string): number => s.charCodeAt(0);
const QUOTE = code("'");
const LOWER_Y = code("y");
const UPPER_Y = code("Y");

/** Snowball's grouping `v`. A lower-case y is a vowel; the Y the prelude makes is not. */
const VOWELS = new Set([..."aeiouy"].map(code));
const V_WXY = new Set([...VOWELS, ...[..."wxY"].map(code)]);
const VALID_LI = new Set([..."cdeghkmnrt"].map(code));

const isV = (c: number | undefined): boolean => c !== undefined && VOWELS.has(c);

type Word = number[];

const toWord = (s: string): Word => Array.from(s, (ch) => ch.codePointAt(0)!);
const fromWord = (w: Word): string => String.fromCodePoint(...w);

function endsWith(w: Word, suffix: Word): boolean {
  if (suffix.length > w.length) return false;
  const start = w.length - suffix.length;
  for (let i = 0; i < suffix.length; i++) if (w[start + i] !== suffix[i]) return false;
  return true;
}

/** The strings of an `among`, longest first, with their code points. */
type Among<T extends string> = readonly { text: T; codes: Word }[];

function amongOf<T extends string>(suffixes: readonly T[]): Among<T> {
  return suffixes.map((text) => ({ text, codes: toWord(text) })).sort((a, b) => b.codes.length - a.codes.length);
}

/**
 * An `among` in backward mode: the longest of its strings that ends the word.
 * Snowball takes the longest match and never falls back to a shorter one when
 * the match's condition then fails.
 */
function among<T extends string>(w: Word, table: Among<T>): T | null {
  for (const entry of table) if (endsWith(w, entry.codes)) return entry.text;
  return null;
}

function replaceEnd(w: Word, cut: number, add: string): Word {
  const out = w.slice(0, w.length - cut);
  for (let i = 0; i < add.length; i++) out.push(add.charCodeAt(i));
  return out;
}

/**
 * `shortv` at position `c`, read backwards: the three characters before `c`
 * are non-vowel, vowel, non-vowel other than w, x and Y; or the two before
 * `c` are vowel, non-vowel and start the word.
 */
function shortv(w: Word, c: number): boolean {
  if (c >= 3 && !V_WXY.has(w[c - 1]) && isV(w[c - 2]) && !isV(w[c - 3])) return true;
  return c === 2 && !isV(w[1]) && isV(w[0]);
}

// Maps, not objects: a word such as "constructor" must not find a property.
const EXCEPTION1: ReadonlyMap<string, string> = new Map(Object.entries({
  skis: "ski",
  skies: "sky",
  dying: "die",
  lying: "lie",
  tying: "tie",
  idly: "idl",
  gently: "gentl",
  ugly: "ugli",
  early: "earli",
  only: "onli",
  singly: "singl",
  sky: "sky",
  news: "news",
  howe: "howe",
  atlas: "atlas",
  cosmos: "cosmos",
  bias: "bias",
  andes: "andes",
}));

const EXCEPTION2 = new Set(["inning", "outing", "canning", "herring", "earring", "proceed", "exceed", "succeed"]);

const REGION_PREFIXES = ["gener", "commun", "arsen"].map(toWord);

type State = { w: Word; p1: number; p2: number };

function prelude(w: Word): { w: Word; yFound: boolean } {
  let yFound = false;
  if (w[0] === QUOTE) w = w.slice(1);
  else w = w.slice();
  if (w[0] === LOWER_Y) {
    w[0] = UPPER_Y;
    yFound = true;
  }
  // `repeat(goto (v ['y']) <-'Y')`: left to right, each test reading the
  // word as already changed, so "ayy" gives "aYy".
  for (let i = 1; i < w.length; i++) {
    if (w[i] === LOWER_Y && isV(w[i - 1])) {
      w[i] = UPPER_Y;
      yFound = true;
    }
  }
  return { w, yFound };
}

/** `gopast v gopast non-v` forwards from `from`: the position after, or -1. */
function pastVowelThenConsonant(w: Word, from: number): number {
  let i = from;
  while (i < w.length && !isV(w[i])) i++;
  if (i >= w.length) return -1;
  i++;
  while (i < w.length && isV(w[i])) i++;
  if (i >= w.length) return -1;
  return i + 1;
}

function markRegions(w: Word): { p1: number; p2: number } {
  let p1 = w.length;
  let p2 = w.length;
  const prefix = REGION_PREFIXES.find((p) => p.length <= w.length && p.every((c, i) => w[i] === c));
  const start = prefix ? prefix.length : pastVowelThenConsonant(w, 0);
  if (start >= 0) {
    p1 = start;
    const second = pastVowelThenConsonant(w, p1);
    if (second >= 0) p2 = second;
  }
  return { p1, p2 };
}

const STEP1A_APOSTROPHE = amongOf(["'", "'s", "'s'"]);
const STEP1A = amongOf(["sses", "ied", "ies", "s", "us", "ss"]);
const STEP1B = amongOf(["eed", "eedly", "ed", "edly", "ing", "ingly"]);
const STEP1B_END = amongOf(["at", "bl", "iz", "bb", "dd", "ff", "gg", "mm", "nn", "pp", "rr", "tt"]);
const STEP5 = amongOf(["e", "l"]);

function step1a(s: State): void {
  const apostrophe = among(s.w, STEP1A_APOSTROPHE);
  if (apostrophe) s.w = s.w.slice(0, s.w.length - apostrophe.length);
  const suffix = among(s.w, STEP1A);
  if (suffix === null) return;
  const k = s.w.length - suffix.length;
  switch (suffix) {
    case "sses":
      s.w = replaceEnd(s.w, 4, "ss");
      return;
    case "ied":
    case "ies":
      s.w = replaceEnd(s.w, 3, k >= 2 ? "i" : "ie");
      return;
    case "s":
      // `next gopast v`: a vowel somewhere before the letter before the s.
      for (let i = k - 2; i >= 0; i--) {
        if (isV(s.w[i])) {
          s.w = s.w.slice(0, k);
          return;
        }
      }
      return;
  }
}

function step1b(s: State): void {
  const suffix = among(s.w, STEP1B);
  if (suffix === null) return;
  const k = s.w.length - suffix.length;
  if (suffix === "eed" || suffix === "eedly") {
    if (k >= s.p1) s.w = replaceEnd(s.w, suffix.length, "ee");
    return;
  }
  let vowel = false;
  for (let i = k - 1; i >= 0 && !vowel; i--) vowel = isV(s.w[i]);
  if (!vowel) return;
  s.w = s.w.slice(0, k);
  const end = among(s.w, STEP1B_END);
  if (end === "at" || end === "bl" || end === "iz") s.w = [...s.w, code("e")];
  else if (end !== null) s.w = s.w.slice(0, -1);
  else if (s.w.length === s.p1 && shortv(s.w, s.w.length)) s.w = [...s.w, code("e")];
}

function step1c(s: State): void {
  const n = s.w.length;
  const last = s.w[n - 1];
  if ((last === LOWER_Y || last === UPPER_Y) && n >= 3 && !isV(s.w[n - 2])) s.w = replaceEnd(s.w, 1, "i");
}

const STEP2: ReadonlyMap<string, string> = new Map(Object.entries({
  tional: "tion",
  enci: "ence",
  anci: "ance",
  abli: "able",
  entli: "ent",
  izer: "ize",
  ization: "ize",
  ational: "ate",
  ation: "ate",
  ator: "ate",
  alism: "al",
  aliti: "al",
  alli: "al",
  fulness: "ful",
  ousli: "ous",
  ousness: "ous",
  iveness: "ive",
  iviti: "ive",
  biliti: "ble",
  bli: "ble",
  ogi: "og",
  fulli: "ful",
  lessli: "less",
  li: "",
}));
const STEP2_KEYS = amongOf([...STEP2.keys()]);

function step2(s: State): void {
  const suffix = among(s.w, STEP2_KEYS);
  if (suffix === null) return;
  const k = s.w.length - suffix.length;
  if (k < s.p1) return;
  if (suffix === "ogi" && s.w[k - 1] !== code("l")) return;
  if (suffix === "li" && !VALID_LI.has(s.w[k - 1])) return;
  s.w = replaceEnd(s.w, suffix.length, STEP2.get(suffix)!);
}

const STEP3: ReadonlyMap<string, string> = new Map(Object.entries({
  tional: "tion",
  ational: "ate",
  alize: "al",
  icate: "ic",
  iciti: "ic",
  ical: "ic",
  ful: "",
  ness: "",
  ative: "",
}));
const STEP3_KEYS = amongOf([...STEP3.keys()]);

function step3(s: State): void {
  const suffix = among(s.w, STEP3_KEYS);
  if (suffix === null) return;
  const k = s.w.length - suffix.length;
  if (k < s.p1) return;
  if (suffix === "ative" && k < s.p2) return;
  s.w = replaceEnd(s.w, suffix.length, STEP3.get(suffix)!);
}

const STEP4 = amongOf(["al", "ance", "ence", "er", "ic", "able", "ible", "ant", "ement", "ment", "ent", "ism", "ate", "iti", "ous", "ive", "ize", "ion"]);

function step4(s: State): void {
  const suffix = among(s.w, STEP4);
  if (suffix === null) return;
  const k = s.w.length - suffix.length;
  if (k < s.p2) return;
  if (suffix === "ion" && s.w[k - 1] !== code("s") && s.w[k - 1] !== code("t")) return;
  s.w = s.w.slice(0, k);
}

function step5(s: State): void {
  const suffix = among(s.w, STEP5);
  if (suffix === null) return;
  const k = s.w.length - 1;
  if (suffix === "e") {
    if (k >= s.p2 || (k >= s.p1 && !shortv(s.w, k))) s.w = s.w.slice(0, k);
    return;
  }
  if (k >= s.p2 && s.w[k - 1] === code("l")) s.w = s.w.slice(0, k);
}

/** The English stem of one lower-cased word. */
export function stemEnglish(word: string): string {
  const exception = EXCEPTION1.get(word);
  if (exception !== undefined) return exception;
  const chars = toWord(word);
  // `not hop 3`: words of fewer than three characters stay as they are.
  if (chars.length < 3) return word;

  const pre = prelude(chars);
  const s: State = { w: pre.w, ...markRegions(pre.w) };
  step1a(s);
  if (!EXCEPTION2.has(fromWord(s.w))) {
    step1b(s);
    step1c(s);
    step2(s);
    step3(s);
    step4(s);
    step5(s);
  }
  if (pre.yFound) s.w = s.w.map((c) => (c === UPPER_Y ? LOWER_Y : c));
  return fromWord(s.w);
}
