-- USE-143: no readable copy of saved content is left (decision 143). Every
-- link, note, description, vector and image is stored sealed with its
-- account's own key since USE-137, USE-139 and USE-140, and the owner deletes
-- what was saved before. This migration drops the readable columns, today's
-- word index on them and the database functions that only served them, and
-- the items bucket takes only the sealed label.
--
-- The app at this commit reads only the sealed columns, so it works on the
-- schema before this migration and after it: merge first, then push
-- (README, "Upgrading to USE-143"). After the push no earlier app works.
--
-- It can't be undone: the readable columns are gone with what they held.
-- `VACUUM FULL` on items, item_content and item_embeddings, run by the owner
-- on its own once this is pushed, writes the tables out again without the
-- dropped columns' bytes and the deleted rows (threat 237).

-- 1. Stop, changing nothing, if anything readable is left. Each message
--    quotes no value and no id, only which kind of leftover it is. Counts
--    only: README query A shows the same four before the push.
do $$
begin
  if exists (
    select 1 from public.items
     where source_url is not null or final_url is not null or user_note is not null
  ) then
    raise exception 'readable content is left in items; nothing was changed; see USE-143';
  end if;
  if exists (
    select 1 from public.item_content
     where title is not null or summary is not null or item_type is not null
        or pg_catalog.cardinality(tags) > 0 or extracted_text is not null
        or owner_title is not null or owner_tags_added is not null or owner_tags_removed is not null
  ) then
    raise exception 'readable content is left in item_content; nothing was changed; see USE-143';
  end if;
  -- A scrambled vector is 2,048 numbers for today's model (threat 224). Only
  -- here: a later model's plain vector may be any size, so no lasting check
  -- holds the table to it.
  if exists (select 1 from public.item_embeddings where dimensions <> 2048) then
    raise exception 'a vector that is not scrambled is left; nothing was changed; see USE-143';
  end if;
  -- Every file USE-140 stores is labelled application/octet-stream. SQL
  -- can't read a file's bytes, so the label is what is checked; a missing
  -- label stops it too.
  if exists (
    select 1 from storage.objects
     where bucket_id = 'items' and (metadata ->> 'mimetype') is distinct from 'application/octet-stream'
  ) then
    raise exception 'a file that is not encrypted is left; nothing was changed; see USE-143';
  end if;
end;
$$;

-- 2. Today's word search, which read the readable columns.
drop function public.search_items(text, double precision[], text, double precision, integer, double precision);

-- 3. The sealed search without the readable columns in its result. The
--    result type changes, so the function is dropped and made again: the
--    same arguments and body as 20261211110000_search_fingerprints.sql,
--    apart from the `page` step and the last select, which no longer carry
--    source_url, user_note, owner_title and the AI's title.
drop function public.search_sealed_items(int4[], int4[], int4[], int4[], int4[], double precision[], text, double precision, double precision, integer);

create function public.search_sealed_items(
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
  matched text[],
  source_url_sealed bytea,
  user_note_sealed bytea,
  owner_title_sealed bytea,
  title_sealed bytea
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
    select i.id, i.kind, i.status, i.skip_ai, i.created_at, i.file_path,
           i.source_url_sealed, i.user_note_sealed,
           ic.owner_title_sealed, ic.title_sealed,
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
         p.owner_title_sealed, p.title_sealed
    from page p
   order by p.score desc, p.terms desc, p.similarity desc nulls last, p.rank desc nulls last, p.created_at desc, p.id desc;
end;
$$;

revoke execute on function public.search_sealed_items(int4[], int4[], int4[], int4[], int4[], double precision[], text, double precision, double precision, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.search_sealed_items(int4[], int4[], int4[], int4[], int4[], double precision[], text, double precision, double precision, integer)
  to authenticated;

-- 4. The readable word index. Each GIN index goes with its column.
alter table public.items drop column search_text;
alter table public.item_content drop column search_text;

-- 5. items. items_kind_has_payload names source_url and user_note, so
--    dropping either column would drop the whole check without a word, and a
--    link or a note could then be stored with nothing in it. It is dropped
--    first and added again on the sealed columns. The readable columns' own
--    checks (shape, cap, *_one_form) and grants go with them.
alter table public.items
  drop constraint items_kind_has_payload,
  drop column source_url,
  drop column final_url,
  drop column user_note,
  add constraint items_kind_has_payload check (
    (kind = 'link' and source_url_sealed is not null)
    or (kind = 'image' and file_path is not null)
    or (kind = 'note' and user_note_sealed is not null)
  );

-- 6. item_content. The trigger that moves updated_at names title, summary,
--    item_type, tags and extracted_text, and Postgres won't drop a column a
--    trigger's column list names. It is made again on the sealed columns: a
--    new description moves updated_at, and an owner's correction, which
--    writes only the owner_* columns, does not (decision 126).
drop trigger item_content_touch_updated_at on public.item_content;

alter table public.item_content
  drop column title,
  drop column summary,
  drop column item_type,
  drop column tags,
  drop column extracted_text,
  drop column owner_title,
  drop column owner_tags_added,
  drop column owner_tags_removed;

create trigger item_content_touch_updated_at
  before update of title_sealed, summary_sealed, item_type_sealed, tags_sealed, extracted_text_sealed, model
  on public.item_content
  for each row execute function private.touch_updated_at();

-- 7. The functions that only the readable columns, their checks and the
--    word index used.
drop function private.search_words(text[]);
drop function private.tags_to_text(text[]);
drop function private.effective_tags(text[], text[], text[]);
drop function private.is_plain_title(text);
drop function private.are_owner_tags(text[]);
drop function private.are_removed_tags(text[]);
drop function private.is_owner_tag(text);

-- 8. The items bucket takes only the sealed label: an upload labelled as an
--    image is refused (threat 217).
do $$
begin
  update storage.buckets
     set allowed_mime_types = array['application/octet-stream']
   where id = 'items';
  -- A missing bucket is a broken deployment, never something to skip.
  if not found then
    raise exception 'the items bucket is missing; see USE-143';
  end if;
end;
$$;
