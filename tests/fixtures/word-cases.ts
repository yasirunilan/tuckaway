// Texts for the app's word cutter (USE-135). tests/db/words-parity.test.ts
// cuts each in the app and in Postgres and compares; the unit tests in
// src/lib/search/words/ hash the app's output of the fixed texts, so any
// change to it is seen.

const ZWJ = "\u200d";
const ZWNJ = "\u200c";
/** The Kelvin sign, a letter of 3 bytes whose lower case, "k", takes 1. */
const KELVIN = "\u212a";

/** Texts chosen for the parser's states and the dictionaries' edges. */
export const EDGE_TEXTS: readonly string[] = [
  // Plurals and other word forms
  "the hotels and the hotel",
  "running runs ran runner runners happily happiness generously generalization generalizations",
  "communication communities arsenal arsenic general generous news skies skis dying lying tying",
  "proceed proceeding exceeded succeeding innings outings cannings herrings earrings",
  "idly gently ugly early only singly sky atlas cosmos bias andes howe",
  "agreement agreed feed feeding hoping hopped filing filled conditional rational relational",
  "valency hesitancy digitizer conformably radically differently analogously vietnamization",
  "predication operator feudalism decisiveness hopefulness callousness formality sensitivity",
  "triplicate formative formalize electricity electrical hopeful goodness revival allowance",
  "inference airliner gyroscopic adjustable defensible irritant replacement adjustment dependent",
  "adoption homologou communism activate angularity homologous effective bowdlerize probate rate cease",
  "controll roll yelling yellow yay say saying cry crying by ayyy yyy",
  // Numbers
  "42 -7 +7 3.14 -1.5e10 .5 1,000 1e3 2nd 10x 0.5.1 1.2e+5 -0 007 1_000 12:30 3/4",
  // Versions and files
  "v1.2.3 1.2.3 1.2.3.4 /usr/local/x.txt ~/notes/a_b.md ../x/y ./a a/b/c.d file.tar.gz C:\\path\\x",
  // Links
  "https://example.com/blog/pricing-guide?x=1 http://www.example.com:8080/a/b?c=d#e example.com/path www.example.com",
  "ftp://files.example.org/x https://example.com:443 http://localhost:3000/x HTTPS://EXAMPLE.COM/A mailto:a@b.co",
  "https://example.com/a(b)c https://example.com/%E2%9C%93 https://sub.example.co.uk/x_y-z~1",
  // Email addresses
  "a.b@example.com x_y+tag@sub.example.org @handle user@localhost a@b@c.d first.last@example.co.uk",
  // Hyphens
  "e-mail foo-bar-42 2-ply x-1 café-au-lait self-employed -- a--b -a-b- co-op-2-go well-being re-élan",
  // Apostrophes
  "don't O'Neill rock\u2019n\u2019roll it's the dog's bones 'quoted'",
  // Tags and entities
  "<b>bold</b> &amp; &#169; &#x1F600; &nbsp; <br/> <img src='x.png' alt=\"y\">",
  "<script>var hidden = 1</script> visible <style>p { color: red }</style> shown",
  "<!-- a comment --> after <!DOCTYPE html> <?xml version='1.0'?> <a href=\"x\">link</a> a < b > c",
  // Accented and capital letters, Greek, dotted I, sharp s
  "café Café CAFÉ naïve Ångström façade ÉCOLE Œuvre",
  "ΣΟΦΟΣ σοφός Σίσυφος ΟΔΥΣΣΕΥΣ",
  "İstanbul İ ı ISTANBUL",
  "ẞ ß STRASSE Straße",
  // Sinhala, with ZWJ and ZWNJ
  "කිරිබත් හදන හැටි",
  `ක්${ZWJ}රමයක් ශ්${ZWJ}රී ලංකාව ක${ZWNJ}ම`,
  "සහල් කෝප්ප දෙකක් පොල්කිරි සමඟ තම්බන්න.",
  // Emoji, CJK, Arabic, combining marks, Devanagari
  "😀 👍🏽 family 👨\u200d👩\u200d👧 ok👍",
  "東京 日本語のテキスト 한국어",
  "مرحبا بالعالم",
  "e\u0301te\u0301 cafe\u0301 a\u0308",
  "हिन्दी नमस्ते",
  // Letters outside the BMP, two UTF-16 units each: Deseret, which has
  // upper and lower case (𐐀 lower-cases to 𐐨), Mathematical letters (𝐀) and
  // CJK Extension B (𠀀). Alone, inside words, with English endings, in
  // addresses, links and paths, and in hyphenated words.
  "𐐀𐐁𐐂 𐐨𐐩𐐪 𐐔𐐯𐑅𐐨𐑉𐐯𐐻 𝐀𝐁𝐂 𝐚𝐛𝐜 𝐇𝐨𝐭𝐞𝐥𝐬 𠀀𠀁𠀂",
  "a𐐀b x𝐀y 𠀀x 東𠀀京 𐐀ations running𝐀s hotel𐐀s 𝐀nnouncements",
  "a𐐀b@example.com 𐐀@𐐀.com user@ex𐐀mple.com x@b𝐀.co 𐐀𐐁.example.com www.𐐀𐐁.com",
  "https://ex𝐀mple.com/𐐀/𠀀?q=𐐀#𝐀 example.com/𐐀𐐁 /𐐀/𝐀.txt v1.𐐀 1.𐐀2",
  "𐐀-𝐀-𠀀 re-𐐀ntry self-𝐀ware 𐐀-1 1-𐐀 x-𠀀-y 𐐀-hotels-𝐀s",
  // Spaces
  "a\u00a0b a\u2003b a\u3000b a\u200bb a\u2028b tab\there line\nbreak cr\rlf",
  // Long words, in UTF-8 bytes. A word of exactly 2,047 bytes is in
  // WORD_2047_TEXTS below.
  "a".repeat(999),
  "a".repeat(1000),
  "a".repeat(1001),
  "a".repeat(1002),
  "x".repeat(994) + "ations",
  "x".repeat(995) + "ations",
  "é".repeat(500),
  "é".repeat(501),
  "a".repeat(2046),
  "b".repeat(2048) + " after",
  // Words of 999 to 1,003 bytes made of letters of 2, 3 and 4 bytes, with
  // English endings: stemmed up to 1,000 bytes and only lower-cased above,
  // where a count of UTF-16 units or of characters would still stem them.
  "é".repeat(497) + "ingly",
  "é".repeat(497) + "ations",
  "é".repeat(498) + "ingly",
  "é".repeat(498) + "ations",
  "É".repeat(498) + "ATIONS",
  "ක".repeat(331) + "running",
  "ක".repeat(331) + "runnings",
  "ක".repeat(332) + "running",
  "𐐀".repeat(248) + "running",
  "𐐀".repeat(249) + "ings",
  "𐐀".repeat(249) + "ations",
  "hotels " + "é".repeat(498) + "ations hotel",
  // Words over 1,000 bytes as written whose lower case takes fewer: 332
  // Kelvin signs (996 bytes) and 500 "İ" (1,000), lower-cased to 332 "k" and
  // 500 "i", then an English ending. dict_snowball.c tests the length of the
  // word as written, so neither is stemmed; a count after lower-casing would
  // stem both.
  KELVIN.repeat(332) + "ations",
  "x " + "İ".repeat(500) + "running y",
  // A word of 1,000 bytes as written whose lower case takes more: 497 "Ⱥ"
  // (994 bytes), lower-cased to 497 "ⱥ" (1,491), then an English ending.
  // dict_snowball.c tests the length as written, so it is stemmed; a count
  // after lower-casing, or of the longer of the two, would not stem it. Its
  // lexeme takes 1,496 bytes, under the 2,047 a lexeme may take, so it is
  // safe on 17.6 too.
  "Ⱥ".repeat(497) + "ations",
  // Words of more than 2,047 bytes made of letters of 2, 3 and 4 bytes, each
  // before a word that is not a stop word, and the longest of each letter
  // under the limit. A word over the limit is dropped with no position, so
  // "hotel" is at 1; counted in UTF-16 units or in characters it would be
  // under the limit and push "hotel" to 2. The Kelvin sign and the dotted
  // capital I lower-case to one byte, so a count after lower-casing would
  // also add a lexeme. Postgres drops such a word before it lower-cases it,
  // so these are safe on releases before 17.11 too, such as 17.6; letters
  // whose lower case is longer, such as "Ⱥ", are not.
  "é".repeat(1023) + " hotels",
  "é".repeat(1024) + " hotels",
  "東".repeat(682) + " hotels",
  "東".repeat(683) + " hotels",
  "𐐀".repeat(511) + " hotels",
  "𐐀".repeat(512) + " hotels",
  "\u212a".repeat(682) + " hotels",
  "\u212a".repeat(683) + " hotels",
  "İ".repeat(1023) + " hotels",
  "İ".repeat(1100) + " hotels",
  "ok " + "ක".repeat(700) + " running",
  "before " + "é".repeat(1100) + " the hotels",
  "日本語のテキストはスペースなしで書かれます".repeat(34).slice(0, 700) + " hotels",
  // Tokens of more than 2,047 bytes that are not words of letters: a
  // version, numbers (unsigned, decimal and signed), a link, an address, a
  // host, a path and hyphenated words, each before a word that is not a stop
  // word. Postgres drops a token over the limit with no position whatever
  // its type (ts_parse.c tests `type > 0 && lenlemm > MAXSTRLEN` before any
  // dictionary sees it), and keeps a link's host and a hyphenated word's
  // parts that are under it. A rule kept for words alone, or skipped for a
  // token with a hyphen, moves "hotel". All ASCII, so safe on 17.6.
  Array.from({ length: 1100 }, () => "1").join(".") + " hotels",
  "1".repeat(2100) + " hotels",
  "3." + "14159265358979".repeat(150) + " hotels",
  "-" + "7".repeat(2100) + " hotels",
  "https://example.com/" + "a".repeat(2100) + " hotels",
  "mail " + "a".repeat(2100) + "@example.com hotels",
  "a".repeat(2100) + ".example.com hotels",
  "/" + "a".repeat(2100) + "/x.txt hotels",
  "ab-".repeat(700) + "cd hotels",
  "a1-".repeat(700) + "cd hotels",
  "re-" + "x".repeat(2100) + " hotels",
  // Number-words of more than 2,047 bytes that hold letters outside ASCII,
  // each before a word that is not a stop word: letters and digits (numword),
  // and hyphenated words with digits (numhword) and their parts with digits
  // (hword_numpart). Like the tokens above they are only lower-cased, but
  // they can hold letters of 2 to 4 bytes, so counted in UTF-16 units they
  // are under the limit, and those of the Kelvin sign and "İ" are under it
  // once lower-cased too: either count moves "hotel". Each is over the limit
  // as written, so Postgres drops it before it lower-cases it, and none holds
  // a letter whose lower case is longer, so these are safe on 17.6 too.
  "東京2026年".repeat(160) + " hotels",
  "ක1".repeat(600) + " hotels",
  "1" + "é".repeat(1100) + " hotels",
  "1" + KELVIN.repeat(683) + " hotels",
  "1" + "İ".repeat(1024) + " hotels",
  "x-" + "1é".repeat(700) + " hotels",
  "a1-" + "é".repeat(1100) + " hotels",
  // Lone surrogates
  "a\ud800b \udc00c",
  // Mixed
  "C++ C# .NET node.js x86-64 3D 4K U.S.A. e.g. i.e. 100% $5 #hashtag @mention",
  "snake_case camelCase kebab-case a.b.c.d 1.2.3a 192.168.0.1 ::1 [2001:db8::1]",
  // One word more than 255 times
  Array.from({ length: 300 }, () => "repeat").join(" "),
  // 20,000 tokens, past the last position
  Array.from({ length: 20000 }, (_, i) => ["alpha", "beta", "the", "gamma"][i % 4]).join(" "),
  // Words that come back past the last position. Postgres gives a lexeme the
  // position 16,383 once (to_tsany.c, uniqueWORD()), so "rare" is at 1 and
  // 16,383, and "late", first seen past it, at 16,383 alone. The text above
  // cannot show this: each of its lexemes has its 255 positions by then.
  "rare " + "the ".repeat(16400) + "rare rare rare late late",
];

