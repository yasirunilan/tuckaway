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
  // Spaces
  "a\u00a0b a\u2003b a\u3000b a\u200bb a\u2028b tab\there line\nbreak cr\rlf",
  // Long words, in UTF-8 bytes
  "a".repeat(999),
  "a".repeat(1000),
  "a".repeat(1001),
  "a".repeat(1002),
  "x".repeat(994) + "ations",
  "x".repeat(995) + "ations",
  "é".repeat(500),
  "é".repeat(501),
  "a".repeat(2046),
  "a".repeat(2047),
  "a".repeat(2047) + " after",
  "b".repeat(2048) + " after",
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

/**
 * Each guess unit at 4,000 characters, which Postgres cuts in well under a
 * second. Not in the digest of version.test.ts, which was taken before these
 * were added; the parity test compares them with Postgres.
 */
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
