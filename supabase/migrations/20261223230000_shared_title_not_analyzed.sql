-- A link marked "don't analyze" is found by the title its sharing app sent
-- (USE-261, decision 190, threat 273; the owner's choice of 22 December 2026).
--
--   * search_sealed_items compares a shared title's words for one more kind of
--     link: one marked "don't analyze" and ready, so its page isn't to be
--     read, with no title of the reading's or the owner's. Until now it did so
--     only for a link with a stored read failure (USE-209).
--   * That is when the app shows the title (`showsSharedTitle` in
--     src/lib/items/shared-title.ts). tests/db/shared-title.test.ts holds the
--     two rules together.
--
-- Nothing else changes: no table, column, policy, grant or stored row, and
-- the function keeps its arguments, its answer's columns and its rights. A
-- link still waiting to be read, being read after "Analyze this", or whose
-- reading failed on Tuckaway's own side, is not found by the title's words.
--
-- The app and this file work in either order. Until both are there, such a
-- link shows the title and isn't found by it, or the other way round. The
-- owner merges first and pushes from main straight after, so that nobody
-- finds a link by words it doesn't show (the USE-261 upgrade note).
--
-- Rollback: deploy the app before USE-261; the database can stay.

-- ---------------------------------------------------------------------------
-- 1. When the title is shown, in the column's own words.
-- ---------------------------------------------------------------------------
comment on column public.items.shared_title_sealed is
  'USE-209: the title the sharing app sent with a link, sealed. Shown only while the link has no title of its own and either has a read failure or is marked "don''t analyze" and ready (USE-261); deleted when its page is read.';

-- ---------------------------------------------------------------------------
-- 2. search_sealed_items
--
-- The body of 20261223180000_shared_title.sql with that one condition
-- changed, so it is replaced in place: the same arguments and answer, and
-- still no comment. The grants are stated again, as they were.
-- ---------------------------------------------------------------------------
create or replace function public.search_sealed_items(
  p_title int4[],
  p_about int4[],
  p_text int4[],
  p_note int4[],
  p_link int4[],
  p_embedding double precision[],
  p_embedding_model text,
  p_min_similarity double precision,
  p_strong_similarity double precision,
  p_limit integer
)
returns table (
  id uuid,
  kind text,
  status text,
  skip_ai boolean,
  created_at timestamptz,
  file_path text,
  small_file_path text,
  matched text[],
  source_url_sealed bytea,
  user_note_sealed bytea,
  owner_title_sealed bytea,
  title_sealed bytea,
  read_failure text,
  shared_title_sealed bytea
)
language plpgsql
stable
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
  -- The own words of a link that shows its shared title hold the title's too.
  v_own_shared int4[] := p_note || p_link || p_title;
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
        -- term and field. A link that shows its shared title (USE-209) is
        -- also looked for by the title's words in its own words.
        select i.own_words operator(extensions.&)
                 (case
                    when i.kind = 'link' and (i.read_failure is not null or (i.skip_ai and i.status = 'ready'))
                         and ic.title_sealed is null and ic.owner_title_sealed is null
                      then v_own_shared
                    else v_own
                  end) as own,
               ic.head_words operator(extensions.&) v_head as head,
               ic.text_words operator(extensions.&) p_text as body
        offset 0
      ) h
      cross join lateral (
        -- Each field's weight is the one ts_rank gave it in the readable word
        -- search that USE-143 dropped.
        select pg_catalog.count(*) filter (where q.title or q.about or q.body or q.note or q.link) as terms,
               pg_catalog.sum(q.title::int * 1.0 + q.note::int * 1.0 + q.about::int * 0.4 + q.body::int * 0.2 + q.link::int * 0.1) as rank,
               pg_catalog.bool_or(q.title) as in_title,
               pg_catalog.bool_or(q.about) as in_about,
               pg_catalog.bool_or(q.body) as in_body,
               pg_catalog.bool_or(q.note) as in_note,
               pg_catalog.bool_or(q.link) as in_link
          from (
            -- A title's fingerprints are in h.own only for a link that shows
            -- its shared title: for any other item h.own holds none of them.
            select (p_title[k] = any (h.head) or p_title[v_n + k] = any (h.head)
                    or p_title[k] = any (h.own) or p_title[v_n + k] = any (h.own)) is true as title,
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
    select i.id, i.kind, i.status, i.skip_ai, i.created_at, i.file_path, i.small_file_path,
           i.source_url_sealed, i.user_note_sealed,
           ic.owner_title_sealed, ic.title_sealed,
           i.read_failure, i.shared_title_sealed,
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
  select p.id, p.kind, p.status,
         p.skip_ai, p.created_at, p.file_path, p.small_file_path,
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
         p.owner_title_sealed, p.title_sealed,
         -- The app opens the shared title only when it shows it (USE-209).
         p.read_failure, p.shared_title_sealed
    from page p
   order by p.score desc, p.terms desc, p.similarity desc nulls last, p.rank desc nulls last, p.created_at desc, p.id desc;
end;
$$;

revoke execute on function public.search_sealed_items(int4[], int4[], int4[], int4[], int4[], double precision[], text, double precision, double precision, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.search_sealed_items(int4[], int4[], int4[], int4[], int4[], double precision[], text, double precision, double precision, integer)
  to authenticated;
