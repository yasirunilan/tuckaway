-- Word search on encrypted items, by fingerprints (USE-138, decision 129,
-- threats 65 and 223). Built and tested here, and not switched on: nothing
-- on the live app writes these columns or calls this function until USE-137.
--
-- A word fingerprint is a number the app makes from a field and a word's
-- stem with the account's own key (src/lib/search/fingerprints.ts). The
-- database stores and compares the numbers, and never sees a word.
--
--   * items.own_words: the link's addresses and the owner's note.
--     item_content.head_words: the title, the summary and the tags as shown.
--     item_content.text_words: the page or image text.
--     words_version, on each: the version of the app's word cutter that made
--     the row's lists, the oldest of them (TOKENIZER_VERSION).
--   * search_sealed_items: search_items from
--     20261211105000_sealed_content_columns.sql with its words given as
--     fingerprints. Until search_items goes (USE-143), a fix to one goes in
--     both.
--   * intarray, part of Postgres, for `&`, which keeps the numbers two lists
--     share. At most 9 ms for a search of 500 typical items, and 34 ms for 500
--     of the largest rows the checks allow; plain comparisons took up to
--     220 ms and 3.8 s (a laptop, docs/ARCHITECTURE.md, section 4).
--
-- No index: the overlap operator is not marked leakproof, so under row-level
-- security Postgres reads the account's rows by user_id instead, and the
-- indexes are large.
--
-- The checks: a list holds at most as many numbers as the app keeps
-- (src/lib/search/words/terms.ts) and no null, which `&` would refuse, and a
-- row with words says which version cut them.
--
-- No grant changes. Signed-in users read the new columns of their own rows,
-- as every other column, and write none of them. The service role has no
-- grant on the new item_content columns; USE-137 grants what it writes.
--
-- Adding nullable columns with no default rewrites nothing, and the checks
-- read each table once, which is milliseconds at today's size.
--
-- Rollback, safe while the app does not call the function (before USE-137):
--   drop function public.search_sealed_items(int4[], int4[], int4[], int4[], int4[], double precision[], text, double precision, double precision, integer);
--   alter table public.items drop column own_words, drop column words_version;
--   alter table public.item_content drop column head_words, drop column text_words, drop column words_version;
--   drop extension intarray;

create extension if not exists intarray with schema extensions;

alter table public.items
  add column own_words     int4[],
  add column words_version smallint,
  add constraint items_own_words_bounded check (own_words is null
    or (cardinality(own_words) <= 8192 and array_position(own_words, null) is null)),
  add constraint items_words_have_version check ((own_words is null) = (words_version is null));

alter table public.item_content
  add column head_words    int4[],
  add column text_words    int4[],
  add column words_version smallint,
  add constraint item_content_head_words_bounded check (head_words is null
    or (cardinality(head_words) <= 8192 and array_position(head_words, null) is null)),
  add constraint item_content_text_words_bounded check (text_words is null
    or (cardinality(text_words) <= 16384 and array_position(text_words, null) is null)),
  add constraint item_content_words_have_version check ((head_words is null and text_words is null) = (words_version is null));

