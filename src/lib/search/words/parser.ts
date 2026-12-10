/*
 * The default text-search parser of Postgres 17, ported to TypeScript for the
 * app's word cutter (USE-135). A port of src/backend/tsearch/wparser_def.c at
 * REL_17_6, without the headline code. The states, their action tables and
 * the order of the tests in each are kept as they are there, under the same
 * names, so a later Postgres can be compared line by line.
 *
 * What differs is how text is held, and a memo. The C works on bytes and wide
 * characters side by side; this works on code points, so a position and a
 * length here count code points where the C keeps both counts. A character's
 * classes come from chars.ts, read from the database, as the C asks the C
 * library of the database's locale. The memo (see Memo below, and each part
 * marked "Not in the C") keeps the parser linear where the C takes time in
 * the square of the length, and gives the same tokens.
 *
 * Portions Copyright (c) 1996-2024, PostgreSQL Global Development Group
 * Portions Copyright (c) 1994, The Regents of the University of California
 *
 * Permission to use, copy, modify, and distribute this software and its
 * documentation for any purpose, without fee, and without a written agreement
 * is hereby granted, provided that the above copyright notice and this
 * paragraph and the following two paragraphs appear in all copies.
 *
 * IN NO EVENT SHALL THE UNIVERSITY OF CALIFORNIA BE LIABLE TO ANY PARTY FOR
 * DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, INCLUDING
 * LOST PROFITS, ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS
 * DOCUMENTATION, EVEN IF THE UNIVERSITY OF CALIFORNIA HAS BEEN ADVISED OF THE
 * POSSIBILITY OF SUCH DAMAGE.
 *
 * THE UNIVERSITY OF CALIFORNIA SPECIFICALLY DISCLAIMS ANY WARRANTIES,
 * INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY
 * AND FITNESS FOR A PARTICULAR PURPOSE.  THE SOFTWARE PROVIDED HEREUNDER IS
 * ON AN "AS IS" BASIS, AND THE UNIVERSITY OF CALIFORNIA HAS NO OBLIGATIONS TO
 * PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.
 */

import { charClass, DIGIT, HEX_DIGIT, JOINER, LETTER, SPACE } from "./chars";

/* Output token categories */

export const ASCIIWORD = 1;
export const WORD_T = 2;
export const NUMWORD = 3;
export const EMAIL = 4;
export const URL_T = 5;
export const HOST = 6;
export const SCIENTIFIC = 7;
export const VERSIONNUMBER = 8;
export const NUMPARTHWORD = 9;
export const PARTHWORD = 10;
export const ASCIIPARTHWORD = 11;
export const SPACE_T = 12;
export const TAG_T = 13;
export const PROTOCOL = 14;
export const NUMHWORD = 15;
export const ASCIIHWORD = 16;
export const HWORD = 17;
export const URLPATH = 18;
export const FILEPATH = 19;
export const DECIMAL_T = 20;
export const SIGNEDINT = 21;
export const UNSIGNEDINT = 22;
export const XMLENTITY = 23;

/** The token types' names, as `ts_token_type('default')` gives them. */
export const TOKEN_ALIAS: readonly string[] = [
  "",
  "asciiword",
  "word",
  "numword",
  "email",
  "url",
  "host",
  "sfloat",
  "version",
  "hword_numpart",
  "hword_part",
  "hword_asciipart",
  "blank",
  "tag",
  "protocol",
  "numhword",
  "asciihword",
  "hword",
  "url_path",
  "file",
  "float",
  "int",
  "uint",
  "entity",
];

export type Token = { type: number; text: string };

/* Parser states */

let next = 0;
const TPS_Base = next++;
const TPS_InNumWord = next++;
const TPS_InAsciiWord = next++;
const TPS_InWord = next++;
const TPS_InUnsignedInt = next++;
const TPS_InSignedIntFirst = next++;
const TPS_InSignedInt = next++;
const TPS_InSpace = next++;
const TPS_InUDecimalFirst = next++;
const TPS_InUDecimal = next++;
const TPS_InDecimalFirst = next++;
const TPS_InDecimal = next++;
const TPS_InVerVersion = next++;
const TPS_InSVerVersion = next++;
const TPS_InVersionFirst = next++;
const TPS_InVersion = next++;
const TPS_InMantissaFirst = next++;
const TPS_InMantissaSign = next++;
const TPS_InMantissa = next++;
const TPS_InXMLEntityFirst = next++;
const TPS_InXMLEntity = next++;
const TPS_InXMLEntityNumFirst = next++;
const TPS_InXMLEntityNum = next++;
const TPS_InXMLEntityHexNumFirst = next++;
const TPS_InXMLEntityHexNum = next++;
const TPS_InXMLEntityEnd = next++;
const TPS_InTagFirst = next++;
const TPS_InXMLBegin = next++;
const TPS_InTagCloseFirst = next++;
const TPS_InTagName = next++;
const TPS_InTagBeginEnd = next++;
const TPS_InTag = next++;
const TPS_InTagEscapeK = next++;
const TPS_InTagEscapeKK = next++;
const TPS_InTagBackSleshed = next++;
const TPS_InTagEnd = next++;
const TPS_InCommentFirst = next++;
const TPS_InCommentLast = next++;
const TPS_InComment = next++;
const TPS_InCloseCommentFirst = next++;
const TPS_InCloseCommentLast = next++;
const TPS_InCommentEnd = next++;
const TPS_InHostFirstDomain = next++;
const TPS_InHostDomainSecond = next++;
const TPS_InHostDomain = next++;
const TPS_InPortFirst = next++;
const TPS_InPort = next++;
const TPS_InHostFirstAN = next++;
const TPS_InHost = next++;
const TPS_InEmail = next++;
const TPS_InFileFirst = next++;
const TPS_InFileTwiddle = next++;
const TPS_InPathFirst = next++;
const TPS_InPathFirstFirst = next++;
const TPS_InPathSecond = next++;
const TPS_InFile = next++;
const TPS_InFileNext = next++;
const TPS_InURLPathFirst = next++;
const TPS_InURLPathStart = next++;
const TPS_InURLPath = next++;
const TPS_InFURL = next++;
const TPS_InProtocolFirst = next++;
const TPS_InProtocolSecond = next++;
const TPS_InProtocolEnd = next++;
const TPS_InHyphenAsciiWordFirst = next++;
const TPS_InHyphenAsciiWord = next++;
const TPS_InHyphenWordFirst = next++;
const TPS_InHyphenWord = next++;
const TPS_InHyphenNumWordFirst = next++;
const TPS_InHyphenNumWord = next++;
const TPS_InHyphenDigitLookahead = next++;
const TPS_InParseHyphen = next++;
const TPS_InParseHyphenHyphen = next++;
const TPS_InHyphenWordPart = next++;
const TPS_InHyphenAsciiWordPart = next++;
const TPS_InHyphenNumWordPart = next++;
const TPS_InHyphenUnsignedInt = next++;
const TPS_Null = next++; /* last state (fake value) */

type CharTest = (prs: TParser) => boolean;
type Special = (prs: TParser) => void;

type ActionItem = {
  isclass: CharTest | null;
  /** Not in the C: which test `isclass` is, so runTest can call it directly. */
  test: number;
  c: number;
  flags: number;
  tostate: number;
  type: number;
  special: Special | null;
};

