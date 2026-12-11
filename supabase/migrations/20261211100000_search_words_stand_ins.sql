-- The database makes the search words of text built to be slow in about a
-- quarter of the time, with the same words but for one difference on
-- purpose in some link words (USE-157, decisions 122 and 127, threat 214).
--
--   * private.search_words: two rules that change no word, apart from that
--     difference (below), take away the parser's slowest guesses, and the
--     stretch rule runs in the block loop;
--     the same signature, the same numbers (200,000, 255, 2,048, 1,000,000)
--     and the same grants
--   * item_content.search_text and items.search_text: their expressions set
--     again, unchanged, so both tables are rewritten with the new function
--
-- Why. On 11 Dec 2026 README health check 24 timed the function of
-- 20261210110000_bounded_search_words.sql on the hosted project at 4.2 s for
-- its text, 200,001 characters of '1e@1e@…' (4,199 ms and 4,217 ms), about
-- 4.9 times a laptop's 0.86 s. The worker gives up on a database call after
-- 5 s, and its slowest store takes about as long as that one call, so a busy
-- moment could push a store of such text past the limit and fail the item.
--
-- Where the time went, on a laptop's local stack (Postgres 17.12), for that
-- text: 96 ms the stretch rule's regexp_replace, 8 ms cutting the pieces and
-- about 710 ms Postgres's parser. After an '@' in a word or a host, the
-- parser starts a second parser to look for a host. In '1e@1e@…' the second
-- parser reaches the next '@' twice: on its host path, where it uses up its
-- "looking for a host" flag and goes back, and on its number-word path, where
-- it starts a third parser. So each '@' started a chain to the end of its
-- 255-character stretch. A second parser that reaches the next '@' along that
-- path ends with a number-word or an address, never a host, and no host
-- starts at an '@', so an '@' that ASCII letters or digits, or none, and then
-- another '@' follow can never begin an address, whatever comes after. Next
-- came comments: each '<!--' that nothing closes reads to the end of its
-- piece and fails.
--
-- The rules (src/lib/search/words/parser.ts is a state-by-state port of the
-- parser's tables, which they were worked out from):
--
--   1. The '@' rule. In each piece, every '@' that ASCII letters or digits,
--      or none, and then another '@' follow (@(?=[A-Za-z0-9]*@)) is read as
--      a stand-in, one of '$', '*', '(', ')', '[' and ']'. None is named in
--      the parser's tables, none is a letter, a digit, a joiner or a space,
--      and each is a URL character, as '@' is, so in every state but the
--      address one the parser does with it exactly what it does with that
--      '@', and it never starts the second parser. Only a link's path can
--      hold it inside a word (the url and url_path words), so the piece's
--      words get it back as '@'. The stand-in used is the first that
--      nowhere in the piece comes after a '/' and a run of URL characters,
--      the only place a link's path could hold it already, so putting it
--      back is exact. When all six do, '$' is used and not put back: the
--      one difference (below). After the rule no second parser starts a
--      third: a parser reaches a later '@' along its number-word path only
--      through ASCII letters and digits, or none, and the rule made the '@'
--      before them a stand-in.
--   2. The comment rule. In each piece, the '<' of every '<!--' that no
--      '-->' starting 4 or more characters later closes is read as '^'. Such
--      a comment reads to the end of the piece and fails, and a failed '<'
--      is a blank. '^' is named nowhere in the tables and, like '<', is not a
--      URL character, so it is a blank in every state. A comment that
--      something closes keeps its '<'.
--   3. The stretch rule moves into the block loop. When a text has a stretch
--      of 255 characters with no break (one regex test), the space after
--      every 255th character of a stretch is added block by block, as the
--      text is read once; a block is no longer than a stretch, so it needs at
--      most one. The output is the text the regexp_replace made, without its
--      0.1 s, and a text with no such stretch pays only the test.
--
-- Measured on a laptop's local stack, 200,000 characters each, best of 3,
-- before and now: '1e@' 0.85 s and 0.05 s, and every other '@' chain of the
-- known texts that took 0.6 s to 0.85 s (the four mixes included) 0.05 s to
-- 0.06 s now; '@@@…' and 'a@a@…', never among those chains, 0.11 s to
-- 0.14 s and 0.07 s to 0.09 s; '<!--' 0.43 s and 0.02 s. The slowest known
-- text is now 'x_x_x_…', which guesses a host at each '_' to the end of its
-- stretch: about 0.3 s before and 0.21 s to 0.23 s now, as are its kin
-- ('e_', 'a_', '_e_e', '~/'); README health check 24 times it instead. The
-- words of the worker's largest hostile store (a 500-character title, a
-- 4,000-character summary, 20 tags of 40 and 200,000 characters of page
-- text) take at most about 0.23 s, where they took about 0.9 s. 200,000
-- characters of hyphenated Chinese, which fill the budget, take 35 ms (90 ms
-- before), and 200,000 characters of this repository's documents 27 ms
-- (27 ms), each for the same tsvector. A search under this function (every
-- unit of 1 to 3 symbols over 29 symbols, every pair of 49 known units,
-- every unit of 1 to 4 symbols over 12 guess symbols) found nothing slower
-- than those guesses. tests/db/search-words.test.ts holds the bounds.
--
-- Every text gets the same tsvector as before, as long as each piece in
-- which the '@' rule reads an '@' as a stand-in has a free stand-in. The one
-- difference: in a piece of up to 2,048 characters where each of '$', '*',
-- '(', ')', '[' and ']' comes after a '/' and a run of URL characters, every
-- '@' in a link's path that ASCII letters or digits, or none, and then
-- another '@' follow reads '$' in that link's two words (url and url_path):
-- 'x.yz/@a@b@c.example' reads 'x.yz/$a$b@c.example', and 'x.yz/@@b' reads
-- 'x.yz/$@b'. Positions, weights and every other word, the link's host
-- included, stay the same. The six need not be in links: paths, routes and
-- globs count too, so ordinary text can get there. 'app/[slug]/page.tsx',
-- 'app/(shop)/cart', 'routes/$id.tsx' and 'src/**/*.ts' hold all six, though
-- Postgres reads none of them as a link, and a page or note that names them
-- and links to a Mastodon-style profile,
-- 'https://social.example/@kim@example.org', in the same piece gets
-- 'social.example/$kim@example.org' and '/$kim@example.org' for that link's
-- words. A row stored before gets it when this migration rewrites the
-- tables. It changes only the words of the item that holds the text. This is
-- USE-157's owner question 1, and the owner's answer is recorded on USE-157
-- (docs/ARCHITECTURE.md, section 4, "Differences on purpose").
--
-- This rewrites items and item_content under an exclusive lock, as
-- 20261210110000 did, and in the same time, since ordinary text costs what it
-- did: 3.2 s to 4.5 s per 1,000 items of 20,000 characters on a busy laptop,
-- in different runs, where 20261210110000's function took 3.1 s to 4.1 s in
-- the same runs (2.1 s to 3.4 s on a quieter one). Saves and searches wait
-- for it.
--
-- Rollback: replace the function with its body in
-- 20261210110000_bounded_search_words.sql, then set both expressions again
-- from the same file, which rewrites both tables with that function.

