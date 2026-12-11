// The app's word cutter against Postgres (USE-135). Today's search turns text
// into lexemes with `to_tsvector('english', …)`; once content is encrypted the
// app must do it itself (src/lib/search/words), and any difference would
// change what search finds. Every text below is cut both ways and the two
// tsvectors are compared as Postgres prints them: the same lexemes, each at
// the same positions, or the test fails and prints the text. A text whose
// tsvector Postgres refuses must be refused by the cutter too. A token of
// exactly 2,047 bytes, which the cutter keeps as Postgres 17.12 does, is
// compared only on a stack that keeps it; on an older one, such as 17.6 to
// 17.11, that test fails and says so. So are lexemes of more than 2,047
// bytes, on which releases before 17.11 crash: that test checks the release
// before it sends one.
//
// Nothing here is stored: the texts go to Postgres's functions and back.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import postgres from "postgres";
import { afterAll, describe, expect, inject, it } from "vitest";

import { CHAR_ROWS_SQL, CHAR_TABLE_CHECK_SQL } from "../../scripts/char-table-sql.mjs";
import { aboutText, linkWords, queryTerms, toLexemes, TsvectorTooLong } from "../../src/lib/search/words";
import { CHAR_TABLE_DIGEST } from "../../src/lib/search/words/char-table";
import { charTableRows, lowerWord } from "../../src/lib/search/words/chars";
import { MAX_TSVECTOR_BYTES, tsvectorBytes } from "../../src/lib/search/words/english";
import { parseTokens } from "../../src/lib/search/words/parser";
import { pieceLexemes } from "../../src/lib/search/words/pieces";
import { stemEnglish } from "../../src/lib/search/words/porter2";
import { STOP_WORDS } from "../../src/lib/search/words/stopwords";
import { chineseProse, cyrillicProse, englishProse, INDEX_UNITS, japaneseProse, RULE_TEXTS } from "../fixtures/index-cases";
import { corpusItems, corpusQueries } from "../fixtures/search-corpus";
import {
  CHAIN_TEXTS,
  DEEP_TEXT,
  EDGE_TEXTS,
  GUESS_TEXTS,
  keeps2047ByteWord,
  LIMIT_TEXTS,
  OVER_LIMIT_LEXEME_TEXTS,
  randomSnippets,
  repeatTo,
  seededRandom,
  serverVersionNum,
  tsvectorBoundaryTexts,
  tsvectorLastPositionText,
  tsvectorLimitTexts,
  WORD_2047_TEXTS,
} from "../fixtures/word-cases";

const sql = postgres(inject("supabase").dbUrl, { max: 1, onnotice: () => {} });

afterAll(() => sql.end());

/** The stack's release, as server_version and as server_version_num, which keeps2047ByteWord reads. */
async function serverVersion(): Promise<{ name: string; version: number }> {
  const [row] = await sql`
    select pg_catalog.current_setting('server_version') as name, pg_catalog.current_setting('server_version_num')::int as version`;
  return { name: row.name, version: row.version };
}