/* Flag bits in ActionItem.flags */
const A_NEXT = 0x0000;
const A_BINGO = 0x0001;
const A_POP = 0x0002;
const A_PUSH = 0x0004;
const A_RERUN = 0x0008;
const A_CLEAR = 0x0010;
const A_MERGE = 0x0020;
const A_CLRALL = 0x0040;

/** Where the parser is: a position and the length of the token so far, both in code points. */
type TParserPosition = {
  pos: number;
  /** 0 at the end of the text, 1 on a character: the C's byte length only ever decides that. */
  charlen: number;
  lentoken: number;
  state: number;
  prev: TParserPosition | null;
  /** The index of the action that pushed, in this state's table; -1 for none. */
  pushedAtAction: number;
  /** Not in the C: the parser's count of events when this position was pushed (see Memo). */
  events: number;
  /**
   * Not in the C: the points this pushed position has passed, while it may
   * still pop with no event. The first two are kept apart, so a short guess,
   * the common case, makes no list.
   */
  firstVisited: number;
  secondVisited: number;
  visited: number[] | null;
};

function newTParserPosition(prev: TParserPosition | null, events = 0): TParserPosition {
  if (!prev) return { pos: 0, charlen: 0, lentoken: 0, state: TPS_Base, prev: null, pushedAtAction: -1, events, firstVisited: -1, secondVisited: -1, visited: null };
  return { pos: prev.pos, charlen: prev.charlen, lentoken: prev.lentoken, state: prev.state, prev, pushedAtAction: -1, events, firstVisited: -1, secondVisited: -1, visited: null };
}

/*
 * Not in the C. The parser guesses: at a "/", a "-" or a "." it pushes its
 * position, reads on to see whether a path, a host or a hyphenated word
 * follows, and pops back when none does. On text such as "/./././…" or
 * "a-1-a-1-…" each guess reads to the end of the text, and the next guess,
 * two characters on, reads the same characters again: Postgres's parser takes
 * time in the square of the length there (about a second for 20,000
 * characters in Postgres 17).
 *
 * What a pushed position does next depends only on its state, where it is,
 * and the two flags the tests read (`ignore` and `wanthost`). So when a pushed
 * position pops with nothing else having happened meanwhile (no token, no
 * special handler, no change to the flags or to the stack below it), every
 * point it passed would have led to the same pop, and is remembered here. A
 * later position that reaches one of them pops at once, as it would have
 * after reading on. The tokens are the same; tests/db/words-parity.test.ts
 * runs the parser with and without the memo and compares.
 *
 * The memo is one bitmap of positions for each state and pair of flags,
 * made when first needed: at most 77 states × 4 = 308 bitmaps of one bit a
 * character, so never more than 39 bytes a character (7.7 MB for the longest
 * page text), and in practice a few bitmaps or none. A pushed position keeps
 * the points it passes until it pops: the first two in place, the rest in a
 * list, so a stack of guesses holds at most one number for each step taken.
 *
 * The memo also keeps p_ishost's answers (`hosts`). After an "@" in a word
 * or a host, the parser asks a second parser whether a host follows; that
 * parser, reading on, can reach the next "@" and ask a third, and so on. On
 * text such as "a1@a1@a1@…" each "@" asks about every later one: Postgres
 * takes time in the square of the length there, and goes one level deeper
 * for each "@" until it stops with "stack depth limit exceeded" (between
 * 48,000 and 60,000 characters in Postgres 17.6, with its default
 * max_stack_depth of 2 MB). The answer depends only on where the second
 * parser starts, so each is worked out once, when first asked, and kept: one
 * number a character, made when the first is asked (800 KB for the longest
 * page text). And no chain of second parsers goes deeper than HOST_DEPTH:
 * the deepest one asked then is worked out first, from the top, and the
 * chain is started again; it finds that answer known and goes on from it.
 */
const FLAG_KEYS = 4;

type Memo = {
  span: number;
  dead: (Uint8Array | undefined)[];
  /** p_ishost's answer at each position: 0 not yet known, -1 no host, else the host's length × 2 + its charlen. */
  hosts: Int32Array | null;
  /** How many second parsers of p_ishost are working, one inside another. */
  depth: number;
} | null;

/** The most second parsers of p_ishost working one inside another (see Memo). */
const HOST_DEPTH = 64;

/* Thrown, and caught in hostAt, when a chain of second parsers is HOST_DEPTH deep. */
class HostTooDeep {
  constructor(readonly pos: number) {}
}

/* A point, as one number: which bitmap, and the position in it. */
function memoKey(prs: TParser, memo: NonNullable<Memo>): number {
  const slot = prs.state.state * FLAG_KEYS + (prs.ignore ? 2 : 0) + (prs.wanthost ? 1 : 0);
  return slot * memo.span + prs.state.pos;
}

function isDead(memo: NonNullable<Memo>, key: number): boolean {
  const slot = Math.floor(key / memo.span);
  const pos = key - slot * memo.span;
  const bits = memo.dead[slot];
  return bits !== undefined && (bits[pos >> 3] & (1 << (pos & 7))) !== 0;
}

function markDead(memo: NonNullable<Memo>, key: number): void {
  const slot = Math.floor(key / memo.span);
  const pos = key - slot * memo.span;
  const bits = (memo.dead[slot] ??= new Uint8Array((memo.span >> 3) + 1));
  bits[pos >> 3] |= 1 << (pos & 7);
}

type TParser = {
  /** The text as code points. A copy shares its original's. */
  chars: Int32Array;
  /** Each code point's classes from chars.ts, and ASCII; one more, 0, for the end. A copy shares them. */
  classes: Uint8Array;
  lenstr: number;
  state: TParserPosition;
  ignore: boolean;
  wanthost: boolean;
  /* silly char */
  c: number;
  /* out */
  token: number;
  lentoken: number;
  type: number;
  /** Not in the C: tokens found, special handlers run, flags changed, the stack cleared or merged. */
  events: number;
  /** Not in the C: shared with copies, which read the same text. */
  memo: Memo;
};

function TParserInit(chars: Int32Array, classes: Uint8Array, memo: Memo): TParser {
  return { chars, classes, lenstr: chars.length, state: newTParserPosition(null), ignore: false, wanthost: false, c: 0, token: 0, lentoken: 0, type: 0, events: 0, memo };
}

/* A parser that starts at its original's current position, or at `pos`, over the same text. */
function TParserCopyInit(orig: TParser, pos = orig.state.pos): TParser {
  const prs = TParserInit(orig.chars, orig.classes, orig.memo);
  prs.state.pos = pos;
  return prs;
}

/*
 * Not in the C: a pushed position pops; remember its points if nothing
 * happened since it was pushed. A guess of one point costs no more to make
 * again than to look up, so it is remembered only when it ended on a
 * remembered point (`known`).
 */
function rememberPop(prs: TParser, known: boolean): void {
  const memo = prs.memo;
  const popped = prs.state;
  if (!memo || popped.events !== prs.events || (popped.secondVisited < 0 && !known)) return;
  if (popped.firstVisited >= 0) markDead(memo, popped.firstVisited);
  if (popped.secondVisited >= 0) markDead(memo, popped.secondVisited);
  for (const key of popped.visited ?? []) markDead(memo, key);
}

/* Not in the C: note a point a pushed position passes. */
function visit(position: TParserPosition, key: number): void {
  if (position.firstVisited < 0) position.firstVisited = key;
  else if (position.secondVisited < 0) position.secondVisited = key;
  else (position.visited ??= []).push(key);
}

