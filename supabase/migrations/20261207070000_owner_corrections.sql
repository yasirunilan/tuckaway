-- Correcting an item's title and tags (USE-50).
--
--   * private rule functions for the owner's title and tags, shared by the
--     table checks and correct_item
--   * item_content gains the owner's own columns beside the AI's
--   * search_text is built from the title and tags as shown
--   * updated_at moves only when the AI writes
--   * the worker's key may write the AI's columns only
--   * correct_item: the signed-in owner corrects one item's title and tags
--   * search_items returns the owner's title when there is one
--
-- The AI's title and tags are kept as the AI wrote them. The owner's are
-- stored beside them, and what is shown and searched is worked out from both:
-- the owner's title over the AI's; the AI's tags without those the owner
-- removed, then those the owner added. So a later description changes only
-- what the AI suggested (the owner's decision 92 of 7 December 2026), and no
-- worker code needs to know about corrections.
--
-- A correction is never sent to an AI provider and does not remake the
-- item's vector (the owner's decision 90): keyword search follows it at once,
-- search by meaning keeps the vector made when the item was described
-- (threat 163, accepted).
--
-- Rollback: drop correct_item; restore search_items from 20261205170000;
-- restore the service role's table-level insert, update, delete, truncate,
-- references and trigger on item_content;
-- restore the trigger on every update and the old search_text expression;
-- drop the four checks, the four columns and the five rule functions.

-- ---------------------------------------------------------------------------
-- The rules
--
-- Immutable, caller's rights and a pinned search path. The table checks and
-- the generated column run them as whoever writes the row, so the service
-- role needs execute; signed-in users never write item_content themselves.
--
-- The same rules are in src/lib/items/corrections.ts. tests/title-cases.ts
-- and tests/tag-cases.ts run through both (tests/db/correct.test.ts). Change
-- them together. None of them normalises: the app makes the title and each
-- added tag NFC first, and every text made only of the tag characters is
-- already NFC, so the two agree.
-- ---------------------------------------------------------------------------

-- A title: 1 to 200 characters, the token label rule of
-- 20261205160000_capture_token_label_joiners.sql (threat 59) unchanged, and
-- no space of the kinds String.prototype.trim removes at either end. The
-- other characters trim removes are refused by the label rule anyway.
create function private.is_plain_title(p_title text)
returns boolean
language sql
immutable
parallel safe
set search_path = ''
as $$
  select p_title is not null
     and pg_catalog.char_length(p_title) between 1 and 200
     -- nothing from the refused list
     and p_title !~ '[\x01-\x1F\x7F-\x9F\xAD\x61C\x180E\x200B\x200E\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\x1D173-\x1D17A\xE0000-\xE007F]'
     -- at least one visible character
     and p_title ~ '[^\x01-\x1F\x7F-\x9F\xAD\x61C\x180E\x200B\x200E\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\x1D173-\x1D17A\xE0000-\xE007F\x20\xA0\x34F\x115F\x1160\x1680\x17B4\x17B5\x180B-\x180D\x180F\x2000-\x200A\x202F\x205F\x2800\x3000\x3164\xFE00-\xFE0F\xFFA0\xE0100-\xE01EF\x200C\x200D]'
     -- no joiner or non-joiner without a visible character directly before it
     and p_title !~ '(?<![^\x01-\x1F\x7F-\x9F\xAD\x61C\x180E\x200B\x200E\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\x1D173-\x1D17A\xE0000-\xE007F\x20\xA0\x34F\x115F\x1160\x1680\x17B4\x17B5\x180B-\x180D\x180F\x2000-\x200A\x202F\x205F\x2800\x3000\x3164\xFE00-\xFE0F\xFFA0\xE0100-\xE01EF\x200C\x200D])[\x200C\x200D]'
     -- and none without a visible character directly after it
     and p_title !~ '[\x200C\x200D](?![^\x01-\x1F\x7F-\x9F\xAD\x61C\x180E\x200B\x200E\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\x1D173-\x1D17A\xE0000-\xE007F\x20\xA0\x34F\x115F\x1160\x1680\x17B4\x17B5\x180B-\x180D\x180F\x2000-\x200A\x202F\x205F\x2800\x3000\x3164\xFE00-\xFE0F\xFFA0\xE0100-\xE01EF\x200C\x200D])'
     -- no trimmable space at either end
     and p_title !~ '^[\x20\xA0\x1680\x2000-\x200A\x202F\x205F\x3000]'
     and p_title !~ '[\x20\xA0\x1680\x2000-\x200A\x202F\x205F\x3000]$'
$$;