-- ---------------------------------------------------------------------------
-- search_words: the words of up to four texts, weighted A, B, C, D in order
--
-- Immutable: it reads no table, no setting and no clock, and calls only
-- pg_catalog functions with fixed arguments, so the same texts always give
-- the same tsvector. pg_column_size is marked stable in the catalog, but it
-- only measures the value it is given. The caller's rights, and a pinned
-- search path. Its one error names no input: more than four texts.
-- create or replace keeps its owner and its privileges.
-- ---------------------------------------------------------------------------
create or replace function private.search_words(p_texts text[])
returns tsvector
language plpgsql
immutable
parallel safe
set search_path = ''
as $$
declare
  -- Characters that end every guess of the parser that does not begin at '<'
  -- (unchanged from 20261210110000_bounded_search_words.sql): ASCII white
  -- space, CJK and full-width punctuation, and general punctuation. None is a
  -- letter, a digit or a joiner. tests/db/search-words.test.ts checks each
  -- against ts_parse, and that this list equals BREAK_RANGES in
  -- tests/fixtures/index-cases.ts. The regex engine reads \xhhhh as one
  -- character; keep the escapes: U+3000 looks like a space.
  c_breaks  constant text := '\t\n\v\f\r \x3000-\x3002\x3008-\x3011\x3014-\x301f\xff01-\xff0f\xff1a-\xff20\xff3b-\xff40\xff5b-\xff64\x2010-\x2027\x2030-\x205e';
  c_text    constant integer := 200000;    -- characters read of each text: the most any field may hold
  c_stretch constant integer := 255;       -- the longest stretch with no break; the regex engine's largest repeat count
  c_piece   constant integer := 2048;      -- characters parsed at once
  c_budget  constant integer := 1000000;   -- bytes: pg_column_size of the pieces' tsvectors, summed
  c_weights constant "char"[] := '{A,B,C,D}';
  v_count integer := coalesce(pg_catalog.cardinality(p_texts), 0);
  v_text  text;
  v_len   integer;
  v_read  integer;
  v_block text;
  v_held  text;
  v_piece text;
  v_lead  text;
  v_long  boolean;
  v_run   integer;
  v_first integer;
  v_cut   integer;
  v_end   integer;
  v_close integer;
  v_x     text;
  v_exact boolean;
  v_part  tsvector;
  v_size  integer;
  v_used  integer := 0;
  v_out   tsvector := ''::tsvector;
