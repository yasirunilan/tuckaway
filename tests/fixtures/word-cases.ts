// Texts for the app's word cutter (USE-135). tests/db/words-parity.test.ts
// cuts each in the app and in Postgres and compares; the unit tests in
// src/lib/search/words/ hash the app's output of the fixed texts, so any
// change to it is seen.

const ZWJ = "\u200d";
const ZWNJ = "\u200c";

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
  // Lone surrogates
  "a\ud800b \udc00c",
  // Mixed
  "C++ C# .NET node.js x86-64 3D 4K U.S.A. e.g. i.e. 100% $5 #hashtag @mention",
  "snake_case camelCase kebab-case a.b.c.d 1.2.3a 192.168.0.1 ::1 [2001:db8::1]",
  // One word more than 255 times
  Array.from({ length: 300 }, () => "repeat").join(" "),
  // 20,000 tokens, past the last position
  Array.from({ length: 20000 }, (_, i) => ["alpha", "beta", "the", "gamma"][i % 4]).join(" "),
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
 * Postgres 17.11 and later leave out, and on which 17.6 crashes, so that
 * case is only in english.test.ts.
 */
export const LIMIT_TEXTS: readonly string[] = ["Ⱥ".repeat(682), "Ⱥ".repeat(682) + "a later"];

/**
 * Texts with a token of exactly 2,047 bytes, whose lower case is no longer:
 * words, and an unsigned number, a host, an address and a version, which
 * are only lower-cased. Postgres 17.12 keeps such a token, of any type, as
 * the cutter does (ts_parse.c, `lenlemm > MAXSTRLEN`); 17.6 to 17.11 leave
 * it out with no position (`>=`), so they cut `text` as the cutter cuts
 * `without`.
 */
export const WORD_2047_TEXTS: readonly { text: string; token: string; without: string }[] = [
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
].map(([before, token, after]) => ({ text: before + token + after, token, without: before + after }));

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
 * The first Postgres that keeps a token of exactly 2,047 bytes, as the
 * cutter does: ts_parse.c tests `lenlemm > MAXSTRLEN` from REL_17_12, and
 * `>=` from REL_17_6 to REL_17_11.
 */
export const KEEPS_2047_BYTE_WORD_FROM = serverVersionNum("17.12");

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

/** 16 words, "qaa" to "qdd", each 255 times: as many positions as a lexeme keeps. */
const POSITION_WORDS = Array.from({ length: 16 }, (_, i) => "q" + "abcd"[i >> 2] + "abcd"[i & 3]);
const MANY_POSITIONS = Array.from({ length: 255 }, () => POSITION_WORDS.join(" ")).join(" ") + " ";

/**
 * The shortest texts of two kinds whose tsvectors Postgres refuses, and the
 * bytes of lexemes and positions it names, past MAXSTRPOS (1,048,575). Both
 * are hyphenated compounds of 40 parts of 10 random Chinese characters: a
 * compound gives one lexeme of 1,239 bytes and 40 of 30, all different, so
 * 177,178 characters are enough, fewer than the 200,000 a page text may
 * hold. The second starts with 16 words that keep 255 positions each. One
 * character fewer gives a tsvector both sides cut the same. No word passes
 * 1,239 bytes, so the local stack is safe with them.
 */
export function tsvectorLimitTexts(): { text: string; bytes: number }[] {
  return [
    { text: compounds("", 177_178), bytes: 1_048_578 },
    { text: compounds(MANY_POSITIONS, 192_103), bytes: 1_048_580 },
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