const ROOT = new URL("../../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), "utf8");

/** A map of lexemes printed as Postgres prints a tsvector: sorted by their bytes, quotes and backslashes doubled. */
function tsvectorText(lexemes: Map<string, number[]>): string {
  return [...lexemes]
    .map(([lexeme, positions]) => ({ bytes: Buffer.from(lexeme), lexeme, positions }))
    .sort((a, b) => Buffer.compare(a.bytes, b.bytes))
    .map(({ lexeme, positions }) => `'${lexeme.replace(/'/g, "''").replace(/\\/g, "\\\\")}':${positions.join(",")}`)
    .join(" ");
}

const shorten = (text: string, length = 160): string => (text.length > length ? `${text.slice(0, length)}… (${text.length} characters)` : text);

/** What one side has that the other does not, entry by entry. */
function difference(app: string, pg: string): string {
  const entries = (s: string) => new Set(s === "" ? [] : s.split(/ (?=')/));
  const a = entries(app);
  const p = entries(pg);
  const onlyApp = [...a].filter((e) => !p.has(e));
  const onlyPg = [...p].filter((e) => !a.has(e));
  return `app only: ${shorten(onlyApp.join(" "), 300)} | Postgres only: ${shorten(onlyPg.join(" "), 300)}`;
}

/**
 * Cut each text in the app and in Postgres; the differences, one line per
 * text. Postgres compares, so only the texts that differ come back.
 */
async function mismatches(texts: readonly string[], batch = 5000): Promise<string[]> {
  const found: string[] = [];
  for (let start = 0; start < texts.length; start += batch) {
    const slice = texts.slice(start, start + batch);
    const ours = slice.map((text) => tsvectorText(toLexemes(text)));
    const rows = await sql`
      select t.i::int as i, pg_catalog.to_tsvector('english', t.txt)::text as theirs
        from unnest(${slice as string[]}::text[], ${ours}::text[]) with ordinality as t(txt, ours, i)
       where pg_catalog.to_tsvector('english', t.txt)::text is distinct from t.ours`;
    for (const row of rows) {
      const i = row.i - 1;
      found.push(`${JSON.stringify(shorten(slice[i]))}: ${difference(ours[i], row.theirs)}`);
    }
  }
  return found;
}

const SUFFIXES = [
  "s", "es", "ed", "ing", "ly", "ness", "ful", "ation", "ational", "izer", "ization", "ive", "iveness", "ible", "able",
  "ment", "ent", "ism", "ist", "iti", "ous", "ousness", "al", "alism", "aliti", "biliti", "ance", "ence", "er", "ic",
  "ize", "ate", "fulness", "logi", "li", "eed", "eedly", "ingly", "edly", "ied", "ies", "us", "ss",
];

const EXCEPTION_WORDS = [
  "skis", "skies", "dying", "lying", "tying", "idly", "gently", "ugly", "early", "only", "singly", "sky", "news", "howe",
  "atlas", "cosmos", "bias", "andes", "inning", "innings", "outing", "outings", "canning", "herring", "herrings", "earring",
  "earrings", "proceed", "proceeds", "exceed", "exceeds", "succeed", "succeeds", "generate", "generation", "generous",
  "generically", "communism", "community", "communication", "arsenal", "arsenic", "yes", "yellow", "youth", "ya", "y",
  "'tis", "'twas", "'s", "o'clock",
];

/** Every distinct word of the repository's own documents, as written and in lower case. */
function documentWords(): string[] {
  const docs = readdirSync(new URL("docs/", ROOT)).filter((name) => name.endsWith(".md")).map((name) => read(`docs/${name}`));
  const words = new Set<string>();
  for (const text of [...docs, read("README.md")]) {
    for (const chunk of text.split(/\s+/)) if (chunk) words.add(chunk);
    for (const word of text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []) {
      words.add(word);
      words.add(word.toLowerCase());
    }
  }
  return [...words];
}

/** Over 150,000 words: the Snowball vocabulary, the documents' words, both with every suffix, the exceptions and the stop words. */
function wordList(): string[] {
  const vocabulary = read("tests/fixtures/snowball-voc-en.txt").split("\n").filter(Boolean);
  const documents = documentWords();
  const stems = new Set([...vocabulary, ...documents.map((w) => w.toLowerCase())].filter((w) => /^[a-z]+$/.test(w)));
  const matrix = [...stems].flatMap((word) => SUFFIXES.map((suffix) => word + suffix));
  return [...new Set([...vocabulary, ...documents, ...matrix, ...EXCEPTION_WORDS, ...STOP_WORDS])];
}

const SNIPPETS = randomSnippets(5000, 80, 135);

/** Every field of the study's items, as today's search columns index them. */
const CORPUS_FIELDS = corpusItems.flatMap((item) => [item.title, aboutText(item.summary, item.tags), item.text, item.note ?? ""]);

const LINK_PAIRS: [string | null, string | null][] = [
  ...corpusItems.map((item): [string | null, string | null] => [item.url ?? null, null]),
  ["https://example.com/blog/pricing-guide", "https://www.example.com/blog/pricing-guide?ref=feed#top"],
  ["HTTPS://WWW.Example.COM/A_B", "http://www.www.example.org/"],
  ["httpſ://example.com/x", "Https://Www.example.com/ẞ/café"],
  ["example.com/no-scheme", null],
  [null, null],
  ["https://example.com/%E2%9C%93/👍?q=a+b&c=d", "ftp://example.com/x"],
];

/** The study's 60 queries and 2,000 random ones. */
function queryList(): string[] {
  const random = seededRandom(138);
  const words = ["hotel", "the", "price", "example.com/blog", "e-mail", "කිරිබත්", "v1.2", "a.b@c.d", "-7", "don't", "ΣΟΦΟΣ"];
  return [
    ...corpusQueries.map((q) => q.q),
    ...randomSnippets(1000, 260, 136),
    ...Array.from({ length: 1000 }, () => Array.from({ length: 1 + Math.floor(random() * 30) }, () => words[Math.floor(random() * words.length)]).join(" ")),
  ];
}

describe("the app's word cutter against to_tsvector('english', …)", () => {
  it("is compared against Postgres 17 with the English configuration the cutter copies", async () => {
    const row = await serverVersion();
    expect(Math.floor(row.version / 10000), `The cutter copies Postgres 17, and this stack runs Postgres ${row.name}.`).toBe(17);
    // The tests below compare server_version_num with a release worked out
    // by serverVersionNum, so its format is checked against this stack.
    expect(row.version, `server_version_num of Postgres ${row.name}`).toBe(serverVersionNum(row.name));
    // A known case first, so the comparisons below cannot pass on a stack
    // that cuts nothing.
    const [known] = await sql`select pg_catalog.to_tsvector('english', 'the hotels and the hotel')::text as v`;
    expect(known.v).toBe("'hotel':2,5");
    expect(tsvectorText(toLexemes("the hotels and the hotel"))).toBe(known.v);
  });

  it("has the database's character classes and lower-case map", async () => {
    const [check] = await sql.unsafe(CHAR_TABLE_CHECK_SQL);
    const ours = createHash("sha256").update(charTableRows().join(",")).digest("hex");
    expect(ours, "char-table.ts does not match its own digest. Run pnpm exec node scripts/gen-char-table.mjs.").toBe(CHAR_TABLE_DIGEST);
    if (check.char_table_digest !== CHAR_TABLE_DIGEST) {
      // Name the characters, so the change can be judged before the table is rebuilt.
      const theirs = (await sql.unsafe(CHAR_ROWS_SQL)).map((r) => `${r.c}:${r.flags}:${r.lower}`);
      const app = new Set(charTableRows());
      const pg = new Set(theirs);
      const changed = [...theirs.filter((r) => !app.has(r)).map((r) => `Postgres ${r}`), ...[...app].filter((r) => !pg.has(r)).map((r) => `app ${r}`)];
      expect.fail(
        `The stack's character tables differ from char-table.ts (${changed.length} rows, first: ${changed.slice(0, 20).join(", ")}). ` +
          "Run pnpm exec node scripts/gen-char-table.mjs and raise TOKENIZER_VERSION.",
      );
    }
    expect(check.char_table_digest).toBe(CHAR_TABLE_DIGEST);
    // What this stack's release does with a word of exactly 2,047 bytes, by
    // KEEPS_2047_BYTE_WORD_FROM, against what it does: health check 22 in
    // the README shows the same for the hosted project.
    const { version } = await serverVersion();
    expect(
      check.keeps_2047_byte_word,
      `Postgres ${check.postgres} (server_version_num ${version}) ${check.keeps_2047_byte_word ? "keeps" : "leaves out"} a word of exactly ` +
        "2,047 bytes, but KEEPS_2047_BYTE_WORD_FROM in tests/fixtures/word-cases.ts says the other for its release.",
    ).toBe(keeps2047ByteWord(version));
  }, 120_000);

  it("drops the same 127 stop words", async () => {
    const words = [...STOP_WORDS];
    expect(words).toHaveLength(127);
    const rows = await sql`
      select w from pg_catalog.unnest(${words}::text[]) as w
       where pg_catalog.ts_lexize('english_stem', w) <> '{}'::text[]`;
    expect(rows.map((r) => r.w)).toEqual([]);
  });

  it("stems all 29,417 words of Snowball's vocabulary as Postgres's own Snowball stemmer does, stop words included", async () => {
    // to_tsvector drops a stop word before the stemmer sees it, so the tests
    // below never stem those. A dictionary of this session alone, with no
    // stop words, stems every word; it is dropped again at once.
    const vocabulary = read("tests/fixtures/snowball-voc-en.txt").split("\n").filter(Boolean);
    expect(vocabulary).toHaveLength(29_417);
    const different = await sql.begin(async (tx) => {
      await tx`create text search dictionary pg_temp.english_every_word (template = snowball, language = english)`;
      const rows = await tx`
        select w.word, w.ours, (pg_catalog.ts_lexize('pg_temp.english_every_word', w.word))[1] as theirs
          from unnest(${vocabulary}::text[], ${vocabulary.map((word) => stemEnglish(word) || word)}::text[]) as w(word, ours)
         where (pg_catalog.ts_lexize('pg_temp.english_every_word', w.word))[1] is distinct from w.ours`;
      await tx`drop text search dictionary pg_temp.english_every_word`;
      return rows.map((r) => `${r.word}: app ${r.ours} | Postgres ${r.theirs}`);
    });
    expect(different).toEqual([]);
  });

  it("cuts more than 150,000 words the same: the Snowball vocabulary, the documents' words, both with every suffix, and the exceptions", async () => {
    const words = wordList();
    expect(words.length).toBeGreaterThan(150_000);

    expect(await mismatches(words, 20_000)).toEqual([]);

    // A word Postgres takes for a stop word is one in stopwords.ts.
    const lowered = [...new Set(words.map(lowerWord))];
    const stopped = await sql`
      select w from pg_catalog.unnest(${lowered}::text[]) as w
       where pg_catalog.ts_lexize('english_stem', w) = '{}'::text[]`;
    const found = stopped.map((r) => r.w as string);
    expect(found.filter((w) => !STOP_WORDS.has(w))).toEqual([]);
    expect(found.length).toBeGreaterThanOrEqual(127);
  }, 300_000);

  it("cuts the fixed texts the same: word forms, numbers, links, hyphens, tags, other scripts, long words and long texts", async () => {
    expect(await mismatches(EDGE_TEXTS, 10)).toEqual([]);
  }, 60_000);

  it("cuts text that makes the parser guess far ahead the same, chains of addresses, and lexemes at the length limit", async () => {
    expect(await mismatches([...GUESS_TEXTS, ...CHAIN_TEXTS, ...LIMIT_TEXTS], 4)).toEqual([]);
  }, 60_000);

  it("keeps a token of exactly 2,047 bytes as Postgres 17.12 does", async () => {
    for (const { text, token } of WORD_2047_TEXTS) expect(toLexemes(text).has(lowerWord(token)), shorten(text)).toBe(true);
    // A release that leaves such a token out, such as 17.6 to 17.11, cuts
    // these texts differently from the cutter by design, so they are
    // compared only on one that keeps it, as the local stack's 17.12 does.
    const { name, version } = await serverVersion();
    expect(
      keeps2047ByteWord(version),
      `Postgres ${name} leaves out a token of exactly 2,047 bytes, which the cutter keeps, as 17.12 does. ` +
        "Run the parity test on a stack of 17.12 or a later 17.x.",
    ).toBe(true);
    expect(await mismatches(WORD_2047_TEXTS.map((t) => t.text), 1)).toEqual([]);
  });

  it("leaves out a lexeme of more than 2,047 bytes and keeps its word's position, as Postgres 17.12 does", async () => {
    // Lower-casing makes these words longer, words that are stemmed and
    // number-words that are only lower-cased alike. Postgres before 17.11
    // crashes on such a word (seen on 17.6), so the release is checked
    // before any text is sent: ts_parse.c leaves such a lexeme out from
    // REL_17_11 and REL_18_6, before the first releases that keep a token of
    // exactly 2,047 bytes (17.12 and 18.7), which one of the texts holds.
    const { name, version } = await serverVersion();
    expect(
      keeps2047ByteWord(version),
      `Postgres ${name} leaves out a token of exactly 2,047 bytes, which the cutter keeps, and releases before 17.11 crash on a ` +
        "lexeme of more than 2,047 bytes, so these texts were not sent. Run the parity test on a stack of 17.12 or a later 17.x.",
    ).toBe(true);
    expect(await mismatches(OVER_LIMIT_LEXEME_TEXTS, 1)).toEqual([]);
  });

  it("counts each tsvector's bytes as Postgres does, which is what its limit of 1,048,575 bytes counts", async () => {
    // A tsvector made here is CALCDATASIZE (ts_type.h) bytes: an 8-byte
    // header, 4 bytes for each lexeme, then the lexemes and positions that
    // make_tsvector holds to MAXSTRPOS.
    const texts = [...EDGE_TEXTS, ...GUESS_TEXTS, ...CHAIN_TEXTS, ...LIMIT_TEXTS, ...SNIPPETS, ...CORPUS_FIELDS];
    const ours = texts.map((text) => tsvectorBytes(toLexemes(text)));
    const rows = await sql`
      select t.i::int as i, t.ours, pg_catalog.pg_column_size(v.v) - 8 - 4 * pg_catalog.length(v.v) as theirs
        from unnest(${texts}::text[], ${ours}::int[]) with ordinality as t(txt, ours, i),
             lateral (select pg_catalog.to_tsvector('english', t.txt) as v) as v
       where pg_catalog.pg_column_size(v.v) - 8 - 4 * pg_catalog.length(v.v) <> t.ours`;
    expect(rows.map((row) => `${JSON.stringify(shorten(texts[row.i - 1]))}: app ${row.ours} | Postgres ${row.theirs}`)).toEqual([]);
    expect(ours.filter((bytes) => bytes > 0).length).toBeGreaterThan(texts.length / 2);
  }, 60_000);

  it("refuses the texts whose tsvectors pass 1,048,575 bytes where Postgres does, and cuts each one character shorter the same", async () => {
    const limits = tsvectorLimitTexts();
    expect(limits).toHaveLength(2);
    for (const { text, bytes } of limits) {
      let refusal: unknown = null;
      try {
        toLexemes(text);
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeInstanceOf(TsvectorTooLong);
      expect((refusal as TsvectorTooLong).bytes).toBe(bytes);
      // to_tsany.c raises this, naming the same size.
      await expect(sql`select pg_catalog.to_tsvector('english', ${text})::text as v`).rejects.toThrow(
        `string is too long for tsvector (${bytes} bytes, max ${MAX_TSVECTOR_BYTES} bytes)`,
      );
      const below = text.slice(0, -1);
      expect(tsvectorBytes(toLexemes(below))).toBeLessThanOrEqual(MAX_TSVECTOR_BYTES);
      expect(await mismatches([below], 1)).toEqual([]);
    }
  }, 60_000);

  it("cuts a tsvector of exactly 1,048,574 bytes the same, and refuses one of 1,048,576 as Postgres does", async () => {
    // A tsvector's size is always even, so these two sizes pin the limit.
    const [under, over] = tsvectorBoundaryTexts();
    expect(tsvectorBytes(toLexemes(under.text))).toBe(under.bytes);
    const [cut] = await sql`
      select pg_catalog.pg_column_size(v) - 8 - 4 * pg_catalog.length(v) as bytes
        from (select pg_catalog.to_tsvector('english', ${under.text}) as v) as x`;
    expect(cut.bytes).toBe(under.bytes);
    expect(await mismatches([under.text], 1)).toEqual([]);

    let refusal: unknown = null;
    try {
      toLexemes(over.text);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(TsvectorTooLong);
    expect((refusal as TsvectorTooLong).bytes).toBe(over.bytes);
    // Postgres raises the same message, naming the same size and limit.
    await expect(sql`select pg_catalog.to_tsvector('english', ${over.text})::text as v`).rejects.toThrow((refusal as TsvectorTooLong).message);
  }, 60_000);

  it("cuts that tsvector of 1,048,574 bytes the same with every word past the last position, one of them twice", async () => {
    // A lexeme keeps the position 16,383 once, and only the positions it
    // keeps count towards the limit, so the word that comes back adds nothing.
    const late = tsvectorLastPositionText();
    expect(tsvectorBytes(toLexemes(late.text))).toBe(late.bytes);
    const [cut] = await sql`
      select pg_catalog.pg_column_size(v) - 8 - 4 * pg_catalog.length(v) as bytes
        from (select pg_catalog.to_tsvector('english', ${late.text}) as v) as x`;
    expect(cut.bytes).toBe(late.bytes);
    expect(await mismatches([late.text], 1)).toEqual([]);
  }, 60_000);

  it("cuts a chain of 3,500 addresses the same, deeper than the parser without its memo can go", async () => {
    // Postgres takes about 1.4 s here (its time grows with the square of
    // the length), and stops with "stack depth limit exceeded" somewhere
    // between 48,000 and 60,000 characters of it.
    expect(await mismatches([DEEP_TEXT], 1)).toEqual([]);
  }, 60_000);

  it("cuts 5,000 random snippets of hostile text the same", async () => {
    expect(await mismatches(SNIPPETS)).toEqual([]);
  }, 60_000);

  it("cuts every field of the study's 40 items as today's search columns do", async () => {
    expect(await mismatches(CORPUS_FIELDS)).toEqual([]);
  });

  it("builds a link's words as items.search_text does", async () => {
    const pairs = LINK_PAIRS;
    const expected = await sql`
      select pg_catalog.regexp_replace(pg_catalog.regexp_replace(coalesce(t.source_url, ''), '^https?://(www\\.)?', '', 'i'), '[^a-zA-Z0-9]+', ' ', 'g')
             || ' ' ||
             pg_catalog.regexp_replace(pg_catalog.regexp_replace(coalesce(t.final_url, ''), '^https?://(www\\.)?', '', 'i'), '[^a-zA-Z0-9]+', ' ', 'g') as words
        from unnest(${pairs.map((p) => p[0]) as string[]}::text[], ${pairs.map((p) => p[1]) as string[]}::text[]) with ordinality as t(source_url, final_url, i)
       order by t.i`;
    const ours = pairs.map(([source, final]) => linkWords(source, final));
    expect(ours).toEqual(expected.map((r) => r.words));
    expect(await mismatches(ours)).toEqual([]);
  });

  it("copies the expressions of today's search columns, which have not changed", async () => {
    // fields.ts and the corpus test above follow these. When a migration
    // changes one, change fields.ts with it and raise TOKENIZER_VERSION.
    // Since USE-145 each field's text is cut by private.search_words before
    // Postgres parses it: at most 200,000 characters, a space between an "@"
    // and a "<", a space after every 255th character of a stretch with no
    // break character, pieces of at most 2,048 characters, each after the
    // first parsed after a space, and a budget of 1,000,000 bytes
    // (20261210110000_bounded_search_words.sql); the note is cut to its cap
    // of 10,000 characters before that, and each address to its cap of
    // 2,048 before it is cut into words. Every stored note and address is
    // within its cap, so those cuts change no words. Since USE-157
    // (20261211100000_search_words_stand_ins.sql, which set these same
    // expressions again) the function also reads every "@" that ASCII
    // letters or digits, or none, and then another "@" follow as a stand-in,
    // and the "<" of a "<!--" that nothing closes as "^"; neither changes a
    // word, apart from one difference in link words that ordinary text can
    // meet, though rarely (docs/ARCHITECTURE.md, section 4, "Differences on
    // purpose"). Apart from it, text with no longer stretch and no piece end
    // gets the same words as to_tsvector whole, which is what toLexemes is
    // compared with above; tests/db/search-words.test.ts holds that, and the
    // difference. USE-138's twin of the rules, pieces.ts, is compared with
    // the function below.
    const rows = await sql`
      select c.relname as tbl, pg_catalog.pg_get_expr(d.adbin, d.adrelid) as expr
        from pg_catalog.pg_attrdef d
        join pg_catalog.pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
        join pg_catalog.pg_class c on c.oid = d.adrelid
       where d.adrelid in ('public.items'::regclass, 'public.item_content'::regclass) and a.attname = 'search_text'
       order by 1`;
    expect(rows.map((r) => [r.tbl, r.expr])).toEqual([
      [
        "item_content",
        "private.search_words(ARRAY[COALESCE(owner_title, title, ''::text), ((COALESCE(summary, ''::text) || ' '::text) || private.tags_to_text(private.effective_tags(tags, owner_tags_added, owner_tags_removed))), COALESCE(extracted_text, ''::text)])",
      ],
      [
        "items",
        "(private.search_words(ARRAY[\"left\"(COALESCE(user_note, ''::text), 10000)]) || setweight(to_tsvector('english'::regconfig, ((regexp_replace(regexp_replace(\"left\"(COALESCE(source_url, ''::text), 2048), '^https?://(www\\.)?'::text, ''::text, 'i'::text), '[^a-zA-Z0-9]+'::text, ' '::text, 'g'::text) || ' '::text) || regexp_replace(regexp_replace(\"left\"(COALESCE(final_url, ''::text), 2048), '^https?://(www\\.)?'::text, ''::text, 'i'::text), '[^a-zA-Z0-9]+'::text, ' '::text, 'g'::text))), 'D'::\"char\"))",
      ],
    ]);
    const [fn] = await sql`
      select pg_catalog.pg_get_functiondef('public.search_items(text, double precision[], text, double precision, integer, double precision)'::regprocedure) as def`;
    for (const part of ["pg_catalog.left(coalesce(p_query, ''), 200)", "'[!-/:-@\\[-`{-~]+'", "order by first_at, u.lexeme", "limit 12"]) {
      expect(fn.def).toContain(part);
    }
  });

  it("cuts a text in pieces as private.search_words does: hostile text, prose in four scripts, and a text for each rule (USE-138)", async () => {
    // The words only: search keeps no positions. Short of the function's
    // budget of 1,000,000 bytes, which pieces.ts doesn't have.
    const texts = [
      ...RULE_TEXTS,
      ...INDEX_UNITS.map((unit) => repeatTo(unit, 10_000)),
      ...[englishProse, cyrillicProse, chineseProse, japaneseProse].map((prose) => prose(50_000)),
      ...randomSnippets(200, 6_000, 138),
      ...CORPUS_FIELDS,
    ];
    const rows = await sql`
      select pg_catalog.tsvector_to_array(private.search_words(array[t.txt])) as words
        from unnest(${texts}::text[]) with ordinality as t(txt, i)
       order by t.i`;
    const different = rows
      .map((row, i) => ({ text: texts[i], app: pieceLexemes(texts[i]).sort(), theirs: (row.words as string[]).sort() }))
      .filter(({ app, theirs }) => JSON.stringify(app) !== JSON.stringify(theirs))
      .map(({ text, app, theirs }) => `${JSON.stringify(shorten(text))}: ${difference(app.map((w) => `'${w}'`).join(" "), theirs.map((w) => `'${w}'`).join(" "))}`);
    expect(different).toEqual([]);
    expect(rows.filter((row) => row.words.length > 0).length).toBeGreaterThan(200);
  }, 60_000);

  it("makes the same query terms as search_items, for the study's 60 queries and 2,000 random ones", async () => {
    const queries = queryList();
    expect(queries).toHaveLength(2060);
    // The term rule of search_items (20261208070000_search_ranking.sql), as
    // the same SQL.
    const rows = await sql`
      select q.i::int as i,
             array(
               select t.lexeme from (
                 select u.lexeme, pg_catalog.min(p.pos) as first_at
                   from pg_catalog.unnest(
                          pg_catalog.to_tsvector('pg_catalog.english'::regconfig, pg_catalog.left(coalesce(q.txt, ''), 200))
                          || pg_catalog.to_tsvector(
                               'pg_catalog.english'::regconfig,
                               pg_catalog.regexp_replace(pg_catalog.left(coalesce(q.txt, ''), 200), '[!-/:-@\\[-\`{-~]+', ' ', 'g')
                             )
                        ) as u(lexeme, positions, weights),
                        pg_catalog.unnest(u.positions) as p(pos)
                  group by u.lexeme
                  order by first_at, u.lexeme
                  limit 12
               ) t
               order by t.first_at, t.lexeme
             ) as terms
        from pg_catalog.unnest(${queries}::text[]) with ordinality as q(txt, i)
       order by q.i`;
    const different = rows
      .map((row) => ({ query: queries[row.i - 1], pg: row.terms as string[] }))
      .filter(({ query, pg }) => JSON.stringify(queryTerms(query)) !== JSON.stringify(pg))
      .map(({ query, pg }) => `${JSON.stringify(shorten(query))}: app ${JSON.stringify(queryTerms(query))} | Postgres ${JSON.stringify(pg)}`);
    expect(different).toEqual([]);
    // Most queries have terms, so the comparison above is not of empty lists.
    expect(rows.filter((row) => row.terms.length > 0).length).toBeGreaterThan(1900);
  }, 60_000);

  it("finds the same tokens with the parser's memo off and on, over all the texts above", () => {
    // The memo (parser.ts) only skips work whose end is already known. This
    // shows it changes no token, on the same texts Postgres judged above.
    const queries = queryList();
    const texts = [
      ...wordList(),
      ...EDGE_TEXTS,
      ...GUESS_TEXTS,
      ...CHAIN_TEXTS,
      ...LIMIT_TEXTS,
      ...WORD_2047_TEXTS.map((t) => t.text),
      ...OVER_LIMIT_LEXEME_TEXTS,
      ...tsvectorLimitTexts().map(({ text }) => text),
      ...tsvectorBoundaryTexts().map(({ text }) => text),
      tsvectorLastPositionText().text,
      ...SNIPPETS,
      ...CORPUS_FIELDS,
      ...LINK_PAIRS.map(([source, final]) => linkWords(source, final)),
      ...queries,
      ...queries.map((q) => q.replace(/[!-/:-@[-`{-~]+/g, " ")),
    ];
    const different = texts.filter((text) => JSON.stringify(parseTokens(text, { memo: false })) !== JSON.stringify(parseTokens(text)));
    expect(different.map((text) => shorten(text))).toEqual([]);
    expect(texts.length).toBeGreaterThan(150_000);
  }, 300_000);
});
