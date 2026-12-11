-- Every screen can read content stored sealed (USE-136, decisions 125 and
-- 128, threats 221 and 222). Part 3 of encrypting saved content at rest.
--
--   * items and item_content: a bytea twin for each content column,
--     <column>_sealed, holding a value sealed with the account's own key
--     (src/lib/crypto/content.ts): 0x01, then a 12-byte IV, a 16-byte tag and
--     the ciphertext, bound to the table and column, the account and the
--     item. Nothing writes them yet: USE-137 does, and until then every one
--     is null.
--   * At most one of each pair is set. The app reads the sealed one when it
--     is set, otherwise the readable one: there is no version column, because
--     a row can hold both forms, field by field (decision 125).
--   * items_kind_has_payload accepts a link's address and a note's text in
--     either form.
--   * search_items returns six more columns: the sealed address and note, and
--     the owner's and the AI's titles apart with their sealed twins, so the
--     app opens what is sealed and picks the title itself.
--
-- The checks, one per column or pair so that each can be broken once in a
-- test:
--
--   <column>_sealed_shape: null, or between 29 bytes and N, first byte 0x01.
--     N is the largest value a column can hold sealed: its largest readable
--     value at 4 bytes a character (a final address is ASCII; a tag list is
--     JSON, with 6 bytes for an escaped character), plus 29. A JSON string
--     sent for a bytea becomes that text's own bytes, which this refuses.
--     substring, not get_byte: get_byte raises another error on an empty
--     value. final_url_sealed is allowed on links only, as final_url is.
--   <column>_one_form: never both forms. tags is `not null default '{}'`, so
--     its pair is "no readable tags, or no sealed ones".
--
-- The database cannot tell a value sealed with the right key from one sealed
-- with another, or moved from another row: the app finds that out when it
-- opens it, and shows one fixed state in its place (docs/DESIGN.md, "This
-- item can't be read (USE-136)").
--
-- No grant changes. Signed-in users read the new columns of their own rows
-- through the table-wide select grants and row-level security, as every
-- other column, and cannot write them: their column-level insert and update
-- grants do not name them. The service role keeps its table-level
-- privileges on items, and has none on the new item_content columns (USE-137
-- grants the AI's). The readable columns keep their checks for older rows
-- until USE-143.
--
-- Adding nullable columns with no default rewrites nothing. Each new check
-- reads its table once under its lock, which is milliseconds at today's
-- size, and every existing row passes: every sealed column is null, and every
-- link and note already has its readable payload.
--
-- search_items keeps its arguments, so the previous deployment's calls still
-- resolve during the migration window, and its first ten result columns keep
-- their meaning: `user_note` is still the note's first 1,200 characters and
-- `title` still the owner's title over the AI's. It is dropped and created,
-- not replaced, because its result type changes. The body is that of
-- 20261208070000_search_ranking.sql, with the new columns added.
--
-- Rollback, safe only while nothing is sealed (before USE-137's second part):
-- drop search_items and recreate it from 20261208070000_search_ranking.sql
-- with its revoke and grant; put back items_kind_has_payload as in
-- 20261204170000_initial_schema.sql; then drop the 22 checks below and the
-- 11 columns.

alter table public.items
  add column source_url_sealed bytea,
  add column final_url_sealed  bytea,
  add column user_note_sealed  bytea,
  add constraint items_source_url_sealed_shape check (source_url_sealed is null
    or (octet_length(source_url_sealed) between 29 and 8221 and substring(source_url_sealed from 1 for 1) = '\x01'::bytea)),
  add constraint items_final_url_sealed_shape check (final_url_sealed is null
    or (kind = 'link' and octet_length(final_url_sealed) between 29 and 2077 and substring(final_url_sealed from 1 for 1) = '\x01'::bytea)),
  add constraint items_user_note_sealed_shape check (user_note_sealed is null
    or (octet_length(user_note_sealed) between 29 and 40029 and substring(user_note_sealed from 1 for 1) = '\x01'::bytea)),
  add constraint items_source_url_one_form check (num_nonnulls(source_url, source_url_sealed) <= 1),
  add constraint items_final_url_one_form check (num_nonnulls(final_url, final_url_sealed) <= 1),
  add constraint items_user_note_one_form check (num_nonnulls(user_note, user_note_sealed) <= 1),
  -- A link's address and a note's text, in either form.
  drop constraint items_kind_has_payload,
  add constraint items_kind_has_payload check (
    (kind = 'link' and num_nonnulls(source_url, source_url_sealed) = 1)
    or (kind = 'image' and file_path is not null)
    or (kind = 'note' and num_nonnulls(user_note, user_note_sealed) = 1)
  );

alter table public.item_content
  add column title_sealed              bytea,
  add column summary_sealed            bytea,
  add column item_type_sealed          bytea,
  add column tags_sealed               bytea,
  add column extracted_text_sealed     bytea,
  add column owner_title_sealed        bytea,
  add column owner_tags_added_sealed   bytea,
  add column owner_tags_removed_sealed bytea,
  add constraint item_content_title_sealed_shape check (title_sealed is null
    or (octet_length(title_sealed) between 29 and 2029 and substring(title_sealed from 1 for 1) = '\x01'::bytea)),
  add constraint item_content_summary_sealed_shape check (summary_sealed is null
    or (octet_length(summary_sealed) between 29 and 16029 and substring(summary_sealed from 1 for 1) = '\x01'::bytea)),
  add constraint item_content_item_type_sealed_shape check (item_type_sealed is null
    or (octet_length(item_type_sealed) between 29 and 229 and substring(item_type_sealed from 1 for 1) = '\x01'::bytea)),
  add constraint item_content_tags_sealed_shape check (tags_sealed is null
    or (octet_length(tags_sealed) between 29 and 4890 and substring(tags_sealed from 1 for 1) = '\x01'::bytea)),
  add constraint item_content_extracted_text_sealed_shape check (extracted_text_sealed is null
    or (octet_length(extracted_text_sealed) between 29 and 800029 and substring(extracted_text_sealed from 1 for 1) = '\x01'::bytea)),
  add constraint item_content_owner_title_sealed_shape check (owner_title_sealed is null
    or (octet_length(owner_title_sealed) between 29 and 829 and substring(owner_title_sealed from 1 for 1) = '\x01'::bytea)),
  add constraint item_content_owner_tags_added_sealed_shape check (owner_tags_added_sealed is null
    or (octet_length(owner_tags_added_sealed) between 29 and 1690 and substring(owner_tags_added_sealed from 1 for 1) = '\x01'::bytea)),
  add constraint item_content_owner_tags_removed_sealed_shape check (owner_tags_removed_sealed is null
    or (octet_length(owner_tags_removed_sealed) between 29 and 9750 and substring(owner_tags_removed_sealed from 1 for 1) = '\x01'::bytea)),
  add constraint item_content_title_one_form check (num_nonnulls(title, title_sealed) <= 1),
  add constraint item_content_summary_one_form check (num_nonnulls(summary, summary_sealed) <= 1),
  add constraint item_content_item_type_one_form check (num_nonnulls(item_type, item_type_sealed) <= 1),
  add constraint item_content_extracted_text_one_form check (num_nonnulls(extracted_text, extracted_text_sealed) <= 1),
  add constraint item_content_owner_title_one_form check (num_nonnulls(owner_title, owner_title_sealed) <= 1),
  add constraint item_content_owner_tags_added_one_form check (num_nonnulls(owner_tags_added, owner_tags_added_sealed) <= 1),
  add constraint item_content_owner_tags_removed_one_form check (num_nonnulls(owner_tags_removed, owner_tags_removed_sealed) <= 1),
  add constraint item_content_tags_one_form check (cardinality(tags) = 0 or tags_sealed is null);

drop function public.search_items(text, double precision[], text, double precision, integer, double precision);

create function public.search_items(
  p_query           text,
  p_embedding       double precision[],
  p_embedding_model text,
  p_min_similarity  double precision,
  p_limit           integer,
  -- New in USE-42. Optional, so a call with the five earlier arguments still
  -- resolves here (an app build from before the change, between the
  -- migration and its deploy).
  p_strong_similarity double precision default null
)
returns table (
  id         uuid,
  kind       text,
  status     text,
  source_url text,
  user_note  text,
  skip_ai    boolean,
  created_at timestamptz,
  file_path  text,
  title      text,
  matched    text[],
  -- New in USE-136: the sealed values and the two titles apart, so the app
  -- opens what is sealed and picks the title itself. The ten columns above
  -- keep their meaning for a deployment from before USE-136, which reads
  -- them and ignores these.
  source_url_sealed  bytea,
  user_note_sealed   bytea,
  owner_title        text,
  owner_title_sealed bytea,
  ai_title           text,
  title_sealed       bytea
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid     uuid := auth.uid();
  v_limit   integer := least(greatest(coalesce(p_limit, 50), 1), 51);
  -- null means "no meaning match is close enough"
  v_floor   double precision := least(greatest(coalesce(p_min_similarity, 1), 0), 1);
  -- The similarity that counts as much as holding every term. Null or NaN
  -- means the floor + 0.15; then at least the floor + 0.01, at most 1. NaN
  -- is sorted above every number by greatest and least, so it is caught first.
  v_strong  double precision;
  -- What meaning is scaled over. Never 0, even with a floor of 1.
  v_span    double precision;
  v_nterms  integer := 0;
  v_text    text := pg_catalog.left(coalesce(p_query, ''), 200);
  v_quoted  text[];
  v_each    tsquery[];
  v_any     tsquery;
  v_title   tsquery;
  v_about   tsquery;
  v_body    tsquery;
  v_note    tsquery;
  v_link    tsquery;
  v_vector  extensions.vector;
  v_dims    integer := 0;
begin
  if v_uid is null then
    return;
  end if;

  v_strong := case
                when p_strong_similarity is null or p_strong_similarity = 'NaN'::double precision then v_floor + 0.15
                else p_strong_similarity
              end;
  v_strong := least(greatest(v_strong, v_floor + 0.01), 1);
  v_span := greatest(v_strong - v_floor, 0.01);

  -- The terms: the query's lexemes in the order they were typed, at most 12.
  -- The query is parsed twice, as typed and with ASCII punctuation turned into
  -- spaces, because the parser keeps "example.com/guide" as host and path
  -- tokens while a stored link is indexed by its separate words. Operators
  -- (& | ! :* <->) are plain text to to_tsvector, so a query has none.
  --
  -- Each term becomes a quoted prefix query, 'lexeme':*, with quotes and
  -- backslashes doubled, so "pric" finds "pricing" and "prices".
  select pg_catalog.array_agg(
           '''' || pg_catalog.replace(pg_catalog.replace(t.lexeme, '\', '\\'), '''', '''''') || ''':*'
           order by t.first_at, t.lexeme
         )
    into v_quoted
    from (
      select u.lexeme, pg_catalog.min(p.pos) as first_at
        from pg_catalog.unnest(
               pg_catalog.to_tsvector('pg_catalog.english'::regconfig, v_text)
               || pg_catalog.to_tsvector(
                    'pg_catalog.english'::regconfig,
                    pg_catalog.regexp_replace(v_text, '[!-/:-@\[-`{-~]+', ' ', 'g')
                  )
             ) as u(lexeme, positions, weights),
             pg_catalog.unnest(u.positions) as p(pos)
       group by u.lexeme
       order by first_at, u.lexeme
       limit 12
    ) t;

  if v_quoted is not null then
    v_each  := array(select q.term::tsquery from pg_catalog.unnest(v_quoted) as q(term));
    v_nterms := coalesce(pg_catalog.cardinality(v_each), 0);
    v_any   := pg_catalog.array_to_string(v_quoted, ' | ')::tsquery;
    -- The same terms, restricted to one weight each: which field matched.
    -- item_content: A title, B summary and tags, C page or image text.
    -- items: A note, D link.
    v_title := pg_catalog.array_to_string(array(select q.term || 'A' from pg_catalog.unnest(v_quoted) as q(term)), ' | ')::tsquery;
    v_about := pg_catalog.array_to_string(array(select q.term || 'B' from pg_catalog.unnest(v_quoted) as q(term)), ' | ')::tsquery;
    v_body  := pg_catalog.array_to_string(array(select q.term || 'C' from pg_catalog.unnest(v_quoted) as q(term)), ' | ')::tsquery;
    v_note  := v_title;
    v_link  := pg_catalog.array_to_string(array(select q.term || 'D' from pg_catalog.unnest(v_quoted) as q(term)), ' | ')::tsquery;
  end if;

  -- The query vector is used only when it can be compared: one dimension,
  -- 1 to 4096 finite numbers that fit the stored type, and a model named.
  if p_embedding is not null
     and p_embedding_model is not null
     and pg_catalog.array_ndims(p_embedding) = 1
     and pg_catalog.cardinality(p_embedding) between 1 and 4096
     and not exists (
       select 1 from pg_catalog.unnest(p_embedding) as x(value)
        where x.value is null or x.value = 'NaN'::double precision or pg_catalog.abs(x.value) > 1e30
     )
  then
    begin
      v_vector := p_embedding::extensions.vector;
      v_dims := pg_catalog.cardinality(p_embedding);
    exception when others then
      -- Not re-raised and not reported: the message would hold the values.
      v_vector := null;
    end;
  end if;

  if v_any is null and v_vector is null then
    return;
  end if;

  return query
  with keyword as (
    -- Items holding more of the terms come first, then the better text rank.
    select c.id,
           c.terms,
           c.rank
      from (
        select i.id,
               i.created_at,
               (select pg_catalog.count(*)
                  from pg_catalog.unnest(v_each) as q(term)
                 where i.search_text @@ q.term or coalesce(ic.search_text @@ q.term, false)) as terms,
               pg_catalog.ts_rank(i.search_text, v_any, 1)
                 + coalesce(pg_catalog.ts_rank(ic.search_text, v_any, 1), 0) as rank
          from (
            select i0.id
              from public.items i0
             where i0.user_id = v_uid and i0.search_text @@ v_any
            union
            select c0.item_id
              from public.item_content c0
             where c0.user_id = v_uid and c0.search_text @@ v_any
          ) hit
          join public.items i on i.id = hit.id and i.user_id = v_uid
          left join public.item_content ic on ic.item_id = i.id and ic.user_id = v_uid
         where v_any is not null
      ) c
     order by c.terms desc, c.rank desc, c.created_at desc, c.id desc
     limit 100
  ),
  semantic as (
    -- An exact scan over the caller's vectors of this model and size. The
    -- size filter means the distance operator never sees two lengths.
    select n.item_id as id,
           1 - n.distance as similarity
      from (
        select e.item_id,
               e.embedding operator(extensions.<=>) v_vector as distance
          from public.item_embeddings e
         where v_vector is not null
           and e.user_id = v_uid
           and e.model = p_embedding_model
           and e.dimensions = v_dims
         order by 2, 1
         limit 50
      ) n
     -- Similarity is 1 - distance. A NaN distance (a zero vector) fails this.
     where n.distance <= 1 - v_floor
  ),
  merged as (
    -- One score on one absolute scale (USE-42): the share of the terms the
    -- item holds (0 to 1), plus its similarity scaled from 0 at the floor to
    -- 1 at the strong mark (0 to 1). Neither part depends on the other
    -- results or on any other rows, so the best of a set of weak matches is
    -- not lifted, and another user's items cannot move the order. With no
    -- vector the score is the share of the terms, so the order is the
    -- keyword order above.
    select coalesce(k.id, s.id) as id,
           (case when v_nterms > 0 then coalesce(k.terms, 0)::double precision / v_nterms else 0 end)
             + (case when s.id is null then 0
                     else least(greatest((s.similarity - v_floor) / v_span, 0), 1) end) as score,
           coalesce(k.terms, 0) as terms,
           s.similarity,
           k.rank,
           s.id is not null as by_meaning
      from keyword k
      full join semantic s on s.id = k.id
  ),
  page as (
    select i.id, i.kind, i.status, i.source_url, i.user_note, i.skip_ai, i.created_at, i.file_path,
           i.search_text as own_text,
           -- The owner's title when they gave one (USE-50).
           coalesce(ic.owner_title, ic.title) as title,
           i.source_url_sealed, i.user_note_sealed,
           ic.owner_title, ic.owner_title_sealed, ic.title as ai_title, ic.title_sealed,
           ic.search_text as content_text,
           m.score, m.terms, m.similarity, m.rank, m.by_meaning
      from merged m
      join public.items i on i.id = m.id and i.user_id = v_uid
      left join public.item_content ic on ic.item_id = i.id and ic.user_id = v_uid
     -- On a tie, the item holding more of the words goes first: a word the
     -- user typed being there is stronger evidence than a similarity.
     order by m.score desc, m.terms desc, m.similarity desc nulls last, m.rank desc nulls last, i.created_at desc, i.id desc
     limit v_limit
  )
  select p.id, p.kind, p.status, p.source_url,
         -- as much of the note as a list row can show
         pg_catalog.left(p.user_note, 1200),
         p.skip_ai, p.created_at, p.file_path, p.title,
         pg_catalog.array_remove(array[
           case when p.content_text @@ v_title then 'title' end,
           case when p.content_text @@ v_about then 'description' end,
           case when p.content_text @@ v_body then 'text' end,
           case when p.own_text @@ v_note then 'note' end,
           case when p.own_text @@ v_link then 'link' end,
           case when p.by_meaning then 'meaning' end
         ], null),
         p.source_url_sealed,
         -- Only a note's note can be a row's title. The database cannot cut
         -- a sealed note, so it is sent whole, and only for notes.
         case when p.kind = 'note' then p.user_note_sealed end,
         p.owner_title, p.owner_title_sealed, p.ai_title, p.title_sealed
    from page p
   order by p.score desc, p.terms desc, p.similarity desc nulls last, p.rank desc nulls last, p.created_at desc, p.id desc;
end;
$$;


-- The explicit revoke from public is required (see the queue migration).
revoke execute on function public.search_items(text, double precision[], text, double precision, integer, double precision)
  from public, anon, authenticated, service_role;
grant execute on function public.search_items(text, double precision[], text, double precision, integer, double precision)
  to authenticated;