/**
 * Short units that, repeated, make the parser guess far ahead and go back:
 * hosts, numbers, hyphens, tags, paths, links and addresses that never
 * finish. Postgres takes time in the square of the length on "/.", "a-1-"
 * and "a1@", and on "a1@", "x@1" and "@1a" it goes one level deeper for each
 * "@" (docs/THREAT_MODEL.md). speed.test.ts times each at 200,000
 * characters; GUESS_TEXTS holds them at a length Postgres cuts quickly.
 */
export const GUESS_UNITS: readonly string[] = [
  "a.", "1-", "-a", "<a", "http://", "a@", "&#x", "/.", "1.", "a-1-", "~/", "a_1_", "x.y-z/", "a1@", "x@1", "@1a", "a.b@", "@@",
];

/** `unit` repeated, cut to `length` characters. */
export function repeatTo(unit: string, length: number): string {
  return unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
}

/** Each guess unit at 4,000 characters, which Postgres cuts in well under a second. */
export const GUESS_TEXTS: readonly string[] = GUESS_UNITS.map((unit) => repeatTo(unit, 4000));

/**
 * Chains of addresses that end in a real one, "a1@a1@…a1@b.cd": only the
 * last "@" starts a host, and the chain of second parsers that reaches it is
 * as deep as the count. Counts around 64, where the memo stops a chain and
 * starts it again (HOST_DEPTH in parser.ts), and past it.
 */
