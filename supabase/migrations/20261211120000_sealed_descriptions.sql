-- Descriptions, final links and corrections are stored sealed (USE-137, part
-- 1, decision 126, threats 217 and 219). Part 4 of encrypting saved content
-- at rest. Links and notes follow in part 2.
--
--   * complete_enrich_job takes an item's description and final link sealed
--     with the account's own key, and its words as fingerprints, where it took
--     readable text. It also takes the time of the owner's last correction as
--     the worker read it, and writes nothing when there has been one since:
--     the words stored follow the owner's title and tags, so the worker reads
--     them again and makes new ones.
--   * correct_item takes the owner's title and tag lists sealed. The app
--     merges the lists now, because the database cannot read them, so it
--     sends the item's whole owner state: null means "the owner never
--     changed this". It also takes the two stamps the app read, and writes
--     nothing when either has moved.
--   * The worker's key may write the AI's sealed columns and the words of
--     item_content, and still nothing of the owner's (threat 161).
--
-- Neither function names a readable content column, so USE-143 can drop those
-- without touching either. What the database checked about content (the
-- lengths, the rules for titles and tags) the app checks now; the database
-- checks a sealed value's shape and size, and a word list's size.
--
-- Stops, changing nothing, while item_content has any row: every row there
-- today holds a readable description or correction, which nothing after this
-- could store a sealed one beside.
--
-- Both functions are dropped and created, because their arguments change. The
-- deployment before this one fails to describe and to correct until the app
-- is deployed: the owner's decision of 11 December 2026.
--
-- Rollback, only while nothing is sealed: drop both functions; recreate
-- complete_enrich_job from 20261210110000_bounded_search_words.sql and
-- correct_item from 20261207070000_owner_corrections.sql, each with its
-- revoke and grant; revoke the grants below.

do $$ begin
  if exists (select 1 from public.item_content) then
    raise exception 'item_content is not empty: delete every described or corrected item, then push again. Nothing in this file was applied.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- The worker's key: the AI's sealed columns and the words, never the owner's
-- ---------------------------------------------------------------------------
grant insert (title_sealed, summary_sealed, item_type_sealed, tags_sealed, extracted_text_sealed, head_words, text_words, words_version),
      update (title_sealed, summary_sealed, item_type_sealed, tags_sealed, extracted_text_sealed, head_words, text_words, words_version)
  on public.item_content to service_role;

-- ---------------------------------------------------------------------------
-- complete_enrich_job
--
-- The body of 20261210110000_bounded_search_words.sql, storing sealed values
-- and words. Answers:
--   done           the job is finished
--   stale          the caller no longer holds the job; nothing was written
--   owner_changed  the owner corrected the item since p_owner_changed_at;
--                  nothing was written, and the job is still the caller's
-- ---------------------------------------------------------------------------
drop function public.complete_enrich_job(uuid, uuid, uuid, boolean, text, text, text, text[], text, text, double precision[], text, bigint, bigint, bigint, text);

create function public.complete_enrich_job(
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

  update public.items i
     set status = 'ready',
         final_url_sealed = case when v_store then p_final_url_sealed else i.final_url_sealed end,
         own_words        = case when v_store then p_own_words        else i.own_words        end,
         words_version    = case when v_store then p_words_version    else i.words_version    end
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
-- correct_item
--
-- The signed-in owner's title and tags for one item, sealed by the app
-- (src/lib/items/correct.ts), with the words of the title, summary and tags
-- now shown. Signed-in users have no write privilege on item_content (threat
-- 10), so this runs with its owner's rights, like retry_item and delete_item.
-- Its own filters are the barrier: the user is auth.uid() and nothing else,
-- it takes no user, and every statement carries user_id.
--
-- The three values are the item's whole owner state, not a change to it: the
-- app read the old one, applied the change, and names both of the row's
-- stamps as it read them. Null stamps mean "there was no content row".
--
-- A signed-in user who calls this directly can store bytes or numbers of
-- their own making, within the table's checks, in their own items only. They
-- spoil only what they see and find themselves.
--
-- Returns one of four fixed words and never raises on its input, so no value
-- is quoted into the database log (threat 164):
--   saved      the correction is stored
--   changed    a correction or a description was stored since the app read
--              the row; nothing was written, and the app reads it again
--   invalid    a value is not of its column's shape or size; nothing was
--              written
--   not_found  no such item for the caller (or no caller)
--
-- Lock order: the item, then its content row, as every writer of
-- item_content takes them (threat 92).
-- ---------------------------------------------------------------------------
drop function public.correct_item(uuid, text, text[], text[]);

create function public.correct_item(
  p_item_id                   uuid,
  p_owner_title_sealed        bytea,
  p_owner_tags_added_sealed   bytea,
  p_owner_tags_removed_sealed bytea,
  p_head_words                int4[],
  p_words_version             smallint,
  p_expected_updated_at       timestamptz,
  p_expected_owner_changed_at timestamptz
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid              uuid := auth.uid();
  v_updated_at       timestamptz;
  v_owner_changed_at timestamptz;
  v_written          integer;
begin
  if v_uid is null or p_item_id is null then
    return 'not_found';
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

  -- With no row both stay null, and a row always has updated_at.
  select c.updated_at, c.owner_changed_at
    into v_updated_at, v_owner_changed_at
    from public.item_content c
   where c.item_id = p_item_id and c.user_id = v_uid;
  if v_updated_at is distinct from p_expected_updated_at
     or v_owner_changed_at is distinct from p_expected_owner_changed_at then
    return 'changed';
  end if;

  begin
    insert into public.item_content as c (
      item_id, user_id, owner_title_sealed, owner_tags_added_sealed, owner_tags_removed_sealed, head_words, words_version, owner_changed_at)
    values (
      p_item_id, v_uid, p_owner_title_sealed, p_owner_tags_added_sealed, p_owner_tags_removed_sealed, p_head_words, p_words_version, pg_catalog.now())
    on conflict (item_id) do update
      set owner_title_sealed        = excluded.owner_title_sealed,
          owner_tags_added_sealed   = excluded.owner_tags_added_sealed,
          owner_tags_removed_sealed = excluded.owner_tags_removed_sealed,
          head_words                = excluded.head_words,
          -- The oldest version among the row's lists: text_words is kept.
          words_version             = least(c.words_version, excluded.words_version),
          owner_changed_at          = excluded.owner_changed_at
      where c.user_id = v_uid;
    get diagnostics v_written = row_count;
  exception when check_violation or feature_not_supported then
    -- Not re-raised: the message would quote the row. The second is a list
    -- of more than one dimension.
    return 'invalid';
  end;

  return case when v_written = 1 then 'saved' else 'not_found' end;
end;
$$;

-- The explicit revoke from public is required (see the queue migration).
-- The service role gets nothing: it has no auth.uid(), and a correction is
-- never made with the service key.
revoke execute on function public.correct_item(uuid, bytea, bytea, bytea, int4[], smallint, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.correct_item(uuid, bytea, bytea, bytea, int4[], smallint, timestamptz, timestamptz)
  to authenticated;