/* The current character, or -1 at the end of the text. */
function current(prs: TParser): number {
  return prs.state.charlen === 0 || prs.state.pos >= prs.lenstr ? -1 : prs.chars[prs.state.pos];
}

/* The classes are worked out once for each character of the text, in codePoints. */
const ASCII = 32;
const classesHere = (prs: TParser): number => (prs.state.charlen === 0 ? 0 : prs.classes[prs.state.pos]);
const hasClass = (prs: TParser, bits: number): boolean => (classesHere(prs) & bits) !== 0;

const p_isalnum: CharTest = (prs) => hasClass(prs, LETTER | DIGIT);
const p_isnotalnum: CharTest = (prs) => !p_isalnum(prs);
const p_isalpha: CharTest = (prs) => hasClass(prs, LETTER);
const p_isdigit: CharTest = (prs) => hasClass(prs, DIGIT);
const p_isspace: CharTest = (prs) => hasClass(prs, SPACE);
const p_isxdigit: CharTest = (prs) => hasClass(prs, HEX_DIGIT);

/* p_iseq should be used only for ascii symbols */
const p_iseq = (prs: TParser, c: number): boolean => current(prs) === c;

const p_isEOF: CharTest = (prs) => prs.state.pos === prs.lenstr || prs.state.charlen === 0;
const p_iseqC: CharTest = (prs) => p_iseq(prs, prs.c);

const p_isasclet: CharTest = (prs) => (classesHere(prs) & (ASCII | LETTER)) === (ASCII | LETTER);

const URL_REJECTED = new Set([..."\"<>\\^`{|}"].map((ch) => ch.charCodeAt(0)));

function p_isurlchar(prs: TParser): boolean {
  const ch = current(prs);
  /* no non-ASCII need apply */
  if (ch < 0 || ch >= 0x80) return false;
  /* no spaces or control characters */
  if (ch <= 0x20 || ch >= 0x7f) return false;
  /* reject characters disallowed by RFC 3986 */
  return !URL_REJECTED.has(ch);
}

function caseEqualsAscii(prs: TParser, start: number, word: string): boolean {
  for (let i = 0; i < word.length; i++) {
    let c = prs.chars[start + i];
    if (c >= 0x41 && c <= 0x5a) c += 0x20;
    if (c !== word.charCodeAt(i)) return false;
  }
  return true;
}

function SpecialTags(prs: TParser): void {
  switch (prs.state.lentoken) {
    case 8 /* </script */:
      if (caseEqualsAscii(prs, prs.token, "</script")) prs.ignore = false;
      break;
    case 7 /* <script || </style */:
      if (caseEqualsAscii(prs, prs.token, "</style")) prs.ignore = false;
      else if (caseEqualsAscii(prs, prs.token, "<script")) prs.ignore = true;
      break;
    case 6 /* <style */:
      if (caseEqualsAscii(prs, prs.token, "<style")) prs.ignore = true;
      break;
    default:
      break;
  }
}

function SpecialFURL(prs: TParser): void {
  prs.wanthost = true;
  prs.state.pos -= prs.state.lentoken;
}

function SpecialHyphen(prs: TParser): void {
  prs.state.pos -= prs.state.lentoken;
}

function SpecialVerVersion(prs: TParser): void {
  prs.state.pos -= prs.state.lentoken;
  prs.state.lentoken = 0;
}

function p_isstophost(prs: TParser): boolean {
  if (prs.wanthost) {
    prs.wanthost = false;
    prs.events++;
    return true;
  }
  return false;
}

const p_isignore: CharTest = (prs) => prs.ignore;

/*
 * Not in the C: the second parser of p_ishost, on its own, so that its answer
 * can be kept (see Memo). -1 when no host starts at `pos`; else the host's
 * length × 2 + the second parser's charlen.
 */
function secondParser(prs: TParser, pos: number): number {
  const tmpprs = TParserCopyInit(prs, pos);
  tmpprs.wanthost = true;
  return TParserGet(tmpprs) && tmpprs.type === HOST ? tmpprs.lentoken * 2 + tmpprs.state.charlen : -1;
}

/* Not in the C: the second parser's answer, kept with the depth it may reach (see Memo). */
function keepHost(prs: TParser, memo: NonNullable<Memo>, pos: number): void {
  memo.depth++;
  try {
    memo.hosts![pos] = secondParser(prs, pos);
  } finally {
    memo.depth--;
  }
}

/* Not in the C: p_ishost's answer at `pos`, worked out once (see Memo). */
function hostAt(prs: TParser, pos: number): number {
  const memo = prs.memo;
  if (!memo) return secondParser(prs, pos);
  const hosts = (memo.hosts ??= new Int32Array(memo.span));
  if (hosts[pos] !== 0) return hosts[pos];
  if (memo.depth > 0) {
    // Asked inside a second parser: one level deeper, unless that is too deep.
    if (memo.depth >= HOST_DEPTH) throw new HostTooDeep(pos);
    keepHost(prs, memo, pos);
    return hosts[pos];
  }
  // Asked by the parser itself. A chain too deep is left, its deepest answer
  // worked out first, and the chain started again. Each position waits here
  // at most once: a chain only asks about positions after its own start.
  const waiting = [pos];
  while (waiting.length > 0) {
    const at = waiting[waiting.length - 1];
    try {
      if (hosts[at] === 0) keepHost(prs, memo, at);
      waiting.pop();
    } catch (error) {
      if (!(error instanceof HostTooDeep)) throw error;
      waiting.push(error.pos);
    }
  }
  return hosts[pos];
}

function p_ishost(prs: TParser): boolean {
  const found = hostAt(prs, prs.state.pos);
  if (found >= 0) {
    prs.state.pos += found >> 1;
    prs.state.lentoken += found >> 1;
    prs.state.charlen = found & 1;
    return true;
  }
  return false;
}

function p_isURLPath(prs: TParser): boolean {
  const tmpprs = TParserCopyInit(prs);
  tmpprs.state = newTParserPosition(tmpprs.state, tmpprs.events);
  tmpprs.state.state = TPS_InURLPathFirst;
  if (TParserGet(tmpprs) && tmpprs.type === URLPATH) {
    prs.state.pos += tmpprs.lentoken;
    prs.state.lentoken += tmpprs.lentoken;
    prs.state.charlen = tmpprs.state.charlen;
    return true;
  }
  return false;
}

/*
 * returns true if current character has zero display length or
 * it's a special sign in several languages. Such characters
 * aren't a word-breaker although they aren't an isalpha.
 * In beginning of word they aren't a part of it.
 *
 * Both halves of the C (pg_dsplen and its list of spacing marks) are read
 * from the database into the JOINER class.
 */
const p_isspecial: CharTest = (prs) => hasClass(prs, JOINER);

const ch = (s: string): number => s.charCodeAt(0);

/*
 * Not in the C: each test by number, in the order of runTest's cases.
 * Calling the tests from one switch, rather than through the table's function
 * pointers, lets the JavaScript engine inline them: the cutter takes about a
 * quarter less time.
 */
const TESTS: readonly CharTest[] = [
  p_isEOF,
  p_iseqC,
  p_isalnum,
  p_isnotalnum,
  p_isalpha,
  p_isdigit,
  p_isspace,
  p_isxdigit,
  p_isasclet,
  p_isurlchar,
  p_isstophost,
  p_isignore,
  p_ishost,
  p_isURLPath,
  p_isspecial,
];

