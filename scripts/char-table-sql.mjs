// The queries that read the database's character tables, for the app's word
// cutter (src/lib/search/words, USE-135). Each is read-only, takes no
// arguments, and reads no table: only the text-search parser and the
// `simple` dictionary, given one character at a time.
//
// The parser asks the C library of the database's locale whether a character
// is a letter, a digit or a space, and Postgres's own tables whether it has
// no width. The dictionaries lower-case one character at a time. Neither
// follows Unicode's categories exactly, so the app copies the answers rather
// than working them out. Each character outside ASCII is tried in five short
// texts, chosen so that the parser's answer shows one class:
//
//   chr(c)             a letter starts a word (token type 2)
//   '1' || chr(c)      a digit continues the number (type 22, 2 characters)
//   '<a ' || chr(c) || '>'
//                      a space, or a digit, continues the tag (type 13)
//   '&#x' || chr(c) || ';'
//                      a hex digit makes an entity (type 23)
//   'a' || chr(c) || 'b'
//                      a letter, a digit or a character of no width joins
//                      the word (3 characters)
//
// and lower-cased by the `simple` dictionary. Surrogates are not characters
// in UTF-8, and ASCII is fixed, so neither is tried.

/** The bits of a character's class in src/lib/search/words/char-table.ts. */
export const CHAR_FLAGS = { letter: 1, digit: 2, space: 4, hexDigit: 8, joiner: 16 };

const PROBE = `with cps as (
  select c, pg_catalog.chr(c) as ch
    from pg_catalog.generate_series(128, 1114111) as c
   where c not between 55296 and 57343
),
probe as (
  select c,
         (select p.tokid = 2 from pg_catalog.ts_parse('default', ch) as p limit 1) as letter,
         (select p.tokid = 22 and pg_catalog.length(p.token) = 2 from pg_catalog.ts_parse('default', '1' || ch) as p limit 1) as digit,
         (select p.tokid = 13 from pg_catalog.ts_parse('default', '<a ' || ch || '>') as p limit 1) as tag,
         (select p.tokid = 23 from pg_catalog.ts_parse('default', '&#x' || ch || ';') as p limit 1) as hex,
         (select pg_catalog.length(p.token) = 3 from pg_catalog.ts_parse('default', 'a' || ch || 'b') as p limit 1) as joined,
         pg_catalog.ascii((pg_catalog.ts_lexize('simple', ch))[1]) as lower
    from cps
),
classes as (
  select c,
         (case when letter then 1 else 0 end)
         | (case when digit then 2 else 0 end)
         | (case when tag and not digit then 4 else 0 end)
         | (case when hex then 8 else 0 end)
         | (case when joined and not letter and not digit then 16 else 0 end) as flags,
         lower
    from probe
)`;

/** Every character outside ASCII whose class is not 0 or which lower-cases to another. */
export const CHAR_ROWS_SQL = `${PROBE}
select c, flags, lower
  from classes
 where flags <> 0 or lower <> c
 order by c`;

/**
 * For the owner, in the hosted project's SQL Editor (USE-135): the Postgres
 * version, the database's locale, and a SHA-256 of the same rows as
 * CHAR_ROWS_SQL. When it differs from CHAR_TABLE_DIGEST in char-table.ts, the
 * hosted database cuts some words outside ASCII differently from the local
 * stack. The last column says whether the database keeps a word of exactly
 * 2,047 bytes, which Postgres 17.12, the local stack's release, and the app's
 * cutter do and 17.6 to 17.11 do not. It reads no saved content. About 10
 * seconds on the local stack. The locale column is read by name, so the query
 * also works where it is called daticulocale (Postgres 15 and 16). The README
 * gives the query for the owner to paste; a unit test keeps the two the same.
 */
export const CHAR_TABLE_CHECK_SQL = `${PROBE}
select pg_catalog.current_setting('server_version') as postgres,
       d.datcollate as collate,
       d.datctype as ctype,
       d.datlocprovider as provider,
       -- datlocale from Postgres 17, daticulocale before it.
       coalesce(pg_catalog.to_jsonb(d) ->> 'datlocale', pg_catalog.to_jsonb(d) ->> 'daticulocale') as locale,
       pg_catalog.pg_encoding_to_char(d.encoding) as encoding,
       (select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
                 pg_catalog.string_agg(c || ':' || flags || ':' || lower, ',' order by c), 'UTF8')), 'hex')
          from classes
         where flags <> 0 or lower <> c) as char_table_digest,
       -- Postgres 17.12 keeps a word of exactly 2,047 bytes; earlier releases leave it out.
       pg_catalog.length(pg_catalog.to_tsvector('simple', pg_catalog.repeat('a', 2047))) = 1 as keeps_2047_byte_word
  from pg_catalog.pg_database as d
 where d.datname = pg_catalog.current_database()`;