create function public.search_sealed_items(
  -- The query's terms, at most 12, in each field: five lists of one length.
  -- A list holds the fingerprint of each term's stem and then, in the same
  -- order, of the other form the term is found by, or of its stem again
  -- (src/lib/search/fingerprints.ts says when there is one).
  p_title int4[],
  p_about int4[],
  p_text  int4[],
  p_note  int4[],
  p_link  int4[],
  p_embedding         double precision[],
  p_embedding_model   text,
  p_min_similarity    double precision,
  p_strong_similarity double precision,
  p_limit             integer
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
  matched    text[],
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
  -- How many fingerprints each list holds, and how many terms that is.
  v_len     integer := coalesce(pg_catalog.cardinality(p_title), -1);
  v_n       integer := v_len / 2;
  v_own     int4[]  := p_note || p_link;
  v_head    int4[]  := p_title || p_about;
  v_vector  extensions.vector;
  v_dims    integer := 0;
begin
  if v_uid is null then
    return;
  end if;

  -- The app makes at most 12 terms from a query, two fingerprints for each.
  -- One fixed message, which quotes no value.
  if v_len not between 0 and 24
     or v_len % 2 <> 0
     or pg_catalog.cardinality(p_about) is distinct from v_len
     or pg_catalog.cardinality(p_text) is distinct from v_len
     or pg_catalog.cardinality(p_note) is distinct from v_len
     or pg_catalog.cardinality(p_link) is distinct from v_len
     or pg_catalog.array_position(v_own || v_head || p_text, null) is not null
  then
    raise exception using errcode = '22023',
      message = 'a search takes five lists of the same length, two fingerprints for each of at most 12 terms';
  end if;

  v_strong := case
                when p_strong_similarity is null or p_strong_similarity = 'NaN'::double precision then v_floor + 0.15
                else p_strong_similarity
              end;
  v_strong := least(greatest(v_strong, v_floor + 0.01), 1);
  v_span := greatest(v_strong - v_floor, 0.01);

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

  if v_n = 0 and v_vector is null then
    return;
  end if;

  return query
  with scored as materialized (
    -- The items that hold any of the terms, with how many, how well and in
    -- which fields.
    select i.id, i.created_at, t.*
      from public.items i
      left join public.item_content ic on ic.item_id = i.id and ic.user_id = v_uid
      cross join lateral (
        -- The query's fingerprints that the item holds: a handful at most,
        -- so the terms are looked for among these. `offset 0` keeps this a
        -- step of its own: without it Postgres folds the three lists into
        -- each place below that names one, and makes them again for every
        -- term and field.
        select i.own_words operator(extensions.&) v_own as own,
               ic.head_words operator(extensions.&) v_head as head,
               ic.text_words operator(extensions.&) p_text as body
        offset 0
      ) h
      cross join lateral (
        -- Each field's weight is the one ts_rank gives it in search_items.
        select pg_catalog.count(*) filter (where q.title or q.about or q.body or q.note or q.link) as terms,
               pg_catalog.sum(q.title::int * 1.0 + q.note::int * 1.0 + q.about::int * 0.4 + q.body::int * 0.2 + q.link::int * 0.1) as rank,
               pg_catalog.bool_or(q.title) as in_title,
               pg_catalog.bool_or(q.about) as in_about,
               pg_catalog.bool_or(q.body) as in_body,
               pg_catalog.bool_or(q.note) as in_note,
               pg_catalog.bool_or(q.link) as in_link
          from (
            select (p_title[k] = any (h.head) or p_title[v_n + k] = any (h.head)) is true as title,
                   (p_about[k] = any (h.head) or p_about[v_n + k] = any (h.head)) is true as about,
                   (p_text[k] = any (h.body) or p_text[v_n + k] = any (h.body)) is true as body,
                   (p_note[k] = any (h.own) or p_note[v_n + k] = any (h.own)) is true as note,
                   (p_link[k] = any (h.own) or p_link[v_n + k] = any (h.own)) is true as link
              from pg_catalog.generate_series(1, v_n) as k
          ) q
      ) t
     where i.user_id = v_uid
       and (pg_catalog.cardinality(h.own) > 0 or pg_catalog.cardinality(h.head) > 0 or pg_catalog.cardinality(h.body) > 0)
  ),
  keyword as (
    -- Items holding more of the terms come first, then the better rank.
    select s.id, s.terms, s.rank
      from scored s
     order by s.terms desc, s.rank desc, s.created_at desc, s.id desc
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
           (case when v_n > 0 then coalesce(k.terms, 0)::double precision / v_n else 0 end)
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
           i.source_url_sealed, i.user_note_sealed,
           ic.owner_title, ic.owner_title_sealed, ic.title as ai_title, ic.title_sealed,
           w.in_title, w.in_about, w.in_body, w.in_note, w.in_link,
           m.score, m.terms, m.similarity, m.rank, m.by_meaning
      from merged m
      join public.items i on i.id = m.id and i.user_id = v_uid
      left join public.item_content ic on ic.item_id = i.id and ic.user_id = v_uid
      left join scored w on w.id = m.id
     -- On a tie, the item holding more of the words goes first: a word the
     -- user typed being there is stronger evidence than a similarity.
     order by m.score desc, m.terms desc, m.similarity desc nulls last, m.rank desc nulls last, i.created_at desc, i.id desc
     limit v_limit
  )
  select p.id, p.kind, p.status, p.source_url,
         -- as much of the note as a list row can show
         pg_catalog.left(p.user_note, 1200),
         p.skip_ai, p.created_at, p.file_path,
         pg_catalog.array_remove(array[
           case when p.in_title then 'title' end,
           case when p.in_about then 'description' end,
           case when p.in_body then 'text' end,
           case when p.in_note then 'note' end,
           case when p.in_link then 'link' end,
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
revoke execute on function public.search_sealed_items(int4[], int4[], int4[], int4[], int4[], double precision[], text, double precision, double precision, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.search_sealed_items(int4[], int4[], int4[], int4[], int4[], double precision[], text, double precision, double precision, integer)
  to authenticated;
