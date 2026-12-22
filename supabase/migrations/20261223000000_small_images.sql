-- Small copies of saved pictures for the home list and search (USE-115,
-- decisions 164 to 166, threats 250 to 252).
--
--   * items.small_file_path: the name of the item's small copy, beside its
--     original; set only by attach_small_image, and no API role may write it
--   * items_touch_updated_at: attaching a small copy is not an edit
--   * attach_small_image: records the caller's own stored small copy
--   * items_files_app_names: a session may also store the two small names
--   * delete_item: refuses while either small name is stored
--   * list_orphan_files, orphan_file_owners: a recorded small copy is in use
--   * search_sealed_items: also answers small_file_path
--   * request_counts.month_sent_start, month_sent_bytes: the real bytes of
--     the small copies the image route sent, kept under their own cycle
--   * request_counts.sent_day_small_bytes: the small copies' bytes counted
--     on sent_day; the day's ceiling is in bytes, shared with the originals
--   * image_sent_room: the bytes left under that ceiling
--   * count_image_sent: an original's units count within that room
--   * capacity_served: every account's share of the egress estimate
--   * data_budget_used, check_capacity, count_backup_read,
--     capacity_keep_departed and its trigger: count those bytes too
--   * take_small_image_file: the image route's count of one small copy, from
--     storage's own record of it, before it is read
--
-- The browser makes the small copy, at most 400 pixels on its longest side
-- and 60 KiB (decision 164); POST /api/items/<id>/small-image checks it,
-- keeps only the parts on the stored-copy list, seals it with the account's
-- key under its own field (storage.items.small) and stores it with the
-- caller's session, then calls attach_small_image (decision 165). The home
-- list and search ask only for /api/items/<id>/image?size=small, and only
-- for an item that records one; the route never falls back to the original.
-- A small copy sent counts one unit of the image limit, and its stored
-- length, not 256 KiB, in the account's allowance and the egress estimate
-- (decision 166), within the account's ceiling for the UTC day, which it
-- shares in bytes with the originals' units, so calling its count straight
-- never stops an original being counted (decision 166's addendum). It is
-- counted before storage is asked for it, from storage's own record of it,
-- as an original is since USE-183 (decision 173): a revalidation is answered
-- there at no cost, and the read asks for no more than the bytes counted.
--
-- Rule 1: no new table. small_file_path is a column of items, which already
-- has its non-null user_id and row-level security; the new columns of
-- request_counts sit on the account's own image row, which no API role or
-- the service role can reach. Rule 8: the column holds a name made from the
-- two ids, never content; the check below allows only those two names. The
-- file it names is sealed.
--
-- The app before USE-115 keeps working on this schema, so the owner pushes
-- this migration first (README, the USE-115 upgrade note): it never names
-- the new columns, never stores a .small. name and never calls the new
-- functions; the replaced functions keep their names, arguments, answers
-- and grants; the new counting terms are 0 until a small copy is sent, and
-- count_image_sent counts as before while none has been counted that day;
-- and search_sealed_items gains one result column, which the app's zod schema
-- drops. The new app reads the new column and calls the new functions, so
-- it needs this migration.

-- ---------------------------------------------------------------------------
-- items.small_file_path: the name of the item's small copy
--
-- One of the two names derived from the item, in its owner's folder:
-- "<user id>/<item id>.small.jpg" or ".small.webp", and only on an image
-- item with an original. The ids are lower-case text, as uuid::text writes
-- them and as the app's own paths are. Sessions keep their table-wide
-- select; no role is granted insert or update on it, so only
-- attach_small_image, with the owner's rights, sets it.
-- ---------------------------------------------------------------------------
alter table public.items add column small_file_path text;

alter table public.items add constraint items_small_file_path_shape check (
  small_file_path is null or (kind = 'image' and file_path is not null and small_file_path in (
    user_id::text || '/' || id::text || '.small.jpg', user_id::text || '/' || id::text || '.small.webp')));

-- The sweep's second anti-join, as items_user_file_idx serves the first.
create index items_user_small_file_idx on public.items (user_id, small_file_path) where small_file_path is not null;

-- ---------------------------------------------------------------------------
-- items_touch_updated_at: as in 20261204170000_initial_schema.sql, except
-- that attaching a small copy leaves updated_at alone
--
-- updated_at is what the item page's correct guards against (USE-50): a
-- small copy made while the page is open must not turn the owner's next
-- save into "changed elsewhere". Nothing else writes small_file_path.
-- ---------------------------------------------------------------------------
drop trigger items_touch_updated_at on public.items;

create trigger items_touch_updated_at
  before update on public.items
  for each row
  when (old.small_file_path is not distinct from new.small_file_path)
  execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- items_files_app_names: as in 20261208080000_orphan_files.sql, and the two
-- names of an item's small copy
--
-- "<user id>/<item id>.small.<jpg|webp>": JPEG or WebP only, the two types a
-- browser's canvas writes. Still restrictive, so it narrows the folder
-- policy and the session guard and widens nothing. The folder policy keeps
-- every name in the caller's own folder, and the 25 MB trigger counts the
-- small copies with the rest.
-- ---------------------------------------------------------------------------
alter policy items_files_app_names on storage.objects
  with check (
    bucket_id <> 'items'
    or name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
    or name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.small\.(jpg|webp)$'
  );

-- ---------------------------------------------------------------------------
-- attach_small_image: record the caller's own stored small copy
--
-- For auth.uid() only, on an item id and an extension, and nothing else:
-- the name is derived here, so a caller can only ever name their own
-- folder and their own item. Returns one of these fixed words and never
-- raises on its input:
--   attached   the item now records "<uid>/<item id>.small.<extension>"
--   not_found  no such item for the caller: another account's, one deleted
--              and one that never existed
--   not_image  the item is a link or a note
--   exists     the item already records a small copy (of either type)
--   missing    no file of that name is stored
--   invalid    an extension other than jpg or webp, or a stored file
--              without the sealed label or outside 30 to 61,469 bytes
--   expired    the file was stored more than 23 hours ago, the confirm's
--              deadline, so the sweep (which lists files over 24 hours old
--              that no item names) can never race an attach
--
-- 30 bytes is the smallest sealed file (29 bytes of envelope and one of
-- picture); 61,469 is the endpoint's 61,440-byte limit sealed. The bytes
-- themselves can't be read here: the route opens them with the caller's
-- key and refuses anything that won't open (threat 251).
--
-- Locks the caller's item, as delete_item does, so an attach and a delete
-- of the same item take turns. The owner's rights: it reads storage.objects
-- and writes a column no role may write.
-- ---------------------------------------------------------------------------
create function public.attach_small_image(p_item_id uuid, p_extension text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_kind  text;
  v_file  text;
  v_small text;
  v_name  text;
  v_label text;
  v_bytes bigint;
  v_made  timestamptz;
begin
  if v_uid is null or p_item_id is null then
    return 'not_found';
  end if;
  if p_extension is null or p_extension not in ('jpg', 'webp') then
    return 'invalid';
  end if;

  select i.kind, i.file_path, i.small_file_path into v_kind, v_file, v_small
    from public.items i
   where i.id = p_item_id and i.user_id = v_uid
     for update;
  if not found then
    return 'not_found';
  end if;
  if v_kind <> 'image' or v_file is null then
    return 'not_image';
  end if;
  if v_small is not null then
    return 'exists';
  end if;

  v_name := v_uid::text || '/' || p_item_id::text || '.small.' || p_extension;
  select o.metadata ->> 'mimetype', private.object_bytes(o.metadata), o.created_at
    into v_label, v_bytes, v_made
    from storage.objects o
   where o.bucket_id = 'items' and o.name = v_name;
  if not found then
    return 'missing';
  end if;
  if v_label is distinct from 'application/octet-stream' or v_bytes < 30 or v_bytes > 61469 then
    return 'invalid';
  end if;
  -- The clock, not the transaction's start, as the confirm's deadline.
  if v_made is null or v_made < pg_catalog.clock_timestamp() - interval '23 hours' then
    return 'expired';
  end if;

  update public.items i set small_file_path = v_name
   where i.id = p_item_id and i.user_id = v_uid;
  return 'attached';
end;
$$;

-- The explicit revoke from public is required (see the queue migration).
-- The service role gets nothing: it has no auth.uid().
revoke all on function public.attach_small_image(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.attach_small_image(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- delete_item: as in 20261206220000_delete_item.sql, and for an item with a
-- stored file, `file_present` also while either of its small names is
-- stored, attached or not
--
-- The app removes the original and both small names in one call first
-- (src/lib/items/delete.ts), so this is a fault; a direct caller of the
-- database API cannot leave a small copy behind with no item naming it. A
-- small name stored under a link's or a note's id, which no app call
-- makes, is left to the sweep, so it can't hold up that item's delete.
-- ---------------------------------------------------------------------------
create or replace function public.delete_item(p_item_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_path text;
begin
  if v_uid is null or p_item_id is null then
    return 'not_found';
  end if;

  select i.file_path into v_path
    from public.items i
   where i.id = p_item_id and i.user_id = v_uid
     for update;
  if not found then
    return 'not_found';
  end if;

  if v_path is not null and exists (
    select 1 from storage.objects o where o.bucket_id = 'items' and o.name in (v_path, v_uid::text || '/' || p_item_id::text || '.small.jpg', v_uid::text || '/' || p_item_id::text || '.small.webp')
  ) then
    return 'file_present';
  end if;

  delete from public.items i where i.id = p_item_id and i.user_id = v_uid;

  insert into public.item_deletions (item_id, user_id)
  values (p_item_id, v_uid)
  on conflict (item_id) do nothing;

  return 'deleted';
end;
$$;

-- create or replace keeps the grants; they are repeated so this file reads
-- alone. The explicit revoke from public is required (see the queue migration).
revoke execute on function public.delete_item(uuid)
  from public, anon, authenticated, service_role;

grant execute on function public.delete_item(uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- list_orphan_files: as in 20261208090000_orphan_sweep_names.sql, and a
-- name an item records as its small copy is in use too
--
-- A small copy stored and never attached, or whose item or account is gone,
-- is listed once it is more than 24 hours old, like an upload never
-- confirmed. attach_small_image refuses a file over 23 hours old.
-- ---------------------------------------------------------------------------
create or replace function public.list_orphan_files(p_user_id uuid, p_after text, p_limit integer)
returns setof text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_folder text;
begin
  if p_user_id is null or p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'list_orphan_files: invalid arguments' using errcode = '22023';
  end if;
  v_folder := p_user_id::text || '/';

  return query
  select o.name
    from storage.objects o
   where o.bucket_id = 'items'
     and o.name collate "C" >= v_folder
     and o.name collate "C" < p_user_id::text || '0'
     and pg_catalog.starts_with(o.name, v_folder)
     and o.name collate "C" > coalesce(p_after, '')
     and o.created_at < pg_catalog.clock_timestamp() - interval '24 hours'
     and private.in_own_folder(p_user_id, o.name)
     and not exists (
       select 1 from public.items i
        where i.user_id = p_user_id and i.file_path = o.name)
     and not exists (
       select 1 from public.items i
        where i.user_id = p_user_id and i.small_file_path = o.name)
   order by o.name collate "C"
   limit p_limit;
end;
$$;

-- ---------------------------------------------------------------------------
-- orphan_file_owners: as in 20261209010000_deleted_account_files.sql, and a
-- name an item records as its small copy is in use too
-- ---------------------------------------------------------------------------
create or replace function public.orphan_file_owners(p_limit integer)
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_limit is null or p_limit < 1 or p_limit > 50 then
    raise exception 'orphan_file_owners: invalid arguments' using errcode = '22023';
  end if;

  return query
  select c.id
    from (select o.name,
                 o.created_at,
                 case when pg_catalog.split_part(o.name, '/', 1)
                           ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      then pg_catalog.split_part(o.name, '/', 1)::uuid
                 end as id
            from storage.objects o
           where o.bucket_id = 'items'
             and o.created_at < pg_catalog.clock_timestamp() - interval '24 hours') c
   where c.id is not null
     and private.in_own_folder(c.id, c.name)
     and not exists (
       select 1 from public.items i
        where i.user_id = c.id and i.file_path = c.name)
     and not exists (
       select 1 from public.items i
        where i.user_id = c.id and i.small_file_path = c.name)
   group by c.id
   order by pg_catalog.min(c.created_at), c.id
   limit p_limit;
end;
$$;

-- create or replace keeps the grants; they are repeated so this file reads
-- alone. The explicit revoke from public is required (see the queue migration).
revoke execute on function public.orphan_file_owners(integer) from public, anon, authenticated;
revoke execute on function public.list_orphan_files(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.orphan_file_owners(integer) to service_role;
grant execute on function public.list_orphan_files(uuid, text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- search_sealed_items: as in 20261216150000_no_readable_content.sql, with
-- small_file_path after file_path in its result, so a result row shows the
-- small copy as a home row does. The result type changes, so the function
-- is dropped and made again: the same arguments and body, apart from the
-- result, the `page` step and the last select.
-- ---------------------------------------------------------------------------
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
  small_file_path text,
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
    select i.id, i.kind, i.status, i.skip_ai, i.created_at, i.file_path, i.small_file_path,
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
         p.owner_title_sealed, p.title_sealed
    from page p
   order by p.score desc, p.terms desc, p.similarity desc nulls last, p.rank desc nulls last, p.created_at desc, p.id desc;
end;
$$;

revoke execute on function public.search_sealed_items(int4[], int4[], int4[], int4[], int4[], double precision[], text, double precision, double precision, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.search_sealed_items(int4[], int4[], int4[], int4[], int4[], double precision[], text, double precision, double precision, integer)
  to authenticated;

-- ---------------------------------------------------------------------------
-- request_counts: the real bytes of the small copies sent
--
-- On the image kind's row only, beside month_units: month_sent_bytes is the
-- stored, sealed length of each small copy the image route sent in the
-- cycle that starts on month_sent_start. Their own cycle, so neither
-- count_image_sent's cycle nor count_file_read has to change: each starts
-- again on its own at a new cycle, and an earlier one (the owner moved
-- cycle_day back) keeps adding, as month_units does.
--
-- sent_day_small_bytes is the small copies' bytes counted on sent_day,
-- beside sent_day_units, the originals' units: the account's ceiling for a
-- UTC day is in bytes, capacity_image_units_per_day() units of 256 KiB, and
-- both share it (image_sent_room). Set or null with sent_day.
-- ---------------------------------------------------------------------------
alter table private.request_counts
  add column month_sent_start date,
  add column month_sent_bytes bigint check (month_sent_bytes >= 0),
  add column sent_day_small_bytes integer check (sent_day_small_bytes >= 0),
  add constraint request_counts_sent_bytes_pair check ((month_sent_start is null) = (month_sent_bytes is null));

-- No small copy has been counted yet: a row with a sent day gets 0.
update private.request_counts set sent_day_small_bytes = 0 where sent_day is not null;

alter table private.request_counts
  add constraint request_counts_sent_small_pair check ((sent_day is null) = (sent_day_small_bytes is null));

-- ---------------------------------------------------------------------------
-- capacity_served: every account's image bytes in the egress estimate for
-- the cycle that starts on `p_cycle`
--
-- The image route's units of replies that carried an original, at 256 KiB
-- each, plus the real bytes of the small copies it sent, each from a row
-- whose count is of this cycle. Made in numeric, so it never overflows.
-- Read without a lock. check_capacity's own sum before USE-115, with the
-- small copies' bytes added; no role is granted it.
-- ---------------------------------------------------------------------------
create function private.capacity_served(p_cycle date)
returns numeric
language sql
stable
set search_path = ''
as $$
  select coalesce(pg_catalog.sum(case when r.month_start >= p_cycle then r.month_units::numeric * 262144 else 0 end), 0)
       + coalesce(pg_catalog.sum(case when r.month_sent_start >= p_cycle then r.month_sent_bytes::numeric else 0 end), 0)
    from private.request_counts r
   where r.kind = 'image'
$$;
revoke all on function private.capacity_served(date) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- data_budget_used: as in 20261217110000_data_budget.sql, plus the real
-- bytes of the small copies sent to the account in the cycle
--
-- Each part is taken only when its own cycle is this one: an account whose
-- pictures this cycle were all small copies has a month_start from an
-- earlier cycle, and its small copies still count.
-- ---------------------------------------------------------------------------
create or replace function private.data_budget_used(p_user_id uuid, p_cycle date)
returns bigint
language sql
stable
set search_path = ''
as $$
  select coalesce((
    select least((case when r.month_start >= p_cycle then r.month_units::numeric * 262144 + coalesce(r.month_read_bytes, 0) else 0 end)
                 + (case when r.month_sent_start >= p_cycle then r.month_sent_bytes::numeric else 0 end), 9000000000000000)::bigint
      from private.request_counts r
     where r.user_id = p_user_id and r.kind = 'image'
  ), 0)
$$;
revoke all on function private.data_budget_used(uuid, date) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- check_capacity: as in 20261221200000_sign_in_emails_bounded.sql, with the
-- image route's share made by capacity_served, so the small copies' real
-- bytes are in the egress estimate
-- ---------------------------------------------------------------------------
create or replace function public.check_capacity(
  p_share integer,
  p_db_limit bigint,
  p_storage_limit bigint,
  p_egress_limit bigint,
  p_other_percent integer
)
returns table (db_percent integer, storage_percent integer, egress_percent integer, closed boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cycle     date;
  v_db        bigint;
  v_storage   bigint;
  v_served    numeric;
  v_counted   numeric;
  v_egress    bigint;
  v_over      text;
  v_closed    boolean;
begin
  if p_share is null or p_share < 50 or p_share > 95
     or p_db_limit is null or p_db_limit < 1
     or p_storage_limit is null or p_storage_limit < 1
     or p_egress_limit is null or p_egress_limit < 1
     or p_other_percent is null or p_other_percent < 0 or p_other_percent > 100 then
    raise exception 'check_capacity: invalid arguments' using errcode = '22023';
  end if;

  -- USE-99: sign-in email records older than 40 days. USE-203: the rows
  -- are chosen once, in an array, so no plan can choose more than 1,000.
  begin
    delete from private.sign_in_emails
     where ctid = any (array(select e.ctid
                               from private.sign_in_emails e
                              where e.sent_at < pg_catalog.now() - interval '40 days'
                              order by e.sent_at
                              limit 1000
                                for update skip locked));
  exception when others then
    null;
  end;

  v_cycle := private.capacity_count_start((pg_catalog.now() at time zone 'utc')::date);
  if v_cycle is null then
    raise exception 'check_capacity: no capacity row' using errcode = 'P0002';
  end if;

  select coalesce(pg_catalog.sum(pg_catalog.pg_database_size(d.oid)), 0)::bigint into v_db
    from pg_catalog.pg_database d
   where pg_catalog.has_database_privilege(d.oid, 'CONNECT');

  select coalesce(pg_catalog.sum(private.object_bytes(o.metadata)), 0)::bigint into v_storage
    from storage.objects o;

  -- USE-115: the units of originals sent, and the small copies' real bytes.
  v_served := private.capacity_served(v_cycle);

  select case when c.counted_cycle_start >= v_cycle then c.counted_cycle_bytes else 0 end::numeric into v_counted
    from private.capacity c where c.id for update;

  v_egress := least(pg_catalog.ceil((v_served + coalesce(v_counted, 0)) * (100 + p_other_percent) / 100), 9000000000000000000)::bigint;

  if v_db::numeric * 100 >= p_share::numeric * p_db_limit then
    v_over := 'database';
  elsif v_storage::numeric * 100 >= p_share::numeric * p_storage_limit then
    v_over := 'storage';
  elsif v_egress::numeric * 100 >= p_share::numeric * p_egress_limit then
    v_over := 'egress';
  end if;

  update private.capacity c set
    checked_at    = pg_catalog.now(),
    db_bytes      = v_db,
    storage_bytes = v_storage,
    egress_bytes  = v_egress,
    closed_at     = coalesce(c.closed_at, case when v_over is null then null else pg_catalog.now() end),
    closed_for    = coalesce(c.closed_for, v_over)
   where c.id
  returning c.closed_at is not null into v_closed;

  db_percent      := least(pg_catalog.floor(v_db::numeric * 100 / p_db_limit), 2147483647)::integer;
  storage_percent := least(pg_catalog.floor(v_storage::numeric * 100 / p_storage_limit), 2147483647)::integer;
  egress_percent  := least(pg_catalog.floor(v_egress::numeric * 100 / p_egress_limit), 2147483647)::integer;
  closed          := v_closed;
  return next;
end
$$;

-- create or replace keeps the grants; stated again so this file alone shows them.
revoke all on function public.check_capacity(integer, bigint, bigint, bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.check_capacity(integer, bigint, bigint, bigint, integer) to service_role;

-- ---------------------------------------------------------------------------
-- count_backup_read: as in 20261220100000_backups.sql, with the image
-- route's share made by capacity_served, as check_capacity's is, so the
-- backup job's wait at 90% of the free egress (threat 143) sees the small
-- copies' real bytes too
-- ---------------------------------------------------------------------------
create or replace function public.count_backup_read(p_user_id uuid, p_bytes bigint)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cycle   date;
  v_served  numeric;
  v_counted numeric;
begin
  if p_user_id is null then
    raise exception 'count_backup_read needs an account' using errcode = '42501';
  end if;
  if p_bytes is null or p_bytes < 0 or p_bytes > 10000000000 then
    raise exception 'bytes must be from 0 to 10000000000' using errcode = '22023';
  end if;

  perform private.capacity_add_counted(p_bytes, null);

  v_cycle := private.capacity_count_start((pg_catalog.now() at time zone 'utc')::date);
  if v_cycle is null then
    raise exception 'count_backup_read: no capacity row' using errcode = 'P0002';
  end if;
  -- USE-115: the units of originals sent, and the small copies' real bytes.
  v_served := private.capacity_served(v_cycle);
  select case when c.counted_cycle_start >= v_cycle then c.counted_cycle_bytes else 0 end::numeric into v_counted
    from private.capacity c where c.id;
  return least(v_served + coalesce(v_counted, 0), 9000000000000000000)::bigint;
end
$$;
revoke all on function public.count_backup_read(uuid, bigint) from public, anon, authenticated, service_role;
grant execute on function public.count_backup_read(uuid, bigint) to service_role;

-- ---------------------------------------------------------------------------
-- capacity_keep_departed: as in 20261216170000_capacity.sql, and a deleted
-- account's small copies' bytes stay counted too, unless they belong to a
-- past cycle. The trigger also fires for a row with only those bytes.
-- ---------------------------------------------------------------------------
create or replace function private.capacity_keep_departed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.capacity_add_counted(old.month_units::numeric * 262144, old.month_start);
  perform private.capacity_add_counted(old.month_sent_bytes::numeric, old.month_sent_start);
  return null;
end
$$;
revoke all on function private.capacity_keep_departed() from public, anon, authenticated, service_role;

drop trigger request_counts_capacity_keep on private.request_counts;

create trigger request_counts_capacity_keep
  after delete on private.request_counts
  for each row
  when (old.kind = 'image' and (old.month_units > 0 or old.month_sent_bytes > 0))
  execute function private.capacity_keep_departed();

-- ---------------------------------------------------------------------------
-- image_sent_room: the bytes left under an account's ceiling for the UTC
-- day: capacity_image_units_per_day() units of 256 KiB (104,857,600 bytes),
-- less the originals' units and the small copies' bytes counted on
-- `p_sent_day` if that is today; never below 0. A small copy counts as many
-- of its bytes as fit and an original a unit while any of it fits, so no
-- byte sent below the ceiling goes uncounted, and an original can pass it
-- by less than one unit (decision 166's addendum). Reads no table; no role
-- is granted it.
-- ---------------------------------------------------------------------------
create function private.image_sent_room(p_sent_day date, p_units integer, p_small_bytes integer)
returns bigint
language sql
stable
set search_path = ''
as $$
  select greatest(0, private.capacity_image_units_per_day()::bigint * 262144
                     - case when p_sent_day = (pg_catalog.now() at time zone 'utc')::date
                            then p_units::bigint * 262144 + coalesce(p_small_bytes, 0)
                            else 0 end)
$$;
revoke all on function private.image_sent_room(date, integer, integer) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- count_image_sent: as in 20261217110000_data_budget.sql, with the day's
-- ceiling in bytes, shared with the small copies (decision 166's addendum).
-- With no small copy counted that day it counts exactly as before. Its
-- locks, arguments, rights and (absent) grants are unchanged.
-- ---------------------------------------------------------------------------
create or replace function private.count_image_sent(p_user_id uuid, p_units integer)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_today    date := (pg_catalog.now() at time zone 'utc')::date;
  v_cycle    date;
  v_sent_day date;
  v_sent     integer;
  v_small    integer;
  v_counted  integer;
begin
  if p_user_id is null then
    raise exception 'count_image_sent needs an account' using errcode = '42501';
  end if;
  if p_units is null or p_units < 1 or p_units > 40 then
    raise exception 'units must be from 1 to 40' using errcode = '22023';
  end if;
  v_cycle := coalesce(private.capacity_count_start(v_today), private.capacity_cycle_start(v_today, 1::smallint));

  insert into private.request_counts (user_id, kind, minute_start, minute_count, day, day_count, month_start, month_units, month_read_bytes)
  values (p_user_id, 'image', pg_catalog.now(), 0, v_today, 0, v_cycle, 0, 0)
  on conflict (user_id, kind) do nothing;

  select r.sent_day, r.sent_day_units, r.sent_day_small_bytes into v_sent_day, v_sent, v_small
    from private.request_counts r
   where r.user_id = p_user_id and r.kind = 'image'
     for update;
  if not found then
    return;
  end if;

  -- USE-115: a unit counts while any of it fits under the day's ceiling,
  -- which the small copies share in bytes (image_sent_room).
  v_counted := least(p_units, pg_catalog.ceil(private.image_sent_room(v_sent_day, v_sent, v_small) / 262144.0))::integer;

  update private.request_counts c set
    sent_day             = v_today,
    sent_day_units       = (case when c.sent_day = v_today then c.sent_day_units else 0 end) + v_counted,
    sent_day_small_bytes = case when c.sent_day = v_today then c.sent_day_small_bytes else 0 end,
    month_start          = greatest(coalesce(c.month_start, v_cycle), v_cycle),
    month_units          = case when c.month_start is null or c.month_start < v_cycle then v_counted
                                else least(c.month_units, 9000000000000000) + v_counted end,
    month_read_bytes     = case when c.month_start is null or c.month_start < v_cycle then 0
                                else c.month_read_bytes end
   where c.user_id = p_user_id and c.kind = 'image';
end
$$;
revoke all on function private.count_image_sent(uuid, integer) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- take_small_image_file: count one of the caller's own small copies before
-- it is read
--
-- As take_image_file (20261219140000_count_images_before_reading.sql,
-- USE-183, decision 173) does for an original, for the item's small copy:
-- for auth.uid() only, and only the one name derived for the caller's own
-- image item that the item records as its small copy, from storage's own
-- record of that file, before storage is asked for it. `outcome` is one of:
--   missing       no such image item of the caller's, it records no small
--                 copy under its one derived name, or storage holds no file
--                 there; nothing counted
--   unusable      storage records a size outside 30 to 61,469 bytes, the
--                 lengths attach_small_image accepts; nothing counted
--   not_modified  `p_if_none_match` names the stored copy's ETag: nothing
--                 counted, and storage need not be asked; `etag` is the
--                 stored one
--   data_budget   the account is at its image allowance, with
--                 `budget_resets_at` and `retry_after_seconds`; nothing sent
--   allowed       the copy's stored length counted as sent; `file_bytes` and
--                 `etag` are storage's record of it, and the read may ask for
--                 no more than `file_bytes`
-- There are no limits to pass and no slow_down: a small copy is one unit of
-- 256 KiB at most, which the route's first count (take_image_units(1, 0))
-- took already (decision 166).
--
-- The count is the copy's stored length, never a number the caller gives,
-- added to month_sent_bytes as far as it fits under the account's ceiling
-- for the UTC day, which it shares with count_image_sent in bytes
-- (image_sent_room), and nothing once the day's 104,857,600 are used. So
-- each byte of the ceiling it uses is a byte counted, and a signed-in person
-- who calls it straight can never stop a picture being counted: QA found
-- that taking one of the day's 400 sent units for each small copy let 400
-- calls of 30 bytes do so (PR #161). What such a person can add is what
-- take_image_units already lets them (decision 166's addendum).
--
-- The ETags are compared as take_image_file compares them, without a W/ and
-- without quotes, and only after the ownership checks, so a tag tells
-- nothing about another account's copy.
--
-- Lock order (decision 171, threat 92): the reads of public.items and
-- storage.objects are plain reads. The first and only row lock is the
-- account's own image row of private.request_counts, made if there is none;
-- the allowance is read and the copy counted under it. It never writes the
-- shared capacity row, so a picture request never waits for check_capacity.
-- ---------------------------------------------------------------------------
create function public.take_small_image_file(
  p_item_id       uuid,
  p_if_none_match text,
  out outcome             text,
  out retry_after_seconds integer,
  out budget_resets_at    timestamptz,
  out file_bytes          integer,
  out etag                text
)
returns record
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user     uuid := auth.uid();
  v_today    date := (pg_catalog.now() at time zone 'utc')::date;
  v_cycle    date;
  v_path     text;
  v_bytes    bigint;
  v_tag      text;
  v_asked    text;
  v_reached  timestamptz;
  v_sent_day date;
  v_sent     integer;
  v_small    integer;
  v_counted  integer;
begin
  if v_user is null then
    raise exception 'take_small_image_file needs a signed-in account' using errcode = '42501';
  end if;

  -- 1. The caller's own picture, the one name derived for its small copy, and
  --    storage's own record of that file. Plain reads, before the row lock
  --    below: no lock on either table. The original's name is never read.
  select i.small_file_path into v_path
    from public.items i
   where i.id = p_item_id and i.user_id = v_user and i.kind = 'image' and i.file_path is not null;
  if v_path is null
     or v_path not in (v_user::text || '/' || p_item_id::text || '.small.jpg',
                       v_user::text || '/' || p_item_id::text || '.small.webp') then
    outcome := 'missing';
    return;
  end if;
  select private.object_bytes(o.metadata), o.metadata ->> 'eTag' into v_bytes, v_tag
    from storage.objects o
   where o.bucket_id = 'items' and o.name = v_path;
  if not found then
    outcome := 'missing';
    return;
  end if;
  if v_bytes is null or v_bytes < 30 or v_bytes > 61469 then
    outcome := 'unusable';
    return;
  end if;

  -- 2. The browser's copy is this file: nothing is counted, and storage is
  --    not asked.
  if v_tag is not null and p_if_none_match is not null and pg_catalog.char_length(p_if_none_match) <= 256 then
    v_asked := pg_catalog.btrim(pg_catalog.regexp_replace(p_if_none_match, '^W/', ''), '"');
    if v_asked <> '' and v_asked = pg_catalog.btrim(pg_catalog.regexp_replace(v_tag, '^W/', ''), '"') then
      outcome := 'not_modified';
      etag := v_tag;
      return;
    end if;
  end if;

  -- 3. The account's own row first, made if there is none (decision 171);
  --    everything below runs under it, so the allowance is read and the copy
  --    counted one at a time.
  v_cycle := coalesce(private.capacity_count_start(v_today), private.capacity_cycle_start(v_today, 1::smallint));
  insert into private.request_counts (user_id, kind, minute_start, minute_count, day, day_count, month_start, month_units, month_read_bytes)
  values (v_user, 'image', pg_catalog.now(), 0, v_today, 0, v_cycle, 0, 0)
  on conflict (user_id, kind) do nothing;

  select r.sent_day, r.sent_day_units, r.sent_day_small_bytes into v_sent_day, v_sent, v_small
    from private.request_counts r
   where r.user_id = v_user and r.kind = 'image'
     for update;
  if not found then
    outcome := 'missing';
    return;
  end if;

  -- 4. The allowance, read under the row's lock: refused with nothing read.
  v_reached := private.data_budget_reached(v_user);
  if v_reached is not null then
    outcome := 'data_budget';
    budget_resets_at := v_reached;
    retry_after_seconds := greatest(1, pg_catalog.ceil(extract(epoch from (v_reached - pg_catalog.now())))::integer);
    return;
  end if;

  -- 5. The copy's stored length as sent, before the read: as much of it as
  --    fits under the day's ceiling.
  v_counted := least(v_bytes, private.image_sent_room(v_sent_day, v_sent, v_small))::integer;
  if v_counted > 0 then
    update private.request_counts c set
      sent_day             = v_today,
      sent_day_units       = case when c.sent_day = v_today then c.sent_day_units else 0 end,
      sent_day_small_bytes = (case when c.sent_day = v_today then c.sent_day_small_bytes else 0 end) + v_counted,
      month_sent_start     = greatest(coalesce(c.month_sent_start, v_cycle), v_cycle),
      month_sent_bytes     = case when c.month_sent_start is null or c.month_sent_start < v_cycle then v_counted
                                  else least(c.month_sent_bytes::numeric + v_counted, 9000000000000000)::bigint end
     where c.user_id = v_user and c.kind = 'image';
  end if;

  outcome := 'allowed';
  retry_after_seconds := 0;
  file_bytes := v_bytes::integer;
  etag := v_tag;
end;
$$;
revoke all on function public.take_small_image_file(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.take_small_image_file(uuid, text) to authenticated;
