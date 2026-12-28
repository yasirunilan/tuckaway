-- A shared link whose page can't be read keeps the title the sharing app sent
-- (USE-209, decision 190, threat 273; the owner's yes of 20 December 2026,
-- which revisits their decision of 6 December).
--
--   * items.shared_title_sealed: the title, sealed with the account's own
--     key (rule 8), on a link only, the same shape as an owner's title (200
--     characters at most). Its words are in own_words, under the title field.
--   * the signed-in session may write it when it saves a link, and never
--     change it: no update grant names it.
--   * complete_enrich_job deletes it when it stores a reading, in the same
--     update that marks the item ready, so a page that can be read ends as it
--     did before. Its own_words are already made from the link, the note and
--     the final address only, so the title's words go with it.
--   * search_sealed_items compares the title's words only for a link with a
--     stored read failure (USE-207) and no title of its own, which is when the
--     app shows the title, and returns read_failure and the sealed title.
--
-- The title comes from another app on the phone, so it is untrusted (rule 4):
-- the app cleans it to a plain title (src/lib/items/shared-title.ts) before
-- it seals it, and the database, which can't read it, checks its shape. It is
-- never sent to an AI provider: the worker never reads the column.
--
-- No table, policy or backfill: older links never kept a title. Row-level
-- security is unchanged: the owner reads the column through the select grant
-- and the row policy on items, and tuckaway_backup through its table-wide
-- select.
--
-- What complete_enrich_job and search_sealed_items take doesn't change, and
-- neither does what complete_enrich_job answers. The app before USE-209 keeps
-- working on this database: it never reads the column, it drops the two new
-- result columns of the search, and it sends no title. The app of USE-209
-- reads the column, so the owner pushes this first, from the pull request's
-- branch, then merges (README, the USE-209 upgrade note).
--
-- Rollback: deploy the app before USE-209, which neither reads nor needs the
-- column; the database can stay.

-- ---------------------------------------------------------------------------
-- 1. The column: links only, sealed, the same shape as an owner's title.
-- ---------------------------------------------------------------------------
alter table public.items
  add column shared_title_sealed bytea,
  add constraint items_shared_title_sealed_shape check (shared_title_sealed is null
    or (kind = 'link'
        and octet_length(shared_title_sealed) between 29 and 829
        and substring(shared_title_sealed from 1 for 1) = '\x01'::bytea));

comment on column public.items.shared_title_sealed is
  'USE-209: the title the sharing app sent with a link, sealed. Shown only while the link has a read failure and no title of its own; deleted when its page is read.';

-- ---------------------------------------------------------------------------
-- 2. The signed-in session writes it when saving, and never changes it.
-- ---------------------------------------------------------------------------
grant insert (shared_title_sealed) on public.items to authenticated;