function runTest(prs: TParser, item: ActionItem): boolean {
  switch (item.test) {
    case 0:
      return p_isEOF(prs);
    case 1:
      prs.c = item.c;
      return p_iseqC(prs);
    case 2:
      return p_isalnum(prs);
    case 3:
      return p_isnotalnum(prs);
    case 4:
      return p_isalpha(prs);
    case 5:
      return p_isdigit(prs);
    case 6:
      return p_isspace(prs);
    case 7:
      return p_isxdigit(prs);
    case 8:
      return p_isasclet(prs);
    case 9:
      return p_isurlchar(prs);
    case 10:
      return p_isstophost(prs);
    case 11:
      return p_isignore(prs);
    case 12:
      return p_ishost(prs);
    case 13:
      return p_isURLPath(prs);
    case 14:
      return p_isspecial(prs);
    default:
      throw new Error("The parser's action table names a test it does not know.");
  }
}

function a(isclass: CharTest | null, c: string | 0, flags: number, tostate: number, type: number, special: Special | null): ActionItem {
  const test = isclass === null ? -1 : TESTS.indexOf(isclass);
  if (isclass !== null && test < 0) throw new Error("The parser's action table names a test it does not know.");
  return { isclass, test, c: c === 0 ? 0 : ch(c), flags, tostate, type, special };
}

/*
 * Table of state/action of parser
 */

const actionTPS_Base = [
  a(p_isEOF, 0, A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, "<", A_PUSH, TPS_InTagFirst, 0, null),
  a(p_isignore, 0, A_NEXT, TPS_InSpace, 0, null),
  a(p_isasclet, 0, A_NEXT, TPS_InAsciiWord, 0, null),
  a(p_isalpha, 0, A_NEXT, TPS_InWord, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InUnsignedInt, 0, null),
  a(p_iseqC, "-", A_PUSH, TPS_InSignedIntFirst, 0, null),
  a(p_iseqC, "+", A_PUSH, TPS_InSignedIntFirst, 0, null),
  a(p_iseqC, "&", A_PUSH, TPS_InXMLEntityFirst, 0, null),
  a(p_iseqC, "~", A_PUSH, TPS_InFileTwiddle, 0, null),
  a(p_iseqC, "/", A_PUSH, TPS_InFileFirst, 0, null),
  a(p_iseqC, ".", A_PUSH, TPS_InPathFirstFirst, 0, null),
  a(null, 0, A_NEXT, TPS_InSpace, 0, null),
];

const actionTPS_InNumWord = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, NUMWORD, null),
  a(p_isalnum, 0, A_NEXT, TPS_InNumWord, 0, null),
  a(p_isspecial, 0, A_NEXT, TPS_InNumWord, 0, null),
  a(p_iseqC, "@", A_PUSH, TPS_InEmail, 0, null),
  a(p_iseqC, "/", A_PUSH, TPS_InFileFirst, 0, null),
  a(p_iseqC, ".", A_PUSH, TPS_InFileNext, 0, null),
  a(p_iseqC, "-", A_PUSH, TPS_InHyphenNumWordFirst, 0, null),
  a(null, 0, A_BINGO, TPS_Base, NUMWORD, null),
];

const actionTPS_InAsciiWord = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, ASCIIWORD, null),
  a(p_isasclet, 0, A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, ".", A_PUSH, TPS_InHostFirstDomain, 0, null),
  a(p_iseqC, ".", A_PUSH, TPS_InFileNext, 0, null),
  a(p_iseqC, "-", A_PUSH, TPS_InHostFirstAN, 0, null),
  a(p_iseqC, "-", A_PUSH, TPS_InHyphenAsciiWordFirst, 0, null),
  a(p_iseqC, "_", A_PUSH, TPS_InHostFirstAN, 0, null),
  a(p_iseqC, "@", A_PUSH, TPS_InEmail, 0, null),
  a(p_iseqC, ":", A_PUSH, TPS_InProtocolFirst, 0, null),
  a(p_iseqC, "/", A_PUSH, TPS_InFileFirst, 0, null),
  a(p_isdigit, 0, A_PUSH, TPS_InHost, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InNumWord, 0, null),
  a(p_isalpha, 0, A_NEXT, TPS_InWord, 0, null),
  a(p_isspecial, 0, A_NEXT, TPS_InWord, 0, null),
  a(null, 0, A_BINGO, TPS_Base, ASCIIWORD, null),
];

const actionTPS_InWord = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, WORD_T, null),
  a(p_isalpha, 0, A_NEXT, TPS_Null, 0, null),
  a(p_isspecial, 0, A_NEXT, TPS_Null, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InNumWord, 0, null),
  a(p_iseqC, "-", A_PUSH, TPS_InHyphenWordFirst, 0, null),
  a(null, 0, A_BINGO, TPS_Base, WORD_T, null),
];

const actionTPS_InUnsignedInt = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, UNSIGNEDINT, null),
  a(p_isdigit, 0, A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, ".", A_PUSH, TPS_InHostFirstDomain, 0, null),
  a(p_iseqC, ".", A_PUSH, TPS_InUDecimalFirst, 0, null),
  a(p_iseqC, "e", A_PUSH, TPS_InMantissaFirst, 0, null),
  a(p_iseqC, "E", A_PUSH, TPS_InMantissaFirst, 0, null),
  a(p_iseqC, "-", A_PUSH, TPS_InHostFirstAN, 0, null),
  a(p_iseqC, "_", A_PUSH, TPS_InHostFirstAN, 0, null),
  a(p_iseqC, "@", A_PUSH, TPS_InEmail, 0, null),
  a(p_isasclet, 0, A_PUSH, TPS_InHost, 0, null),
  a(p_isalpha, 0, A_NEXT, TPS_InNumWord, 0, null),
  a(p_isspecial, 0, A_NEXT, TPS_InNumWord, 0, null),
  a(p_iseqC, "/", A_PUSH, TPS_InFileFirst, 0, null),
  a(null, 0, A_BINGO, TPS_Base, UNSIGNEDINT, null),
];

const actionTPS_InSignedIntFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isdigit, 0, A_NEXT | A_CLEAR, TPS_InSignedInt, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InSignedInt = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, SIGNEDINT, null),
  a(p_isdigit, 0, A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, ".", A_PUSH, TPS_InDecimalFirst, 0, null),
  a(p_iseqC, "e", A_PUSH, TPS_InMantissaFirst, 0, null),
  a(p_iseqC, "E", A_PUSH, TPS_InMantissaFirst, 0, null),
  a(null, 0, A_BINGO, TPS_Base, SIGNEDINT, null),
];

const actionTPS_InSpace = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, SPACE_T, null),
  a(p_iseqC, "<", A_BINGO, TPS_Base, SPACE_T, null),
  a(p_isignore, 0, A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, "-", A_BINGO, TPS_Base, SPACE_T, null),
  a(p_iseqC, "+", A_BINGO, TPS_Base, SPACE_T, null),
  a(p_iseqC, "&", A_BINGO, TPS_Base, SPACE_T, null),
  a(p_iseqC, "/", A_BINGO, TPS_Base, SPACE_T, null),
  a(p_isnotalnum, 0, A_NEXT, TPS_InSpace, 0, null),
  a(null, 0, A_BINGO, TPS_Base, SPACE_T, null),
];