-- A tag the owner adds (the owner's decision 91): 1 to 40 characters from one
-- list, a-z, 0-9, space, ASCII punctuation but the comma, and the lower-case
-- Latin-1 letters U+00DF to U+00FF but U+00F7; no space at either end and
-- never two in a row. No Unicode classes and no lower(): the stack's ICU
-- collation may differ from the hosted project's, and the app must apply
-- exactly the same rule.
create function private.is_owner_tag(p_tag text)
returns boolean
language sql
immutable
parallel safe
set search_path = ''
as $$
  select p_tag is not null
     and pg_catalog.char_length(p_tag) between 1 and 40
     and p_tag ~ '^[\x21-\x2B\x2D-\x40\x5B-\x7E\xDF-\xF6\xF8-\xFF]([\x20-\x2B\x2D-\x40\x5B-\x7E\xDF-\xF6\xF8-\xFF]*[\x21-\x2B\x2D-\x40\x5B-\x7E\xDF-\xF6\xF8-\xFF])?$'
     and pg_catalog.strpos(p_tag, '  ') = 0
$$;

-- The owner's added tags: one dimension or empty, at most 20, no null, no
-- repeat, each one passing is_owner_tag.
create function private.are_owner_tags(p_tags text[])
returns boolean
language sql
immutable
parallel safe
set search_path = ''
as $$
  select p_tags is not null
     and coalesce(pg_catalog.array_ndims(p_tags), 1) = 1
     and pg_catalog.cardinality(p_tags) <= 20
     and pg_catalog.array_position(p_tags, null) is null
     and not exists (select 1 from pg_catalog.unnest(p_tags) as t(tag) where not private.is_owner_tag(t.tag))
     and (select pg_catalog.count(distinct t.tag) from pg_catalog.unnest(p_tags) as t(tag)) = pg_catalog.cardinality(p_tags)
$$;

-- The tags the owner removed: one dimension or empty, at most 40, no null, no
-- repeat, each 1 to 40 characters. No rule on the characters: a removed tag
-- is matched exactly against what the AI wrote, which may be in another case,
-- script or normal form, or hold an invisible character from before
-- descriptions were cleaned of them, and it is never drawn. The app refuses
-- U+0000 and half a surrogate pair before calling (Postgres cannot store
-- either and would quote the value in its error).
create function private.are_removed_tags(p_tags text[])
returns boolean
language sql
immutable
parallel safe
set search_path = ''
as $$
  select p_tags is not null
     and coalesce(pg_catalog.array_ndims(p_tags), 1) = 1
     and pg_catalog.cardinality(p_tags) <= 40
     and pg_catalog.array_position(p_tags, null) is null
     and not exists (select 1 from pg_catalog.unnest(p_tags) as t(tag) where pg_catalog.char_length(t.tag) not between 1 and 40)
     and (select pg_catalog.count(distinct t.tag) from pg_catalog.unnest(p_tags) as t(tag)) = pg_catalog.cardinality(p_tags)
$$;

-- The tags as shown: the AI's in their order without the removed ones, then
-- the added ones that are neither already there nor removed. A null list
-- counts as empty. The twin of effectiveTags in src/lib/items/corrections.ts.
create function private.effective_tags(p_tags text[], p_added text[], p_removed text[])
returns text[]
language sql
immutable
parallel safe
set search_path = ''
as $$
  select array(
           select a.tag
             from pg_catalog.unnest(coalesce(p_tags, '{}')) with ordinality as a(tag, place)
            where a.tag <> all (coalesce(p_removed, '{}'))
            order by a.place
         )
      || array(
           select o.tag
             from pg_catalog.unnest(coalesce(p_added, '{}')) with ordinality as o(tag, place)
            where o.tag <> all (coalesce(p_tags, '{}'))
              and o.tag <> all (coalesce(p_removed, '{}'))
            order by o.place
         )
$$;

revoke all on function private.is_plain_title(text) from public, anon, authenticated;
revoke all on function private.is_owner_tag(text) from public, anon, authenticated;
revoke all on function private.are_owner_tags(text[]) from public, anon, authenticated;
revoke all on function private.are_removed_tags(text[]) from public, anon, authenticated;
revoke all on function private.effective_tags(text[], text[], text[]) from public, anon, authenticated;
grant execute on function private.is_plain_title(text) to service_role;
grant execute on function private.is_owner_tag(text) to service_role;
grant execute on function private.are_owner_tags(text[]) to service_role;
grant execute on function private.are_removed_tags(text[]) to service_role;
grant execute on function private.effective_tags(text[], text[], text[]) to service_role;

-- ---------------------------------------------------------------------------
-- The owner's columns. Null means "the owner has not changed this".
--
--   owner_title         the owner's title; null: the AI's stands
--   owner_tags_added    tags the owner added and has not removed since,
--                       oldest first, at most 20
--   owner_tags_removed  tags the owner removed and has not added back since,
--                       newest first, at most 40; null with owner_tags_added
--   owner_changed_at    when the owner last saved a correction
--
-- A content row can now hold the owner's columns only, for an item that has
-- not been described: "has a content row" no longer means "was described".
-- ---------------------------------------------------------------------------
alter table public.item_content
  add column owner_title text,
  add column owner_tags_added text[],
  add column owner_tags_removed text[],
  add column owner_changed_at timestamptz,
  add constraint item_content_owner_title_is_plain
    check (owner_title is null or private.is_plain_title(owner_title)),
  add constraint item_content_owner_tags_added_are_plain
    check (owner_tags_added is null or private.are_owner_tags(owner_tags_added)),
  add constraint item_content_owner_tags_removed_bounded
    check (owner_tags_removed is null or private.are_removed_tags(owner_tags_removed)),
  add constraint item_content_owner_tags_apart
    check (not (owner_tags_added && owner_tags_removed));

-- The keyword index follows the title and tags as shown. A removed tag no
-- longer matches unless the same word is in the summary or the text. This
-- rewrites the table under a lock, which at this size takes well under a
-- second; a worker storing a result waits for it.
alter table public.item_content alter column search_text set expression as (
  setweight(to_tsvector('english', coalesce(owner_title, title, '')), 'A')
  || setweight(to_tsvector('english', coalesce(summary, '') || ' '
       || private.tags_to_text(private.effective_tags(tags, owner_tags_added, owner_tags_removed))), 'B')
  || setweight(to_tsvector('english', coalesce(extracted_text, '')), 'C')
);

-- updated_at keeps meaning "the AI last wrote here". correct_item sets
-- owner_changed_at instead.
drop trigger item_content_touch_updated_at on public.item_content;
create trigger item_content_touch_updated_at
  before update of title, summary, item_type, tags, extracted_text, model on public.item_content
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- The worker's key: the AI's columns only. complete_enrich_job, which runs
-- with the caller's rights, inserts these eight and updates these six. So
-- no later description, "Try again" or "Analyze this" can replace a
-- correction, whatever the worker's code does (threat 161).
--
-- Signed-in users keep select only. They correct through correct_item.
-- ---------------------------------------------------------------------------
-- Nor may it delete or empty the table, or hang anything on it: a content row
-- goes only with its item, through the foreign key (threat 161).
revoke insert, update, delete, truncate, references, trigger on public.item_content from service_role;
grant insert (item_id, user_id, title, summary, item_type, tags, extracted_text, model)
  on public.item_content to service_role;
grant update (title, summary, item_type, tags, extracted_text, model)
  on public.item_content to service_role;

-- ---------------------------------------------------------------------------
-- correct_item
--
-- The signed-in owner changes one item's title, or adds and removes its
-- tags, or both. Signed-in users have no write privilege on item_content
-- (threat 10), so this runs with its owner's rights, like retry_item and
-- delete_item. Its own filters are the barrier: the user is auth.uid() and
-- nothing else, it takes no user, and every statement carries user_id.
--
-- The page sends what changed in its sheet, never the whole list:
--   p_title         the new title, or null to leave the title as it is
--   p_tags_added    tags added in the sheet, or null
--   p_tags_removed  tags removed in the sheet, exactly as the page showed
--                   them, or null
-- They are applied to the owner's own two lists. The AI's tags are never
-- read or written here, so AI tags stored while the sheet was open stay,
-- the same save sent twice stores the same thing, and two tabs that change
-- different tags both keep their changes.
--
-- Returns one of three fixed words and never raises on its input, so no
-- value is quoted into the database log (threat 164):
--   saved      the correction is stored
--   invalid    a value breaks a rule; nothing was written
--   not_found  no such item for the caller (or no caller)
-- The values are checked before any row is read, so they answer the same
-- whoever owns the id (threat 160).
--
-- Lock order: the item, then its content row, as every writer of
-- item_content takes them (threat 92).
-- ---------------------------------------------------------------------------
create function public.correct_item(p_item_id uuid, p_title text, p_tags_added text[], p_tags_removed text[])
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid         uuid := auth.uid();
  v_new_added   text[] := coalesce(p_tags_added, '{}');
  v_new_removed text[] := coalesce(p_tags_removed, '{}');
  v_tags        boolean;
  v_old_added   text[];
  v_old_removed text[];
  v_added       text[];
  v_removed     text[];
  v_written     integer;
begin
  if v_uid is null or p_item_id is null then
    return 'not_found';
  end if;

  if not private.are_owner_tags(v_new_added) or not private.are_removed_tags(v_new_removed) then
    return 'invalid';
  end if;
  v_tags := pg_catalog.cardinality(v_new_added) > 0 or pg_catalog.cardinality(v_new_removed) > 0;
  if p_title is null and not v_tags then
    return 'invalid';
  end if;
  if p_title is not null and not private.is_plain_title(p_title) then
    return 'invalid';
  end if;
  if v_new_added && v_new_removed then
    return 'invalid';
  end if;

  -- Another account's item does not pass the filter, so it is never locked
  -- or read, and gives the same answer as an id that never existed.
  perform 1
     from public.items i
    where i.id = p_item_id and i.user_id = v_uid
      for update;
  if not found then
    return 'not_found';
  end if;

  if v_tags then
    select c.owner_tags_added, c.owner_tags_removed
      into v_old_added, v_old_removed
      from public.item_content c
     where c.item_id = p_item_id and c.user_id = v_uid;

    -- The stored added tags without those removed now, then the new ones not
    -- already there.
    v_added := array(
                 select o.tag
                   from pg_catalog.unnest(coalesce(v_old_added, '{}')) with ordinality as o(tag, place)
                  where o.tag <> all (v_new_removed)
                  order by o.place
               )
            || array(
                 select n.tag
                   from pg_catalog.unnest(v_new_added) with ordinality as n(tag, place)
                  where n.tag <> all (coalesce(v_old_added, '{}'))
                  order by n.place
               );
    if pg_catalog.cardinality(v_added) > 20 then
      return 'invalid';
    end if;

    -- The new removed ones first, then the stored ones neither added nor
    -- removed now, keeping the newest 40.
    v_removed := (v_new_removed
               || array(
                    select o.tag
                      from pg_catalog.unnest(coalesce(v_old_removed, '{}')) with ordinality as o(tag, place)
                     where o.tag <> all (v_new_added)
                       and o.tag <> all (v_new_removed)
                     order by o.place
                  ))[1:40];
  end if;

  insert into public.item_content (item_id, user_id, owner_title, owner_tags_added, owner_tags_removed, owner_changed_at)
  values (p_item_id, v_uid, p_title, v_added, v_removed, pg_catalog.now())
  on conflict (item_id) do update
    set owner_title = coalesce(excluded.owner_title, public.item_content.owner_title),
        owner_tags_added = case when v_tags then excluded.owner_tags_added else public.item_content.owner_tags_added end,
        owner_tags_removed = case when v_tags then excluded.owner_tags_removed else public.item_content.owner_tags_removed end,
        owner_changed_at = excluded.owner_changed_at
    where public.item_content.user_id = v_uid;
  get diagnostics v_written = row_count;

  return case when v_written = 1 then 'saved' else 'not_found' end;
end;
$$;

-- The explicit revoke from public is required (see the queue migration).
-- The service role gets nothing: it has no auth.uid(), and a correction is
-- never made with the service key.
revoke execute on function public.correct_item(uuid, text, text[], text[])
  from public, anon, authenticated, service_role;
grant execute on function public.correct_item(uuid, text, text[], text[])
  to authenticated;

-- ---------------------------------------------------------------------------
-- search_items: the body of 20261205170000 with one change in the page CTE,
-- so its rows carry the owner's title when there is one. Same signature,
-- same return shape, same matching.
-- ---------------------------------------------------------------------------
create or replace function public.search_items(
  p_query           text,
  p_embedding       double precision[],
  p_embedding_model text,
  p_min_similarity  double precision,
  p_limit           integer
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
  matched    text[]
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
           pg_catalog.row_number() over (order by c.terms desc, c.rank desc, c.created_at desc, c.id desc) as place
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
           pg_catalog.row_number() over (order by n.distance, n.item_id) as place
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
    -- Reciprocal rank fusion: a place on either list counts, both count more.
    select coalesce(k.id, s.id) as id,
           coalesce(1.0::double precision / (60 + k.place), 0)
             + coalesce(1.0::double precision / (60 + s.place), 0) as score,
           coalesce(k.terms, 0) as terms,
           s.id is not null as by_meaning
      from keyword k
      full join semantic s on s.id = k.id
  ),
  page as (
    select i.id, i.kind, i.status, i.source_url, i.user_note, i.skip_ai, i.created_at, i.file_path,
           i.search_text as own_text,
           -- The owner's title when they gave one (USE-50).
           coalesce(ic.owner_title, ic.title) as title,
           ic.search_text as content_text,
           m.score, m.terms, m.by_meaning
      from merged m
      join public.items i on i.id = m.id and i.user_id = v_uid
      left join public.item_content ic on ic.item_id = i.id and ic.user_id = v_uid
     order by m.score desc, m.terms desc, i.created_at desc, i.id desc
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
         ], null)
    from page p
   order by p.score desc, p.terms desc, p.created_at desc, p.id desc;
end;
$$;


-- The explicit revoke from public is required (see the queue migration),
-- re-stated with the replaced function.
revoke execute on function public.search_items(text, double precision[], text, double precision, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.search_items(text, double precision[], text, double precision, integer)
  to authenticated;