-- ---------------------------------------------------------------------------
-- 3. complete_enrich_job
--
-- The body of 20261211120000_sealed_descriptions.sql, with one more line in
-- the update that marks the item ready: a stored reading deletes the shared
-- title. Nothing from the page stored ("don't analyze") keeps it. The same
-- arguments, answers and grants.
-- ---------------------------------------------------------------------------
create or replace function public.complete_enrich_job(
  p_job_id                uuid,
  p_user_id               uuid,
  p_lock_token            uuid,
  p_store_content         boolean,
  p_title_sealed          bytea,
  p_summary_sealed        bytea,
  p_item_type_sealed      bytea,
  p_tags_sealed           bytea,
  p_extracted_text_sealed bytea,
  p_final_url_sealed      bytea,
  p_model                 text,
  p_own_words             int4[],
  p_head_words            int4[],
  p_text_words            int4[],
  p_words_version         smallint,
  -- The content row's owner_changed_at as the caller read it. Null: there was
  -- no row, or its owner had never corrected it.
  p_owner_changed_at      timestamptz,
  p_embedding             double precision[],
  p_embedding_model       text,
  p_ai_input_tokens       bigint,
  p_ai_output_tokens      bigint,
  p_embedding_tokens      bigint
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_item_id          uuid;
  v_job              public.jobs%rowtype;
  v_skip_ai          boolean;
  v_store            boolean;
  v_owner_changed_at timestamptz;
begin
  -- A job's item never changes, so it can be read before any lock is taken.
  select j.item_id into v_item_id
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id;
  if not found then
    return 'stale';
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
    return 'stale';
  end if;

  select * into v_job
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id
     for update;

  if not found
     or v_job.status <> 'running'
     or v_job.kind <> 'enrich'
     or v_job.lock_token is distinct from p_lock_token then
    return 'stale';
  end if;

  v_store := coalesce(p_store_content, false) and not v_skip_ai;

  if v_store then
    -- Every writer of item_content locks the item first (threat 92), so what
    -- is read here holds until this transaction ends, and no row can appear
    -- between the update below and the insert.
    select c.owner_changed_at into v_owner_changed_at
      from public.item_content c
     where c.item_id = v_job.item_id and c.user_id = v_job.user_id;
    if v_owner_changed_at is distinct from p_owner_changed_at then
      return 'owner_changed';
    end if;

    -- Naming `model` is what moves updated_at (item_content_touch_updated_at).
    update public.item_content c
       set title_sealed = p_title_sealed,
           summary_sealed = p_summary_sealed,
           item_type_sealed = p_item_type_sealed,
           tags_sealed = p_tags_sealed,
           extracted_text_sealed = p_extracted_text_sealed,
           model = p_model,
           head_words = p_head_words,
           text_words = p_text_words,
           words_version = p_words_version
     where c.item_id = v_job.item_id and c.user_id = v_job.user_id;
    if not found then
      insert into public.item_content (
        item_id, user_id, title_sealed, summary_sealed, item_type_sealed, tags_sealed, extracted_text_sealed,
        model, head_words, text_words, words_version)
      values (
        v_job.item_id, v_job.user_id, p_title_sealed, p_summary_sealed, p_item_type_sealed, p_tags_sealed, p_extracted_text_sealed,
        p_model, p_head_words, p_text_words, p_words_version);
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

  -- A stored reading deletes the title the sharing app sent (USE-209): the
  -- page has its own now. p_own_words, made from the link, the note and the
  -- final address, no longer holds its words either.
  update public.items i
     set status = 'ready',
         final_url_sealed    = case when v_store then p_final_url_sealed else i.final_url_sealed    end,
         own_words           = case when v_store then p_own_words        else i.own_words           end,
         words_version       = case when v_store then p_words_version    else i.words_version       end,
         shared_title_sealed = case when v_store then null               else i.shared_title_sealed end
   where i.id = v_job.item_id and i.user_id = v_job.user_id;

  perform private.add_ai_usage(v_job.user_id, p_ai_input_tokens, p_ai_output_tokens, p_embedding_tokens);

  update public.jobs j
     set status = 'done', locked_at = null, lock_token = null, last_error = null
   where j.id = v_job.id and j.user_id = v_job.user_id;

  return 'done';
end;
$$;

-- The explicit revoke from public is required (see the queue migration).
revoke execute on function public.complete_enrich_job(uuid, uuid, uuid, boolean, bytea, bytea, bytea, bytea, bytea, bytea, text, int4[], int4[], int4[], smallint, timestamptz, double precision[], text, bigint, bigint, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.complete_enrich_job(uuid, uuid, uuid, boolean, bytea, bytea, bytea, bytea, bytea, bytea, text, int4[], int4[], int4[], smallint, timestamptz, double precision[], text, bigint, bigint, bigint)
  to service_role;

-- ---------------------------------------------------------------------------
-- 4. search_sealed_items
--
-- The result gains read_failure and shared_title_sealed, after the columns
-- of 20261223000000_small_images.sql (USE-115), the newest copy, so the
-- function is dropped and made again, as that file did: the same arguments,
-- body and grants, and still no comment, apart from three things.
--
--   * A link whose title the app shows is the shared one (`shown` below):
--     its own_words are compared with the query's title fingerprints too.
--     For any other item they never are, so a link that waits to be read, or
--     isn't analyzed, is never found by words it doesn't show.
--   * A title is found in head_words or, for those links, in own_words. It
--     counts as the title, with the title's weight.
--   * The page and the result carry read_failure and the sealed title, which
--     the app opens only when it shows the title.
--
-- `shown` is the app's rule (src/lib/items/shared-title.ts), on the stored
-- values: a link with a read failure, and neither the reading's title nor the
-- owner's.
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
                    when i.kind = 'link' and i.read_failure is not null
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