export const CHAIN_TEXTS: readonly string[] = [1, 63, 64, 65, 127, 128, 129, 1000].map((count) => "a1@".repeat(count) + "b.cd");

/**
 * 3,500 "a1@": a chain of second parsers deeper than the parser without its
 * memo can follow in Node's default stack, which Postgres still cuts (in
 * about 1.4 s).
 */
export const DEEP_TEXT = "a1@".repeat(3500);

/**
 * Words at the lexeme length limit: "Ⱥ" is 2 bytes and its lower case "ⱥ"
 * 3, so these words of 1,364 and 1,365 bytes make lexemes of 2,046 and
 * 2,047 bytes, the longest a tsvector holds. One more "Ⱥ" makes a lexeme
 * that Postgres leaves out from REL_17_11 and REL_18_6, and on which earlier
 * releases crash (seen on 17.6), so that case is in OVER_LIMIT_LEXEME_TEXTS
 * below.
 */
export const LIMIT_TEXTS: readonly string[] = ["Ⱥ".repeat(682), "Ⱥ".repeat(682) + "a later"];

/**
 * Texts whose lexemes pass 2,047 bytes, because "Ⱥ" (2 bytes) lower-cases to
 * "ⱥ" (3): words, a number-word, and a hyphenated number-word with its part
 * with digits. None of them is stemmed: each takes more than 1,000 bytes as
 * written, and a word that long is only lower-cased, so no stemmed word
 * reaches 2,047 bytes. Each token is at most 2,047 bytes as written, so it
 * takes a position, and Postgres leaves its lexeme out from REL_17_11 and
 * REL_18_6, whichever dictionary the token goes to (ts_parse.c tests
 * `lexeme_len > MAXSTRLEN` on what each one gives), as the cutter does.
 * Earlier releases crash on them (seen on 17.6), so the parity test sends
 * them only to a release that keeps a token of exactly 2,047 bytes
 * (keeps2047ByteWord), as the second text needs: ts_parse.c leaves such a
 * lexeme out from REL_17_11 and REL_18_6, before the first releases that keep
 * that token, 17.12 and 18.7.
 */