begin
  if v_count > 4 then
    raise exception using errcode = '22023', message = 'search_words takes at most four texts';
  end if;
  for v_i in 1 .. v_count loop
    -- 1. At most 200,000 characters of the text, and a space between an '@'
    -- and a '<' that follows it.
    v_text := pg_catalog.replace(pg_catalog.left(coalesce(p_texts[v_i], ''), c_text), '@<', '@ <');
    -- 2. A space after every 255th character of a stretch with no break, made
    -- in the block loop below and only for a text that has such a stretch.
    v_long := v_text ~ ('[^' || c_breaks || ']{' || c_stretch || '}');
    v_len := pg_catalog.char_length(v_text);
    v_read := 0;
    v_held := '';
    v_lead := '';
    v_run := 0;
    for v_block in select b[1] from pg_catalog.regexp_matches(v_text, '.{1,' || c_stretch || '}', 'g') as b loop
      v_read := v_read + pg_catalog.char_length(v_block);
      if v_long then
        -- v_run counts the characters since the last break or added space. A
        -- block is no longer than a stretch, so it needs at most one space.
        v_first := pg_catalog.regexp_instr(v_block, '[' || c_breaks || ']');
        if v_run + (case when v_first = 0 then pg_catalog.char_length(v_block) else v_first - 1 end) >= c_stretch then
          v_cut := c_stretch - v_run;
          v_block := pg_catalog.left(v_block, v_cut) || ' ' || pg_catalog.substr(v_block, v_cut + 1);
          v_first := v_cut + 1;
        end if;
        if v_first = 0 then
          v_run := v_run + pg_catalog.char_length(v_block);
        else
          v_run := pg_catalog.char_length(v_block) - pg_catalog.regexp_instr(v_block, '[' || c_breaks || '][^' || c_breaks || ']*$');
        end if;
      end if;
      v_held := v_held || v_block;
      while pg_catalog.char_length(v_held) > c_piece or (v_read = v_len and v_held <> '') loop
        -- 3. Pieces of at most 2,048 characters, each ending right after its
        -- last break; the last piece ends with the text.
        v_piece := pg_catalog.left(v_held, c_piece);
        if pg_catalog.char_length(v_held) > c_piece then
          v_end := pg_catalog.regexp_instr(v_piece, '[' || c_breaks || '][^' || c_breaks || ']*$');
          if v_end > 0 then
            v_piece := pg_catalog.left(v_piece, v_end);
          end if;
        end if;
        v_held := pg_catalog.substr(v_held, pg_catalog.char_length(v_piece) + 1);
        -- 4. An '@' that ASCII letters or digits, or none, and then another
        -- '@' follow can never begin an address, but the parser starts a
        -- second parser after it, which reaches the next such '@' and starts a
        -- third. Each such '@' is read as a stand-in, which the parser treats
        -- as it treats that '@' in every state but the address one. Only a
        -- link's path can hold the stand-in in a word, so it is put back as
        -- '@' in the piece's words; the first stand-in that nowhere in the
        -- piece comes after a '/' and a run of URL characters is used, so
        -- putting it back is exact. When all six do, in paths, routes and
        -- globs as well as links, '$' is used and not put back.
        v_x := null;
        v_exact := false;
        if pg_catalog.strpos(v_piece, '@') > 0 and v_piece ~ '@[A-Za-z0-9]*@' then
          v_x := case when v_piece !~ '/[]!#-;=?-[_a-z~]*\$' then '$'
                      when v_piece !~ '/[]!#-;=?-[_a-z~]*\*' then '*'
                      when v_piece !~ '/[]!#-;=?-[_a-z~]*\(' then '('
                      when v_piece !~ '/[]!#-;=?-[_a-z~]*\)' then ')'
                      when v_piece !~ '/[]!#-;=?-[_a-z~]*\[' then '['
                      when v_piece !~ '/[]!#-;=?-[_a-z~]*\]' then ']' end;
          v_exact := v_x is not null;
          v_x := coalesce(v_x, '$');
          v_piece := pg_catalog.regexp_replace(v_piece, '@(?=[A-Za-z0-9]*@)', v_x, 'g');
        end if;
        -- 5. A '<!--' that no '-->' starting 4 or more characters later closes
        -- reads to the end of the piece and fails, and a failed '<' is a blank.
        -- Its '<' is read as '^', which the parser treats as a failed '<'.
        if pg_catalog.strpos(v_piece, '<!--') > 0 then
          v_close := pg_catalog.strpos(pg_catalog.reverse(v_piece), '>--');
          v_close := case when v_close = 0 then 0 else pg_catalog.char_length(v_piece) - v_close - 1 end;
          v_piece := pg_catalog.left(v_piece, greatest(v_close - 4, 0))
                     || pg_catalog.replace(pg_catalog.substr(v_piece, greatest(v_close - 4, 0) + 1), '<!--', '^!--');
        end if;
        -- 6. Each piece parsed on its own, a piece after the first after a
        -- space, and joined while the pieces fit the budget.
        v_part := pg_catalog.to_tsvector('pg_catalog.english'::regconfig, v_lead || v_piece);
        if v_exact and pg_catalog.strpos(v_part::text, v_x) > 0 then
          v_part := pg_catalog.replace(v_part::text, v_x, '@')::tsvector;
        end if;
        v_part := pg_catalog.setweight(v_part, c_weights[v_i]);
        v_lead := ' ';
        v_size := pg_catalog.pg_column_size(v_part);
        if v_used + v_size > c_budget then
          return v_out;
        end if;
        v_used := v_used + v_size;
        v_out := v_out || v_part;
      end loop;
    end loop;
  end loop;
  return v_out;