const actionTPS_InUDecimalFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isdigit, 0, A_CLEAR, TPS_InUDecimal, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InUDecimal = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, DECIMAL_T, null),
  a(p_isdigit, 0, A_NEXT, TPS_InUDecimal, 0, null),
  a(p_iseqC, ".", A_PUSH, TPS_InVersionFirst, 0, null),
  a(p_iseqC, "e", A_PUSH, TPS_InMantissaFirst, 0, null),
  a(p_iseqC, "E", A_PUSH, TPS_InMantissaFirst, 0, null),
  a(null, 0, A_BINGO, TPS_Base, DECIMAL_T, null),
];

const actionTPS_InDecimalFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isdigit, 0, A_CLEAR, TPS_InDecimal, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InDecimal = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, DECIMAL_T, null),
  a(p_isdigit, 0, A_NEXT, TPS_InDecimal, 0, null),
  a(p_iseqC, ".", A_PUSH, TPS_InVerVersion, 0, null),
  a(p_iseqC, "e", A_PUSH, TPS_InMantissaFirst, 0, null),
  a(p_iseqC, "E", A_PUSH, TPS_InMantissaFirst, 0, null),
  a(null, 0, A_BINGO, TPS_Base, DECIMAL_T, null),
];

const actionTPS_InVerVersion = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isdigit, 0, A_RERUN, TPS_InSVerVersion, 0, SpecialVerVersion),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InSVerVersion = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isdigit, 0, A_BINGO | A_CLRALL, TPS_InUnsignedInt, SPACE_T, null),
  a(null, 0, A_NEXT, TPS_Null, 0, null),
];

const actionTPS_InVersionFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isdigit, 0, A_CLEAR, TPS_InVersion, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InVersion = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, VERSIONNUMBER, null),
  a(p_isdigit, 0, A_NEXT, TPS_InVersion, 0, null),
  a(p_iseqC, ".", A_PUSH, TPS_InVersionFirst, 0, null),
  a(null, 0, A_BINGO, TPS_Base, VERSIONNUMBER, null),
];

const actionTPS_InMantissaFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isdigit, 0, A_CLEAR, TPS_InMantissa, 0, null),
  a(p_iseqC, "+", A_NEXT, TPS_InMantissaSign, 0, null),
  a(p_iseqC, "-", A_NEXT, TPS_InMantissaSign, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InMantissaSign = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isdigit, 0, A_CLEAR, TPS_InMantissa, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InMantissa = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, SCIENTIFIC, null),
  a(p_isdigit, 0, A_NEXT, TPS_InMantissa, 0, null),
  a(null, 0, A_BINGO, TPS_Base, SCIENTIFIC, null),
];

const actionTPS_InXMLEntityFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, "#", A_NEXT, TPS_InXMLEntityNumFirst, 0, null),
  a(p_isasclet, 0, A_NEXT, TPS_InXMLEntity, 0, null),
  a(p_iseqC, ":", A_NEXT, TPS_InXMLEntity, 0, null),
  a(p_iseqC, "_", A_NEXT, TPS_InXMLEntity, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InXMLEntity = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isalnum, 0, A_NEXT, TPS_InXMLEntity, 0, null),
  a(p_iseqC, ":", A_NEXT, TPS_InXMLEntity, 0, null),
  a(p_iseqC, "_", A_NEXT, TPS_InXMLEntity, 0, null),
  a(p_iseqC, ".", A_NEXT, TPS_InXMLEntity, 0, null),
  a(p_iseqC, "-", A_NEXT, TPS_InXMLEntity, 0, null),
  a(p_iseqC, ";", A_NEXT, TPS_InXMLEntityEnd, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InXMLEntityNumFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, "x", A_NEXT, TPS_InXMLEntityHexNumFirst, 0, null),
  a(p_iseqC, "X", A_NEXT, TPS_InXMLEntityHexNumFirst, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InXMLEntityNum, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InXMLEntityHexNumFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isxdigit, 0, A_NEXT, TPS_InXMLEntityHexNum, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InXMLEntityNum = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InXMLEntityNum, 0, null),
  a(p_iseqC, ";", A_NEXT, TPS_InXMLEntityEnd, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InXMLEntityHexNum = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isxdigit, 0, A_NEXT, TPS_InXMLEntityHexNum, 0, null),
  a(p_iseqC, ";", A_NEXT, TPS_InXMLEntityEnd, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InXMLEntityEnd = [a(null, 0, A_BINGO | A_CLEAR, TPS_Base, XMLENTITY, null)];

const actionTPS_InTagFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, "/", A_PUSH, TPS_InTagCloseFirst, 0, null),
  a(p_iseqC, "!", A_PUSH, TPS_InCommentFirst, 0, null),
  a(p_iseqC, "?", A_PUSH, TPS_InXMLBegin, 0, null),
  a(p_isasclet, 0, A_PUSH, TPS_InTagName, 0, null),
  a(p_iseqC, ":", A_PUSH, TPS_InTagName, 0, null),
  a(p_iseqC, "_", A_PUSH, TPS_InTagName, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InXMLBegin = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  /* <?xml ... */
  /* XXX do we wants states for the m and l ?  Right now this accepts <?xZ */
  a(p_iseqC, "x", A_NEXT, TPS_InTag, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InTagCloseFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isasclet, 0, A_NEXT, TPS_InTagName, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InTagName = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  /* <br/> case */
  a(p_iseqC, "/", A_NEXT, TPS_InTagBeginEnd, 0, null),
  a(p_iseqC, ">", A_NEXT, TPS_InTagEnd, 0, SpecialTags),
  a(p_isspace, 0, A_NEXT, TPS_InTag, 0, SpecialTags),
  a(p_isalnum, 0, A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, ":", A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, "_", A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, ".", A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, "-", A_NEXT, TPS_Null, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InTagBeginEnd = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, ">", A_NEXT, TPS_InTagEnd, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InTag = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, ">", A_NEXT, TPS_InTagEnd, 0, SpecialTags),
  a(p_iseqC, "'", A_NEXT, TPS_InTagEscapeK, 0, null),
  a(p_iseqC, '"', A_NEXT, TPS_InTagEscapeKK, 0, null),
  a(p_isasclet, 0, A_NEXT, TPS_Null, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, "=", A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, "-", A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, "_", A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, "#", A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, "/", A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, ":", A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, ".", A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, "&", A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, "?", A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, "%", A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, "~", A_NEXT, TPS_Null, 0, null),
  a(p_isspace, 0, A_NEXT, TPS_Null, 0, SpecialTags),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InTagEscapeK = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, "\\", A_PUSH, TPS_InTagBackSleshed, 0, null),
  a(p_iseqC, "'", A_NEXT, TPS_InTag, 0, null),
  a(null, 0, A_NEXT, TPS_InTagEscapeK, 0, null),
];

const actionTPS_InTagEscapeKK = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, "\\", A_PUSH, TPS_InTagBackSleshed, 0, null),
  a(p_iseqC, '"', A_NEXT, TPS_InTag, 0, null),
  a(null, 0, A_NEXT, TPS_InTagEscapeKK, 0, null),
];

const actionTPS_InTagBackSleshed = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(null, 0, A_MERGE, TPS_Null, 0, null),
];

const actionTPS_InTagEnd = [a(null, 0, A_BINGO | A_CLRALL, TPS_Base, TAG_T, null)];