export const OVER_LIMIT_LEXEME_TEXTS: readonly string[] = [
  "Ⱥ".repeat(683) + " later",
  "Ⱥ".repeat(1023) + "a later",
  "x " + "Ⱥ".repeat(700) + " hotels",
  "1" + "Ⱥ".repeat(700) + " hotels",
  "x-1" + "Ⱥ".repeat(700) + " hotels",
];

/**
 * Pairs of spellings that lower-case alike, either side of a limit (USE-159).
 * Postgres cuts each token on its own bytes, counted as written, so in each
 * text the two spellings fall either side of the 1,000-byte limit on
 * stemming or the 2,047-byte limit on tokens, and get different lexemes. A
 * memo of tokens keyed by their lower case would give the second spelling
 * the first one's. None has a token of exactly 2,047 bytes or a lexeme of
 * more than 2,047, so the parity test sends them to any release. The set
 * "case-pairs" in src/lib/search/words/version.test.ts holds their output,
 * so they never change.
 */
export const CASE_PAIR_TEXTS: readonly string[] = [
  // 1,000 bytes as written, which is stemmed, and 1,497, which is not.
  "Ⱥ".repeat(497) + "ations " + "ⱥ".repeat(497) + "ations",
  // 1,002 bytes, which is not stemmed, and 338, which is.
  KELVIN.repeat(332) + "ations " + "k".repeat(332) + "ations",
  // 2,049 bytes, which is dropped with no position, and 683, which is kept.
  KELVIN.repeat(683) + " " + "k".repeat(683) + " hotels",
  // 2,048 bytes and 1,024: "İ" is 2 bytes and lower-cases to "i".
  "İ".repeat(1024) + " " + "i".repeat(1024) + " hotels",
  // Number-words, which are only lower-cased: 2,050 bytes and 684.
  "1" + KELVIN.repeat(683) + " 1" + "k".repeat(683) + " hotels",
];

