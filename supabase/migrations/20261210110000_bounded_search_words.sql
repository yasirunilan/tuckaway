-- Hostile text can no longer make a write of an item cost seconds to minutes
-- of database time, or fail (USE-145, decision 122, threats 214 and 215).
--
--   * private.search_words: cuts each field's text into bounded pieces before
--     Postgres parses it, and joins the pieces' words within a size budget
--   * item_content.search_text and items.search_text call it, in place of
--     to_tsvector over each whole field
--
-- Why. Postgres's text-search parser guesses: at '/', '-', '.', '@', '<' and
-- a few more it reads ahead for a path, a host, a hyphenated word, an address
-- or a tag, and goes back when none follows. On text built for it each guess
-- reads to the end, so the time grows with the square of the length. Measured
-- on a local stack (Postgres 17.12, the hosted release), to_tsvector at
-- 20,000 characters: '/.' repeated 1.07 s, 'a-1-' 0.66 s, '<!--' 0.30 s,
-- 'e_x' 0.80 s, 'a1-b2.' 0.48 s, '1e@' 5.9 s, 'a1@' 5.0 s. At the 200,000
-- characters a page text may hold, '/.' would take about 113 s, and the '@'
-- kinds stop with "stack depth limit exceeded" (54001) from about 48,000.
-- About 177,000 characters of hyphenated Chinese make a tsvector past
-- 1,048,575 bytes, which Postgres refuses (54000). A stored generated column
-- is computed again on every update of its row, not only when its inputs
-- change, so each status change, correction and table rewrite paid it again.
-- Through the Data API the roles' 8-second statement timeout fired first:
-- the worker's store failed and was tried again, each time with a new fetch
-- and a new paid description, until the item failed (database_error).
--
-- The rules, worked out from the parser's own tables (src/lib/search/words/
-- parser.ts is a state-by-state port): only a guess that begins at '<' (a
-- tag, a quoted attribute value, a comment) reads past a space. Every other
-- guess stops at the first character that is not a letter, a digit, a joiner
-- or one of the ASCII symbols its state accepts. So:
--
--   1. Stretches. A space goes after every 255th character of a stretch with
--      no break character. That bounds every guess that does not begin at
--      '<'. 255 is the regex engine's largest repeat count.
--   2. Pieces. Each text is parsed in pieces of at most 2,048 characters,
--      each ending right after its last break character, so no word is cut.
--      That bounds the '<' guesses: none reads past its piece.
--   3. Budget. The pieces' tsvectors are joined in order (title, summary and
--      tags, text) while their sizes, summed, stay within 1,000,000 bytes.
--      The first piece that would pass it, and every piece after it, is left
--      out. A join is never larger than its parts, so the joined tsvector
--      stays under Postgres's limit of 1,048,575 bytes and the store cannot
--      fail for size.
--
-- Measured with this function on the same stack, 200,000 characters of each
-- of 31 hostile units take at most 0.91 s ('1e@'), and a worker store of the
-- largest hostile row (a 500-character title, a 4,000-character summary, 20
-- tags of 40 and 200,000 characters of page text) about 0.9 s. A hostile
-- note of 10,000 characters takes at most 0.14 s to save (1.5 s before).
-- 200,000 characters of English take about 55 ms (16 ms whole).
-- tests/db/search-words.test.ts holds the bounds.
--
-- Text with no stretch longer than 255 characters and no piece end gets the
-- same tsvector as before, so ordinary notes and short pages index exactly as
-- they did. Longer texts keep the same lexemes and weights; positions after a
-- piece end differ slightly, which ts_rank over an OR of terms does not read.
-- The deliberate differences are in docs/ARCHITECTURE.md, section 4, "How
-- saved text becomes search words".
--
-- Changing this function's output changes what stored rows should hold. Do
-- it in a migration that also sets both expressions again, which rewrites
-- both tables, so no row keeps the old words.
--
-- This rewrites items and item_content under an exclusive lock: about 2.8 s
-- per 1,000 items of 20,000 characters on a laptop (1.9 s with the old
-- expressions). Saves and searches wait for it.
--
-- Rollback: set item_content.search_text back to the expression in
-- 20261207070000_owner_corrections.sql and items.search_text back to the one
-- in 20261208030000_final_address.sql; then drop the function. That rewrites
-- both tables with the unbounded expressions again: it takes the parser's
-- full time on every hostile row, and fails, changing nothing, if a row
-- stored since holds a text whose words pass 1,048,575 bytes.