const actionTPS_InCommentFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, "-", A_NEXT, TPS_InCommentLast, 0, null),
  /* <!DOCTYPE ...> */
  a(p_iseqC, "D", A_NEXT, TPS_InTag, 0, null),
  a(p_iseqC, "d", A_NEXT, TPS_InTag, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InCommentLast = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, "-", A_NEXT, TPS_InComment, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InComment = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, "-", A_NEXT, TPS_InCloseCommentFirst, 0, null),
  a(null, 0, A_NEXT, TPS_Null, 0, null),
];

const actionTPS_InCloseCommentFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, "-", A_NEXT, TPS_InCloseCommentLast, 0, null),
  a(null, 0, A_NEXT, TPS_InComment, 0, null),
];

const actionTPS_InCloseCommentLast = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, "-", A_NEXT, TPS_Null, 0, null),
  a(p_iseqC, ">", A_NEXT, TPS_InCommentEnd, 0, null),
  a(null, 0, A_NEXT, TPS_InComment, 0, null),
];

const actionTPS_InCommentEnd = [a(null, 0, A_BINGO | A_CLRALL, TPS_Base, TAG_T, null)];

const actionTPS_InHostFirstDomain = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isasclet, 0, A_NEXT, TPS_InHostDomainSecond, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InHost, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InHostDomainSecond = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isasclet, 0, A_NEXT, TPS_InHostDomain, 0, null),
  a(p_isdigit, 0, A_PUSH, TPS_InHost, 0, null),
  a(p_iseqC, "-", A_PUSH, TPS_InHostFirstAN, 0, null),
  a(p_iseqC, "_", A_PUSH, TPS_InHostFirstAN, 0, null),
  a(p_iseqC, ".", A_PUSH, TPS_InHostFirstDomain, 0, null),
  a(p_iseqC, "@", A_PUSH, TPS_InEmail, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InHostDomain = [
  a(p_isEOF, 0, A_BINGO | A_CLRALL, TPS_Base, HOST, null),
  a(p_isasclet, 0, A_NEXT, TPS_InHostDomain, 0, null),
  a(p_isdigit, 0, A_PUSH, TPS_InHost, 0, null),
  a(p_iseqC, ":", A_PUSH, TPS_InPortFirst, 0, null),
  a(p_iseqC, "-", A_PUSH, TPS_InHostFirstAN, 0, null),
  a(p_iseqC, "_", A_PUSH, TPS_InHostFirstAN, 0, null),
  a(p_iseqC, ".", A_PUSH, TPS_InHostFirstDomain, 0, null),
  a(p_iseqC, "@", A_PUSH, TPS_InEmail, 0, null),
  a(p_isdigit, 0, A_POP, TPS_Null, 0, null),
  a(p_isstophost, 0, A_BINGO | A_CLRALL, TPS_InURLPathStart, HOST, null),
  a(p_iseqC, "/", A_PUSH, TPS_InFURL, 0, null),
  a(null, 0, A_BINGO | A_CLRALL, TPS_Base, HOST, null),
];

const actionTPS_InPortFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InPort, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InPort = [
  a(p_isEOF, 0, A_BINGO | A_CLRALL, TPS_Base, HOST, null),
  a(p_isdigit, 0, A_NEXT, TPS_InPort, 0, null),
  a(p_isstophost, 0, A_BINGO | A_CLRALL, TPS_InURLPathStart, HOST, null),
  a(p_iseqC, "/", A_PUSH, TPS_InFURL, 0, null),
  a(null, 0, A_BINGO | A_CLRALL, TPS_Base, HOST, null),
];

const actionTPS_InHostFirstAN = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InHost, 0, null),
  a(p_isasclet, 0, A_NEXT, TPS_InHost, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InHost = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InHost, 0, null),
  a(p_isasclet, 0, A_NEXT, TPS_InHost, 0, null),
  a(p_iseqC, "@", A_PUSH, TPS_InEmail, 0, null),
  a(p_iseqC, ".", A_PUSH, TPS_InHostFirstDomain, 0, null),
  a(p_iseqC, "-", A_PUSH, TPS_InHostFirstAN, 0, null),
  a(p_iseqC, "_", A_PUSH, TPS_InHostFirstAN, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InEmail = [
  a(p_isstophost, 0, A_POP, TPS_Null, 0, null),
  a(p_ishost, 0, A_BINGO | A_CLRALL, TPS_Base, EMAIL, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InFileFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isasclet, 0, A_NEXT, TPS_InFile, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InFile, 0, null),
  a(p_iseqC, ".", A_NEXT, TPS_InPathFirst, 0, null),
  a(p_iseqC, "_", A_NEXT, TPS_InFile, 0, null),
  a(p_iseqC, "~", A_PUSH, TPS_InFileTwiddle, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InFileTwiddle = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isasclet, 0, A_NEXT, TPS_InFile, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InFile, 0, null),
  a(p_iseqC, "_", A_NEXT, TPS_InFile, 0, null),
  a(p_iseqC, "/", A_NEXT, TPS_InFileFirst, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InPathFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isasclet, 0, A_NEXT, TPS_InFile, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InFile, 0, null),
  a(p_iseqC, "_", A_NEXT, TPS_InFile, 0, null),
  a(p_iseqC, ".", A_NEXT, TPS_InPathSecond, 0, null),
  a(p_iseqC, "/", A_NEXT, TPS_InFileFirst, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InPathFirstFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, ".", A_NEXT, TPS_InPathSecond, 0, null),
  a(p_iseqC, "/", A_NEXT, TPS_InFileFirst, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InPathSecond = [
  a(p_isEOF, 0, A_BINGO | A_CLEAR, TPS_Base, FILEPATH, null),
  a(p_iseqC, "/", A_NEXT | A_PUSH, TPS_InFileFirst, 0, null),
  a(p_iseqC, "/", A_BINGO | A_CLEAR, TPS_Base, FILEPATH, null),
  a(p_isspace, 0, A_BINGO | A_CLEAR, TPS_Base, FILEPATH, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InFile = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, FILEPATH, null),
  a(p_isasclet, 0, A_NEXT, TPS_InFile, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InFile, 0, null),
  a(p_iseqC, ".", A_PUSH, TPS_InFileNext, 0, null),
  a(p_iseqC, "_", A_NEXT, TPS_InFile, 0, null),
  a(p_iseqC, "-", A_NEXT, TPS_InFile, 0, null),
  a(p_iseqC, "/", A_PUSH, TPS_InFileFirst, 0, null),
  a(null, 0, A_BINGO, TPS_Base, FILEPATH, null),
];

const actionTPS_InFileNext = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isasclet, 0, A_CLEAR, TPS_InFile, 0, null),
  a(p_isdigit, 0, A_CLEAR, TPS_InFile, 0, null),
  a(p_iseqC, "_", A_CLEAR, TPS_InFile, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InURLPathFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isurlchar, 0, A_NEXT, TPS_InURLPath, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InURLPathStart = [a(null, 0, A_NEXT, TPS_InURLPath, 0, null)];

const actionTPS_InURLPath = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, URLPATH, null),
  a(p_isurlchar, 0, A_NEXT, TPS_InURLPath, 0, null),
  a(null, 0, A_BINGO, TPS_Base, URLPATH, null),
];

const actionTPS_InFURL = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isURLPath, 0, A_BINGO | A_CLRALL, TPS_Base, URL_T, SpecialFURL),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InProtocolFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, "/", A_NEXT, TPS_InProtocolSecond, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InProtocolSecond = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_iseqC, "/", A_NEXT, TPS_InProtocolEnd, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InProtocolEnd = [a(null, 0, A_BINGO | A_CLRALL, TPS_Base, PROTOCOL, null)];