/**
 * Texts with a token of exactly 2,047 bytes, whose lower case is no longer:
 * words, and an unsigned number, a host, an address and a version, which
 * are only lower-cased. Postgres 17.12 keeps such a token, of any type, as
 * the cutter does (ts_parse.c, `lenlemm > MAXSTRLEN`); 17.6 to 17.11 leave
 * it out with no position (`>=`), so the parity test compares these only on
 * a release that keeps it (keeps2047ByteWord).
 */
export const WORD_2047_TEXTS: readonly { text: string; token: string }[] = [
  ["", "a".repeat(2047), ""],
  ["", "a".repeat(2047), " after"],
  ["", "x".repeat(2047), " later"],
  ["before ", "Q".repeat(2047), " after"],
  ["one ", "É".repeat(1023) + "A", " two"],
  ["x ", "𐐀".repeat(511) + "abc", " y"],
  ["see ", "1".repeat(2047), " hotels"],
  ["", "a".repeat(2043) + ".com", " hotels"],
  ["mail ", "a".repeat(2035) + "@example.com", " hotels"],
  ["", Array.from({ length: 1024 }, () => "1").join("."), " hotels"],
].map(([before, token, after]) => ({ text: before + token + after, token }));

/**
 * A release as Postgres's server_version_num gives it: major * 10000 +
 * minor (PG_VERSION_NUM, from configure.ac and meson.build), so 17.6 is
 * 170006 and 17.12 is 170012. Reads "17.12" and also "17.12 (Debian …)".
 */
export function serverVersionNum(version: string): number {
  const [, major, minor] = version.match(/^(\d+)\.(\d+)\b/) ?? [];
  if (major === undefined) throw new Error(`Not a Postgres release: ${version}`);
  return Number(major) * 10000 + Number(minor);
}

/**
 * For each major release of Postgres, its first release that keeps a token
 * of exactly 2,047 bytes, as the cutter does. ts_parse.c tests `lenlemm >
 * MAXSTRLEN` from REL_17_12 and REL_18_7, and `>=`, which drops the token,
 * before them: 17.6 to 17.11 and 18.0 to 18.6 drop it. A server_version_num
 * compared with another major's release would give the wrong rule (18.0 is
 * 180000, above 17.12's 170012), so each major has its own.
 */
export const KEEPS_2047_BYTE_WORD_FROM: ReadonlyMap<number, number> = new Map([
  [17, serverVersionNum("17.12")],
  [18, serverVersionNum("18.7")],
]);

/**
 * Whether the Postgres of this server_version_num keeps a token of exactly
 * 2,047 bytes. Throws for a major release not in KEEPS_2047_BYTE_WORD_FROM,
 * so that a stack moved to one stops the parity test with that message
 * rather than being held to another release's rule.
 */
export function keeps2047ByteWord(version: number): boolean {
  const major = Math.floor(version / 10000);
  const from = KEEPS_2047_BYTE_WORD_FROM.get(major);
  if (from === undefined) {
    throw new Error(
      `Postgres ${major} (server_version_num ${version}) is not in KEEPS_2047_BYTE_WORD_FROM, so the tests do not know whether it keeps ` +
        `a token of exactly 2,047 bytes. Read parsetext() in src/backend/tsearch/ts_parse.c at its releases and add the first that tests ` +
        "`lenlemm > MAXSTRLEN`.",
    );
  }
  return version >= from;
}

/** `start`, then hyphenated compounds of 40 parts of 10 random Chinese characters, cut to `length` characters. */
function compounds(start: string, length: number): string {
  const random = seededRandom(1234);
  const letter = () => String.fromCodePoint(0x4e00 + Math.floor(random() * (0x9fff - 0x4e00)));
  let text = start;
  while (text.length < length) {
    const parts = Array.from({ length: 40 }, () => Array.from({ length: 10 }, letter).join(""));
    text += parts.join("-") + " ";
  }
  return text.slice(0, length);
}

/**
 * 16 words, "qaa" to "qdd", each 300 times: more often than the 255
 * positions a lexeme keeps, so each drops 45 of its occurrences.
 */
const POSITION_WORDS = Array.from({ length: 16 }, (_, i) => "q" + "abcd"[i >> 2] + "abcd"[i & 3]);
const MANY_POSITIONS = Array.from({ length: 300 }, () => POSITION_WORDS.join(" ")).join(" ") + " ";