-- ---------------------------------------------------------------------------
-- search_words: the words of up to four texts, weighted A, B, C, D in order
--
-- Immutable: it reads no table, no setting and no clock, and calls only
-- pg_catalog functions with fixed arguments, so the same texts always give
-- the same tsvector. pg_column_size is marked stable in the catalog, but it
-- only measures the value it is given. The caller's rights, and a pinned
-- search path.
--
-- Its one error names no input: more than four texts. Size and stack errors
-- can no longer happen here.
-- ---------------------------------------------------------------------------
create function private.search_words(p_texts text[])
returns tsvector
language plpgsql
immutable
parallel safe
set search_path = ''
as $$
declare
  -- Characters that end every guess of the parser that does not begin at '<':
  -- ASCII white space, CJK and full-width punctuation, and general
  -- punctuation. None is a letter, a digit or a joiner. Zero-width and
  -- format characters are left out, so joiners stay inside words.
  -- tests/db/search-words.test.ts checks each against ts_parse, and that
  -- this list equals BREAK_RANGES in tests/fixtures/index-cases.ts. The regex
  -- engine reads \xhhhh as one character; keep the escapes: U+3000 looks
  -- like a space.
  c_breaks  constant text := '\t\n\v\f\r \x3000-\x3002\x3008-\x3011\x3014-\x301f\xff01-\xff0f\xff1a-\xff20\xff3b-\xff40\xff5b-\xff64\x2010-\x2027\x2030-\x205e';
  c_piece   constant integer := 2048;      -- characters
  c_budget  constant integer := 1000000;   -- bytes: pg_column_size of the pieces' tsvectors, summed
  c_weights constant "char"[] := '{A,B,C,D}';
  v_count integer := coalesce(pg_catalog.cardinality(p_texts), 0);
  v_text  text;
  v_len   integer;
  v_at    integer;
  v_piece text;
  v_end   integer;
  v_part  tsvector;
  v_size  integer;
  v_used  integer := 0;
  v_out   tsvector := ''::tsvector;
begin
  if v_count > 4 then
    raise exception using errcode = '22023', message = 'search_words takes at most four texts';
  end if;
  for v_i in 1 .. v_count loop
    -- 1. A space after every 255th character of a stretch with no break.
    v_text := pg_catalog.regexp_replace(coalesce(p_texts[v_i], ''), '[^' || c_breaks || ']{255}', '\& ', 'g');
    v_len := pg_catalog.char_length(v_text);
    v_at := 1;
    while v_at <= v_len loop
      -- 2. At most 2,048 characters, ending right after the last break. The
      -- last piece ends with the text.
      v_piece := pg_catalog.substr(v_text, v_at, c_piece);
      if v_at + c_piece <= v_len then
        v_end := pg_catalog.regexp_instr(v_piece, '[' || c_breaks || '][^' || c_breaks || ']*$');
        if v_end > 0 then
          v_piece := pg_catalog.left(v_piece, v_end);
        end if;
      end if;
      v_at := v_at + pg_catalog.char_length(v_piece);
      -- 3. Each piece parsed on its own, and joined while the pieces fit the
      -- budget.
      v_part := pg_catalog.setweight(pg_catalog.to_tsvector('pg_catalog.english'::regconfig, v_piece), c_weights[v_i]);
      v_size := pg_catalog.pg_column_size(v_part);
      if v_used + v_size > c_budget then
        return v_out;
      end if;
      v_used := v_used + v_size;
      v_out := v_out || v_part;
    end loop;
  end loop;
  return v_out;
end;
$$;

-- Signed-in users save items and change their notes, and the generated column
-- runs the function as the writer, so they need EXECUTE; the worker and the
-- capture-token path write as the service role. Neither needs USAGE on
-- `private`: a generated column holds the function by its id. The API does
-- not expose `private`, so nobody can call it through the Data API.
revoke all on function private.search_words(text[]) from public, anon, authenticated, service_role;
grant execute on function private.search_words(text[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The two search columns
--
-- item_content: the title as shown (A), the summary and tags as shown (B) and
-- the page or image text (C), as in 20261207070000_owner_corrections.sql.
-- items: the note (A) through the function, and the words of both addresses
-- (D) exactly as in 20261208030000_final_address.sql. The addresses stay out
-- of the function: they are cut into runs of ASCII letters and digits first,
-- at most 2,048 characters each, so every guess ends with its run.
-- ---------------------------------------------------------------------------
alter table public.item_content alter column search_text set expression as (
  private.search_words(array[
    coalesce(owner_title, title, ''),
    coalesce(summary, '') || ' ' || private.tags_to_text(private.effective_tags(tags, owner_tags_added, owner_tags_removed)),
    coalesce(extracted_text, '')
  ])
);

alter table public.items alter column search_text set expression as (
  private.search_words(array[coalesce(user_note, '')])
  || setweight(
       to_tsvector(
         'english',
         regexp_replace(
           regexp_replace(coalesce(source_url, ''), '^https?://(www\.)?', '', 'i'),
           '[^a-zA-Z0-9]+', ' ', 'g'
         )
         || ' ' ||
         regexp_replace(
           regexp_replace(coalesce(final_url, ''), '^https?://(www\.)?', '', 'i'),
           '[^a-zA-Z0-9]+', ' ', 'g'
         )
       ),
       'D'
     )
);