const actionTPS_InHyphenAsciiWordFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isasclet, 0, A_NEXT, TPS_InHyphenAsciiWord, 0, null),
  a(p_isalpha, 0, A_NEXT, TPS_InHyphenWord, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InHyphenDigitLookahead, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InHyphenAsciiWord = [
  a(p_isEOF, 0, A_BINGO | A_CLRALL, TPS_InParseHyphen, ASCIIHWORD, SpecialHyphen),
  a(p_isasclet, 0, A_NEXT, TPS_InHyphenAsciiWord, 0, null),
  a(p_isalpha, 0, A_NEXT, TPS_InHyphenWord, 0, null),
  a(p_isspecial, 0, A_NEXT, TPS_InHyphenWord, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InHyphenNumWord, 0, null),
  a(p_iseqC, "-", A_PUSH, TPS_InHyphenAsciiWordFirst, 0, null),
  a(null, 0, A_BINGO | A_CLRALL, TPS_InParseHyphen, ASCIIHWORD, SpecialHyphen),
];

const actionTPS_InHyphenWordFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isalpha, 0, A_NEXT, TPS_InHyphenWord, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InHyphenDigitLookahead, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InHyphenWord = [
  a(p_isEOF, 0, A_BINGO | A_CLRALL, TPS_InParseHyphen, HWORD, SpecialHyphen),
  a(p_isalpha, 0, A_NEXT, TPS_InHyphenWord, 0, null),
  a(p_isspecial, 0, A_NEXT, TPS_InHyphenWord, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InHyphenNumWord, 0, null),
  a(p_iseqC, "-", A_PUSH, TPS_InHyphenWordFirst, 0, null),
  a(null, 0, A_BINGO | A_CLRALL, TPS_InParseHyphen, HWORD, SpecialHyphen),
];

const actionTPS_InHyphenNumWordFirst = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isalpha, 0, A_NEXT, TPS_InHyphenNumWord, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InHyphenDigitLookahead, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InHyphenNumWord = [
  a(p_isEOF, 0, A_BINGO | A_CLRALL, TPS_InParseHyphen, NUMHWORD, SpecialHyphen),
  a(p_isalnum, 0, A_NEXT, TPS_InHyphenNumWord, 0, null),
  a(p_isspecial, 0, A_NEXT, TPS_InHyphenNumWord, 0, null),
  a(p_iseqC, "-", A_PUSH, TPS_InHyphenNumWordFirst, 0, null),
  a(null, 0, A_BINGO | A_CLRALL, TPS_InParseHyphen, NUMHWORD, SpecialHyphen),
];

const actionTPS_InHyphenDigitLookahead = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InHyphenDigitLookahead, 0, null),
  a(p_isalpha, 0, A_NEXT, TPS_InHyphenNumWord, 0, null),
  a(p_isspecial, 0, A_NEXT, TPS_InHyphenNumWord, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InParseHyphen = [
  a(p_isEOF, 0, A_RERUN, TPS_Base, 0, null),
  a(p_isasclet, 0, A_NEXT, TPS_InHyphenAsciiWordPart, 0, null),
  a(p_isalpha, 0, A_NEXT, TPS_InHyphenWordPart, 0, null),
  a(p_isdigit, 0, A_PUSH, TPS_InHyphenUnsignedInt, 0, null),
  a(p_iseqC, "-", A_PUSH, TPS_InParseHyphenHyphen, 0, null),
  a(null, 0, A_RERUN, TPS_Base, 0, null),
];

const actionTPS_InParseHyphenHyphen = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isalnum, 0, A_BINGO | A_CLEAR, TPS_InParseHyphen, SPACE_T, null),
  a(p_isspecial, 0, A_BINGO | A_CLEAR, TPS_InParseHyphen, SPACE_T, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

const actionTPS_InHyphenWordPart = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, PARTHWORD, null),
  a(p_isalpha, 0, A_NEXT, TPS_InHyphenWordPart, 0, null),
  a(p_isspecial, 0, A_NEXT, TPS_InHyphenWordPart, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InHyphenNumWordPart, 0, null),
  a(null, 0, A_BINGO, TPS_InParseHyphen, PARTHWORD, null),
];

const actionTPS_InHyphenAsciiWordPart = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, ASCIIPARTHWORD, null),
  a(p_isasclet, 0, A_NEXT, TPS_InHyphenAsciiWordPart, 0, null),
  a(p_isalpha, 0, A_NEXT, TPS_InHyphenWordPart, 0, null),
  a(p_isspecial, 0, A_NEXT, TPS_InHyphenWordPart, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_InHyphenNumWordPart, 0, null),
  a(null, 0, A_BINGO, TPS_InParseHyphen, ASCIIPARTHWORD, null),
];

const actionTPS_InHyphenNumWordPart = [
  a(p_isEOF, 0, A_BINGO, TPS_Base, NUMPARTHWORD, null),
  a(p_isalnum, 0, A_NEXT, TPS_InHyphenNumWordPart, 0, null),
  a(p_isspecial, 0, A_NEXT, TPS_InHyphenNumWordPart, 0, null),
  a(null, 0, A_BINGO, TPS_InParseHyphen, NUMPARTHWORD, null),
];

const actionTPS_InHyphenUnsignedInt = [
  a(p_isEOF, 0, A_POP, TPS_Null, 0, null),
  a(p_isdigit, 0, A_NEXT, TPS_Null, 0, null),
  a(p_isalpha, 0, A_CLEAR, TPS_InHyphenNumWordPart, 0, null),
  a(p_isspecial, 0, A_CLEAR, TPS_InHyphenNumWordPart, 0, null),
  a(null, 0, A_POP, TPS_Null, 0, null),
];

/*
 * main table of per-state parser actions
 *
 * order must be the same as the states above!!
 */