end;
$$;

-- The same privileges as 20261210110000_bounded_search_words.sql: signed-in
-- users and the service role write rows whose generated columns run it, and
-- no other role may.
revoke all on function private.search_words(text[]) from public, anon, authenticated, service_role;
grant execute on function private.search_words(text[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The two search columns: the expressions of
-- 20261210110000_bounded_search_words.sql, byte for byte. Setting them again
-- rewrites both tables, so every stored row holds what the function now
-- gives: every row keeps its words, and a row whose text meets the one
-- difference gets it.
-- ---------------------------------------------------------------------------
alter table public.item_content alter column search_text set expression as (
  private.search_words(array[
    coalesce(owner_title, title, ''),
    coalesce(summary, '') || ' ' || private.tags_to_text(private.effective_tags(tags, owner_tags_added, owner_tags_removed)),
    coalesce(extracted_text, '')
  ])
);

alter table public.items alter column search_text set expression as (
  private.search_words(array[left(coalesce(user_note, ''), 10000)])
  || setweight(
       to_tsvector(
         'english',
         regexp_replace(
           regexp_replace(left(coalesce(source_url, ''), 2048), '^https?://(www\.)?', '', 'i'),
           '[^a-zA-Z0-9]+', ' ', 'g'
         )
         || ' ' ||
         regexp_replace(
           regexp_replace(left(coalesce(final_url, ''), 2048), '^https?://(www\.)?', '', 'i'),
           '[^a-zA-Z0-9]+', ' ', 'g'
         )
       ),
       'D'
     )
);
