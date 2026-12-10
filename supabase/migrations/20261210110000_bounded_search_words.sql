-- Hostile text can no longer make a write of an item cost seconds to minutes
-- of database time, or fail (USE-145, decision 122, threats 214 and 215).
--
--   * private.search_words: cuts each field's text into bounded pieces before
--     Postgres parses it, and joins the pieces' words within a size budget
--   * item_content.search_text and items.search_text call it, in place of
--     to_tsvector over each whole field; the note and each address are cut
--     to their caps first
--   * complete_enrich_job: a store onto an existing content row makes its
--     words once, not twice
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
-- or one of the ASCII symbols its state accepts. After an '@' the parser
-- starts a second parser, where the next character is, to look for a host;
-- that one can reach the next '@' and start a third, and so on. A second
-- parser that starts at '<' reads a comment or a tag to the end of the
-- piece. The only other second parser, for the path after a host, starts in
-- a state that takes only printable ASCII and no '<', so it stops at the
-- first break character and never begins a guess at '<'. So:
--
--   1. Text. At most the first 200,000 characters of each text are read,
--      the most any field may hold, and a space goes between an '@' and a
--      '<' that follows it. The space changes no word: a host can start at
--      neither, inside a tag '<' is refused outside quotes, and inside quotes
--      or a comment a space is taken like any other character.
--   2. Stretches. A space goes after every 255th character of a stretch with
--      no break character. That bounds every guess that does not begin at
--      '<', and every chain of second parsers. 255 is the regex engine's
--      largest repeat count.
--   3. Pieces. Each text is parsed in pieces of at most 2,048 characters,
--      each ending right after its last break character, so no word is cut.
--      That bounds the '<' guesses: none reads past its piece, and only the
--      parser itself makes one, once for each '<'. The text is read once, in
--      blocks, so cutting the pieces takes time in proportion to its length.
--      Each piece after the first is parsed after a space, which puts the
--      parser in the state it reaches that piece in when it reads the whole
--      text: just after a break, blank, where '.' and '~' are blank too. A
--      parser started on the piece itself would read './configure' as a
--      path where the whole text gives '/configure'.
--   4. Budget. The pieces' tsvectors are joined in order (title, summary and
--      tags, text) while their sizes, summed, stay within 1,000,000 bytes.
--      The first piece that would pass it, and every piece after it, is left
--      out. A join is never larger than its parts, so the joined tsvector
--      stays under Postgres's limit of 1,048,575 bytes and the store cannot
--      fail for size.
--
-- Postgres makes a stored generated column before it checks the row, so the
-- caps of the table's checks do not limit what the parser reads. A note or
-- a saved address past its cap, which only a signed-in user's own request
-- straight to the Data API can send, is cut to its cap (10,000 and 2,048
-- characters) before its words are made, and every other text to 200,000 by
-- rule 1. An insert that meets an existing row makes the generated column
-- twice, for the row it proposes and for the update, so the worker's store
-- updates an existing content row and inserts only when there is none.
--
-- Measured with this function on the same stack: 200,000 characters of each
-- of 35 hostile units take at most 0.89 s ('1e@'; README health check 23
-- times the same text). Four mixes found in review, chains of '@' that each
-- end at '<!--', took up to 1.35 s before rule 1's space and take at most
-- 0.73 s. A worker store of the largest hostile row (a 500-character title, a
-- 4,000-character summary, 20 tags of 40 and 200,000 characters of page
-- text) takes about 0.9 s, onto an existing content row too (1.9 s to 2.0 s
-- before). A hostile note of 10,000 characters takes about 50 ms to save
-- (1.5 s before); a note of 3,000,000 characters is refused in about 0.1 s,
-- what the longest note kept costs (up to 8 s before), and a saved address
-- of 3,000,000 characters in about 10 ms (0.5 s before), of 30,000,000 in
-- about 0.1 s (5.3 s before). 200,000 characters of made-up English take
-- about 33 ms (16 ms whole). tests/db/search-words.test.ts holds the bounds.
--
-- Text with no stretch longer than 255 characters and no piece end gets the
-- same tsvector as before, so ordinary notes and short pages index exactly as
-- they did. Longer texts keep the same lexemes and weights, apart from the
-- differences on purpose; positions after a piece end differ slightly, so
-- ts_rank, which orders items that tie in search, can move for long pages.
-- The deliberate differences, and how far the rank moved in QA's
-- before-and-after measurement, are in docs/ARCHITECTURE.md, section 4, "How
-- saved text becomes search words".
--
-- Changing this function's output changes what stored rows should hold. Do
-- it in a migration that also sets both expressions again, which rewrites
-- both tables, so no row keeps the old words.
--
-- This rewrites items and item_content under an exclusive lock: 2.1 s to
-- 3.4 s per 1,000 items of 20,000 characters on a laptop, in different runs,
-- about 1.6 times what the old expressions take. Saves and searches wait
-- for it.
--
-- Rollback: set item_content.search_text back to the expression in
-- 20261207070000_owner_corrections.sql and items.search_text back to the one
-- in 20261208030000_final_address.sql; then drop the function. That rewrites
-- both tables with the unbounded expressions again: it takes the parser's
-- full time on every hostile row, and fails, changing nothing, if a row
-- stored since holds a text whose words pass 1,048,575 bytes. Then replace
-- complete_enrich_job with its body in 20261208030000_final_address.sql (the
-- same signature, so its grants stay).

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
  c_text    constant integer := 200000;    -- characters read of each text: the most any field may hold
  c_piece   constant integer := 2048;      -- characters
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
    -- 1. At most 200,000 characters of the text, and a space between an '@'
    -- and a '<' that follows it. After an '@' the parser starts a second
    -- parser where the next character is, and only there can a second
    -- parser begin a guess at '<', which reads to the end of the piece.
    v_text := pg_catalog.replace(pg_catalog.left(coalesce(p_texts[v_i], ''), c_text), '@<', '@ <');
    -- 2. A space after every 255th character of a stretch with no break.
    v_text := pg_catalog.regexp_replace(v_text, '[^' || c_breaks || ']{255}', '\& ', 'g');
    -- 3. Pieces of at most 2,048 characters, each ending right after its last
    -- break; the last piece ends with the text. The text is read once, in
    -- blocks of 255 characters (the regex engine's largest repeat count),
    -- and at most a piece and a block are held, so cutting the pieces takes
    -- time in proportion to the length. substr from the start for each
    -- piece would walk every character before it again.
    v_len := pg_catalog.char_length(v_text);
    v_read := 0;
    v_held := '';
    v_lead := '';
    for v_block in select b[1] from pg_catalog.regexp_matches(v_text, '.{1,255}', 'g') as b loop
      v_held := v_held || v_block;
      v_read := v_read + pg_catalog.char_length(v_block);
      while pg_catalog.char_length(v_held) > c_piece or (v_read = v_len and v_held <> '') loop
        v_piece := pg_catalog.left(v_held, c_piece);
        if pg_catalog.char_length(v_held) > c_piece then
          v_end := pg_catalog.regexp_instr(v_piece, '[' || c_breaks || '][^' || c_breaks || ']*$');
          if v_end > 0 then
            v_piece := pg_catalog.left(v_piece, v_end);
          end if;
        end if;
        v_held := pg_catalog.substr(v_held, pg_catalog.char_length(v_piece) + 1);
        -- 4. Each piece parsed on its own, and joined while the pieces fit
        -- the budget. A piece after the text's first is parsed after a
        -- space. Reading the whole text, the parser reaches that piece's
        -- first character just after a break character, in its blank
        -- state, which takes a '.' or a '~' as blank too; a parser started
        -- on the piece itself would read './configure' or '~/bin/tool' as a
        -- path where the whole text gives '/configure' and '/bin/tool'. The
        -- space puts it in that same state, and makes no word.
        v_part := pg_catalog.setweight(pg_catalog.to_tsvector('pg_catalog.english'::regconfig, v_lead || v_piece), c_weights[v_i]);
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
-- (D) as in 20261208030000_final_address.sql. The addresses stay out of the
-- function: they are cut into runs of ASCII letters and digits first, so
-- every guess ends with its run.
--
-- The note is cut to its cap of 10,000 characters first, and each address to
-- its cap of 2,048. Postgres makes a stored generated column before it checks
-- the row, so a longer note or saved address, which only a signed-in user's
-- own request straight to the Data API can send, would otherwise have its
-- words made before items' checks refuse it: an address in time in proportion
-- to its length, about 0.5 s for 3,000,000 characters and 5.3 s for
-- 30,000,000, which the local Data API takes. The address after redirects
-- is cut the same way, though only the worker writes it, after the same
-- check. Every note and address the table keeps is within its cap, so the
-- cuts change no stored row.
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

-- ---------------------------------------------------------------------------
-- complete_enrich_job: the store makes the item's search words once
--
-- The body of 20261208030000_final_address.sql; only the store of the content
-- row changes, and the signature and grants stay as they are. An insert that
-- meets an existing row makes the generated column for the row it proposes
-- before it finds the conflict, and again for the update: an item that has a
-- content row already (a second store, or a store after the owner corrected
-- its title or tags) paid for its words twice. So the store updates the row
-- when there is one and inserts it when there is none. The item is locked
-- first, as every writer of item_content locks it (threat 92), so no content
-- row can appear between the two; the conflict clause stays, for safety, and
-- does what it did before.
-- ---------------------------------------------------------------------------
create or replace function public.complete_enrich_job(
  p_job_id           uuid,
  p_user_id          uuid,
  p_lock_token       uuid,
  p_store_content    boolean,
  p_title            text,
  p_summary          text,
  p_item_type        text,
  p_tags             text[],
  p_extracted_text   text,
  p_model            text,
  p_embedding        double precision[],
  p_embedding_model  text,
  p_ai_input_tokens  bigint,
  p_ai_output_tokens bigint,
  p_embedding_tokens bigint,
  p_final_url        text default null
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_item_id uuid;
  v_job     public.jobs%rowtype;
  v_skip_ai boolean;
begin
  -- A job's item never changes, so it can be read before any lock is taken.
  select j.item_id into v_item_id
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id;
  if not found then
    return false;
  end if;

  -- The item is locked before the job, the same order in which deleting an
  -- item reaches its jobs, so the two cannot deadlock. The lock also makes a
  -- concurrent change to skip_ai wait until this transaction ends, so the
  -- value read here is the value at commit.
  select i.skip_ai into v_skip_ai
    from public.items i
   where i.id = v_item_id and i.user_id = p_user_id
     for update;
  if not found then
    return false;
  end if;

  select * into v_job
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id
     for update;

  if not found
     or v_job.status <> 'running'
     or v_job.kind <> 'enrich'
     or v_job.lock_token is distinct from p_lock_token then
    return false;
  end if;

  if coalesce(p_store_content, false) and not v_skip_ai then
    update public.item_content c
       set title = p_title,
           summary = p_summary,
           item_type = p_item_type,
           tags = coalesce(p_tags, '{}'),
           extracted_text = p_extracted_text,
           model = p_model
     where c.item_id = v_job.item_id and c.user_id = v_job.user_id;
    if not found then
      insert into public.item_content (item_id, user_id, title, summary, item_type, tags, extracted_text, model)
      values (v_job.item_id, v_job.user_id, p_title, p_summary, p_item_type, coalesce(p_tags, '{}'), p_extracted_text, p_model)
      on conflict (item_id) do update
        set title = excluded.title,
            summary = excluded.summary,
            item_type = excluded.item_type,
            tags = excluded.tags,
            extracted_text = excluded.extracted_text,
            model = excluded.model
        where public.item_content.user_id = excluded.user_id;
    end if;
  end if;

  if p_embedding is not null and not v_skip_ai then
    insert into public.item_embeddings (item_id, user_id, model, dimensions, embedding)
    values (v_job.item_id, v_job.user_id, p_embedding_model, pg_catalog.cardinality(p_embedding), p_embedding::extensions.vector)
    on conflict (item_id, model) do update
      set dimensions = excluded.dimensions,
          embedding = excluded.embedding
      where public.item_embeddings.user_id = excluded.user_id;
  end if;

  update public.items i
     set status = 'ready',
         final_url = case
                       when coalesce(p_store_content, false) and not v_skip_ai then p_final_url
                       else i.final_url
                     end
   where i.id = v_job.item_id and i.user_id = v_job.user_id;

  perform private.add_ai_usage(v_job.user_id, p_ai_input_tokens, p_ai_output_tokens, p_embedding_tokens);

  update public.jobs j
     set status = 'done', locked_at = null, lock_token = null, last_error = null
   where j.id = v_job.id and j.user_id = v_job.user_id;

  return true;
end;
$$;