const Actions: readonly (readonly ActionItem[])[] = [
  actionTPS_Base,
  actionTPS_InNumWord,
  actionTPS_InAsciiWord,
  actionTPS_InWord,
  actionTPS_InUnsignedInt,
  actionTPS_InSignedIntFirst,
  actionTPS_InSignedInt,
  actionTPS_InSpace,
  actionTPS_InUDecimalFirst,
  actionTPS_InUDecimal,
  actionTPS_InDecimalFirst,
  actionTPS_InDecimal,
  actionTPS_InVerVersion,
  actionTPS_InSVerVersion,
  actionTPS_InVersionFirst,
  actionTPS_InVersion,
  actionTPS_InMantissaFirst,
  actionTPS_InMantissaSign,
  actionTPS_InMantissa,
  actionTPS_InXMLEntityFirst,
  actionTPS_InXMLEntity,
  actionTPS_InXMLEntityNumFirst,
  actionTPS_InXMLEntityNum,
  actionTPS_InXMLEntityHexNumFirst,
  actionTPS_InXMLEntityHexNum,
  actionTPS_InXMLEntityEnd,
  actionTPS_InTagFirst,
  actionTPS_InXMLBegin,
  actionTPS_InTagCloseFirst,
  actionTPS_InTagName,
  actionTPS_InTagBeginEnd,
  actionTPS_InTag,
  actionTPS_InTagEscapeK,
  actionTPS_InTagEscapeKK,
  actionTPS_InTagBackSleshed,
  actionTPS_InTagEnd,
  actionTPS_InCommentFirst,
  actionTPS_InCommentLast,
  actionTPS_InComment,
  actionTPS_InCloseCommentFirst,
  actionTPS_InCloseCommentLast,
  actionTPS_InCommentEnd,
  actionTPS_InHostFirstDomain,
  actionTPS_InHostDomainSecond,
  actionTPS_InHostDomain,
  actionTPS_InPortFirst,
  actionTPS_InPort,
  actionTPS_InHostFirstAN,
  actionTPS_InHost,
  actionTPS_InEmail,
  actionTPS_InFileFirst,
  actionTPS_InFileTwiddle,
  actionTPS_InPathFirst,
  actionTPS_InPathFirstFirst,
  actionTPS_InPathSecond,
  actionTPS_InFile,
  actionTPS_InFileNext,
  actionTPS_InURLPathFirst,
  actionTPS_InURLPathStart,
  actionTPS_InURLPath,
  actionTPS_InFURL,
  actionTPS_InProtocolFirst,
  actionTPS_InProtocolSecond,
  actionTPS_InProtocolEnd,
  actionTPS_InHyphenAsciiWordFirst,
  actionTPS_InHyphenAsciiWord,
  actionTPS_InHyphenWordFirst,
  actionTPS_InHyphenWord,
  actionTPS_InHyphenNumWordFirst,
  actionTPS_InHyphenNumWord,
  actionTPS_InHyphenDigitLookahead,
  actionTPS_InParseHyphen,
  actionTPS_InParseHyphenHyphen,
  actionTPS_InHyphenWordPart,
  actionTPS_InHyphenAsciiWordPart,
  actionTPS_InHyphenNumWordPart,
  actionTPS_InHyphenUnsignedInt,
];

if (Actions.length !== TPS_Null) throw new Error("The parser's action table does not cover its states.");

/* Not in the C: the pop that the memo makes, as a POP action would. */
const POP_AHEAD: ActionItem = { isclass: null, test: -1, c: 0, flags: A_POP, tostate: TPS_Null, type: 0, special: null };

function TParserGet(prs: TParser): boolean {
  let item: ActionItem | null = null;

  if (prs.state.pos >= prs.lenstr) return false;

  prs.token = prs.state.pos;
  prs.state.pushedAtAction = -1;

  /* look at string */
  while (prs.state.pos <= prs.lenstr) {
    prs.state.charlen = prs.state.pos === prs.lenstr ? 0 : 1;

    /* Not in the C: a pushed position at a point known to lead to its pop pops now. */
    if (prs.memo && prs.state.prev && prs.state.pushedAtAction < 0) {
      const key = memoKey(prs, prs.memo);
      if (isDead(prs.memo, key)) {
        item = POP_AHEAD;
        rememberPop(prs, true);
        prs.state = prs.state.prev!;
        if (prs.state.pos >= prs.lenstr) break;
        continue;
      }
      if (prs.state.events === prs.events) visit(prs.state, key);
    }

    const actions = Actions[prs.state.state];
    let index: number;
    if (prs.state.pushedAtAction >= 0) {
      /* After a POP, pick up at the next test */
      index = prs.state.pushedAtAction + 1;
      prs.state.pushedAtAction = -1;
    } else {
      index = 0;
    }

    /* find action by character class */
    while (actions[index].isclass) {
      if (runTest(prs, actions[index])) break;
      index++;
    }
    item = actions[index];

    /* call special handler if exists */
    if (item.special) {
      item.special(prs);
      prs.events++;
    }

    /* BINGO, token is found */
    if (item.flags & A_BINGO) {
      prs.lentoken = prs.state.lentoken;
      prs.state.lentoken = 0;
      prs.type = item.type;
      prs.events++;
    }

    /* do various actions by flags */
    if (item.flags & A_POP) {
      /* pop stored state in stack */
      rememberPop(prs, false);
      prs.state = prs.state.prev!;
    } else if (item.flags & A_PUSH) {
      /* push (store) state in stack */
      prs.state.pushedAtAction = index; /* remember where we push */
      prs.state = newTParserPosition(prs.state, prs.events);
    } else if (item.flags & A_CLEAR) {
      /* clear previous pushed state */
      prs.state.prev = prs.state.prev!.prev;
      prs.events++;
    } else if (item.flags & A_CLRALL) {
      /* clear all previous pushed state */
      prs.state.prev = null;
      prs.events++;
    } else if (item.flags & A_MERGE) {
      /* merge posinfo with current and pushed state */
      const ptr = prs.state;
      prs.state = ptr.prev!;
      prs.state.pos = ptr.pos;
      prs.state.charlen = ptr.charlen;
      prs.state.lentoken = ptr.lentoken;
      prs.events++;
    }
    if (item.flags & A_RERUN) prs.events++;

    /* set new state if pointed */
    if (item.tostate !== TPS_Null) prs.state.state = item.tostate;

    /* check for go away */
    if (item.flags & A_BINGO || (prs.state.pos >= prs.lenstr && (item.flags & A_RERUN) === 0)) break;

    /* go to beginning of loop if we should rerun or we just restore state */
    if (item.flags & (A_RERUN | A_POP)) continue;

    /* move forward */
    if (prs.state.charlen) {
      prs.state.pos++;
      prs.state.lentoken++;
    }
  }

  return item !== null && (item.flags & A_BINGO) !== 0;
}

/** The text as code points, their classes, and where each starts in the string. */
type Text = { text: string; chars: Int32Array; classes: Uint8Array; offsets: Int32Array };

/**
 * Lone surrogates become U+FFFD first, as they would on the way to the
 * database: a UTF-8 text cannot hold them.
 */
function codePoints(input: string): Text {
  const text = input.toWellFormed();
  const chars = new Int32Array(text.length);
  const offsets = new Int32Array(text.length + 1);
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.codePointAt(i)!;
    offsets[n] = i;
    chars[n++] = c;
    if (c > 0xffff) i++;
  }
  offsets[n] = text.length;
  const classes = new Uint8Array(n + 1);
  for (let i = 0; i < n; i++) classes[i] = charClass(chars[i]) | (chars[i] < 0x80 ? ASCII : 0);
  return { text, chars: chars.subarray(0, n), classes, offsets: offsets.subarray(0, n + 1) };
}

/**
 * Each token of the text in order, as `ts_parse('default', text)` gives them:
 * `wanted` says from its type whether to cut its text out, and `onToken`
 * gets those that are wanted. Blanks, tags and the other types the English
 * configuration drops are found but need not be cut out. `memo: false` turns
 * off the memo above, for the test that shows it changes nothing.
 */
export function scanTokens(
  input: string,
  wanted: (type: number) => boolean,
  onToken: (type: number, text: string) => void,
  options: { memo?: boolean } = {},
): void {
  const { text, chars, classes, offsets } = codePoints(input);
  const memo: Memo = options.memo === false ? null : { span: chars.length + 1, dead: [], hosts: null, depth: 0 };
  const prs = TParserInit(chars, classes, memo);
  while (TParserGet(prs)) {
    if (wanted(prs.type)) onToken(prs.type, text.slice(offsets[prs.token], offsets[prs.token + prs.lentoken]));
  }
}

/** Every token of the text, in order, with its type, as `ts_parse('default', text)` gives them. */
export function parseTokens(input: string, options: { memo?: boolean } = {}): Token[] {
  const tokens: Token[] = [];
  scanTokens(input, () => true, (type, text) => tokens.push({ type, text }), options);
  return tokens;
}