/**
 * The shortest texts of two kinds whose tsvectors Postgres refuses, and the
 * bytes of lexemes and positions it names, past MAXSTRPOS (1,048,575). Both
 * are hyphenated compounds of 40 parts of 10 random Chinese characters: a
 * compound gives one lexeme of 1,239 bytes and 40 of 30, all different, so
 * 177,178 characters are enough, fewer than the 200,000 a page text may
 * hold. The second starts with 16 words that occur 300 times each, of
 * which each lexeme keeps 255 positions. Postgres counts only those it
 * keeps, so it cuts that text one character shorter at 1,048,572 bytes; a
 * count of every occurrence would add 1,440 bytes and refuse it. One
 * character fewer gives a tsvector both sides cut the same. No word passes
 * 1,239 bytes, so the local stack is safe with them.
 */
export function tsvectorLimitTexts(): { text: string; bytes: number }[] {
  return [
    { text: compounds("", 177_178), bytes: 1_048_578 },
    { text: compounds(MANY_POSITIONS, 194_983), bytes: 1_048_580 },
  ];
}

/** Consonants but y, s and l: a word of them has no vowel, so Porter2 leaves it as it is, and none is a stop word. */
const CONSONANTS = "bcdfghjkmnpqrtvwxz";

/** Word `index` of `length` consonants. Its first three letters number it, so each word is a lexeme of its own. */
function consonantWord(index: number, length: number): string {
  let head = "";
  for (let k = 0, n = index; k < 3; k++, n = Math.floor(n / CONSONANTS.length)) head += CONSONANTS[n % CONSONANTS.length];
  return head + "z".repeat(length - 3);
}

/**
 * The texts either side of the limit: a tsvector of 1,048,574 bytes, which
 * Postgres and the cutter both cut, and one of 1,048,576, which both refuse.
 * A tsvector's size is always even, so these two pin MAXSTRPOS (1,048,575)
 * exactly. Each word is a lexeme with one position, so a word of L letters,
 * L even, takes L + 4 bytes: 1,044 words of 1,000 letters take 1,048,176,
 * and a last word of 394 letters (398 bytes) makes 1,048,574, or one of 396
 * (400 bytes) 1,048,576. The sizes are worked out here, not by the cutter.
 */
export function tsvectorBoundaryTexts(): { text: string; bytes: number }[] {
  const words = Array.from({ length: 1044 }, (_, i) => consonantWord(i, 1000));
  return [
    { text: [...words, consonantWord(1044, 394)].join(" "), bytes: 1_048_574 },
    { text: [...words, consonantWord(1044, 396)].join(" "), bytes: 1_048_576 },
  ];
}

/**
 * The text of 1,048,574 bytes above with every word past the last position:
 * 16,383 stop words come first, so each word is at 16,383, and its first
 * word comes again at the end. Postgres gives a lexeme the position 16,383
 * once (to_tsany.c, uniqueWORD()) and counts only the positions it keeps, so
 * it cuts this text at 1,048,574 bytes too. A size that counted the
 * occurrence that keeps no position, or a second 16,383, would be 1,048,576,
 * and the text would be refused.
 */
export function tsvectorLastPositionText(): { text: string; bytes: number } {
  const [under] = tsvectorBoundaryTexts();
  return { text: "the ".repeat(16_383) + under.text + " " + consonantWord(0, 1000), bytes: under.bytes };
}

/** Characters for the random snippets: ones that steer the parser, and letters from several scripts. */
const SNIPPET_ALPHABET = [
  ..."abcxyzAEXeE",
  ..."0123456789",
  ..."..--//@@::__++~&;<>'#?=%",
  ..."!\"$*()[]{}|\\^`,",
  ..."éÉüßİıΣς",
  ..."කිරිබත්",
  ZWJ,
  ZWNJ,
  "\u0301",
  "\u00a0",
  "😀",
  "東",
  // Letters outside the BMP: Deseret upper and lower case, Mathematical, CJK Extension B.
  "𐐀",
  "𐐨",
  "𝐀",
  "𠀀",
  " ",
  " ",
  " ",
  "\n",
];

/** A small seeded generator (mulberry32), so every run tests the same texts. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `count` snippets of 1 to `maxLength` characters from the alphabet above, the same on every run. */
export function randomSnippets(count: number, maxLength: number, seed: number): string[] {
  const random = seededRandom(seed);
  return Array.from({ length: count }, () => {
    const length = 1 + Math.floor(random() * maxLength);
    let text = "";
    for (let i = 0; i < length; i++) text += SNIPPET_ALPHABET[Math.floor(random() * SNIPPET_ALPHABET.length)];
    return text;
  });
}
