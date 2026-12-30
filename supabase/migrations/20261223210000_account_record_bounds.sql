-- Every kind of record an account can add has an upper bound (USE-395,
-- decision 239; threats 60, 205, 206 and 294). Everyone shares one database,
-- so what one account can keep there is bounded, kind by kind.
--
--   * create_capture_token: after making a token, removes the account's old
--     revoked ones. The 20 most recently revoked stay, and so does every one
--     that an item names
--   * imports_before_insert: an account holds at most 100 import records
--     that no item names, and those older than 8 days go when it starts
--     another
--   * file_limit_check: an account holds at most 1,200 files, and the details
--     sent with a file are at most 4 KB
--   * account_details_bounded, on auth.users: the details an account keeps
--     about itself in the sign-in service are at most 16 KB
--   * complete_enrich_job: an account holds at most 100 MB of page text, its
--     search data counted
--   * check_capacity, every 15 minutes: used session renewals, renewals that
--     nothing holds any more, checks of an authenticator app's code, and
--     sign-ins that were started and not finished go after a day, and a
--     session's browser name longer than 2,000 bytes is cut to 500 characters
--
-- Every bound is held here, because a signed-in person can reach the database
-- API, storage and the sign-in service without the app. Nobody using the app
-- meets one: 500 pictures are 1,000 files, 500 items of 200 KB of text are
-- 100 MB, and the app writes neither kind of details.
--
-- It adds no table and no column, and removes nothing when it is applied: an
-- account's old rows go when it next makes a token or starts an import, and
-- old sign-in records at the next run after it.
--
-- Order: merge and deploy first, then push (README, the USE-395 upgrade
-- note). Either half works without the other.
--
-- Rollback: restore create_capture_token from
-- 20261223060000_stopped_account_checks.sql, imports_before_insert from
-- 20261207010000_skip_ai_covers_waiting.sql, and file_limit_check from
-- 20261223040000_one_file_per_upload_id.sql, with its trigger as in
-- 20261209070000_file_limit.sql (create or replace). Restore
-- complete_enrich_job from 20261223180000_shared_title.sql and check_capacity
-- from 20261223000000_small_images.sql. Then
--   drop trigger account_details_bounded on auth.users;
--   drop function private.account_details_bounded(), private.folder_files(uuid, text),
--     private.import_limit_lock_key(uuid);

-- ---------------------------------------------------------------------------
-- create_capture_token: as in 20261223060000_stopped_account_checks.sql, and
-- the account's old revoked tokens go
--
-- A revoked token is kept so that an item still says which token saved it,
-- and so that Settings lists it. Past the 20 most recently revoked, one that
-- no item names does neither job. So an account holds at most 530: 10 active,
-- 20 recent, and one for each of its 500 items.
--
-- Creates of one account run one at a time (the lock below), and a create is
-- the only way to add a token, so the bound holds for creates sent together.
--
-- The new row first, then the old ones. Its foreign key takes the account's
-- row, and an account's deletion and a stop take the tokens before that row
-- (threat 92). Taken after a token's lock, the two would wait for each other.
--
-- Old rows are locked without waiting. One that something else holds can't be
-- removed, so the whole create fails with 55P03 and nothing is added: the app
-- says that the token couldn't be created, and trying again works.
--
-- An item can come to name a token between the read and the lock: a save with
-- it that had begun before it was revoked. So the delete looks again, in a
-- statement of its own, once the rows are locked and no save can name them.
--
-- Replaced in place: same signature, caller's rights and grant, for the
-- service role only.
-- ---------------------------------------------------------------------------
create or replace function public.create_capture_token(
  p_user_id    uuid,
  p_token_hash text,
  p_label      text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c_revoked_kept constant integer := 20;
  v_live   integer;
  v_id     uuid;
  v_old    uuid[];
  v_locked uuid[];
begin
  if p_user_id is null or p_token_hash is null or p_label is null then
    raise exception 'create_capture_token: invalid arguments' using errcode = '22023';
  end if;

  -- One create at a time per user, so the counts below are exact.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('tuckaway.capture_tokens.' || p_user_id::text, 0)
  );

  if private.account_stopped(p_user_id) then
    raise exception 'A stopped account can''t have new capture tokens.' using errcode = 'TA003';
  end if;

  select count(*) into v_live
    from public.capture_tokens t
   where t.user_id = p_user_id and t.revoked_at is null;
  if v_live >= 10 then
    return null;
  end if;

  insert into public.capture_tokens (user_id, token_hash, label)
  values (p_user_id, p_token_hash, p_label)
  returning id into v_id;

  select pg_catalog.array_agg(r.id) into v_old
    from (select t.id
            from public.capture_tokens t
           where t.user_id = p_user_id and t.revoked_at is not null
           order by t.revoked_at desc, t.id
          offset c_revoked_kept) r
   where not exists (select 1 from public.items i where i.capture_token_id = r.id);
  if v_old is null then
    return v_id;
  end if;

  select pg_catalog.array_agg(l.id) into v_locked
    from (select t.id
            from public.capture_tokens t
           where t.id = any (v_old) and t.user_id = p_user_id
           order by t.id
             for update skip locked) l;
  if exists (select 1 from public.capture_tokens t
              where t.id = any (v_old) and t.id <> all (coalesce(v_locked, '{}'))) then
    raise exception 'an old capture token is in use' using errcode = '55P03';
  end if;

  delete from public.capture_tokens t
   where t.id = any (v_locked) and t.user_id = p_user_id
     and not exists (select 1 from public.items i where i.capture_token_id = t.id);
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- import_limit_lock_key: the advisory lock key of one account's new imports
--
-- A key space of its own, so that imports started at the same moment are
-- counted one after another and wait for nothing else.
-- ---------------------------------------------------------------------------
create function private.import_limit_lock_key(p_user_id uuid)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.hashtextextended('tuckaway.import_limit:' || p_user_id::text, 0)
$$;
revoke all on function private.import_limit_lock_key(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- imports_before_insert: from 20261207010000_skip_ai_covers_waiting.sql, with
-- a bound on the account's import records
--
-- An import record that an item names stays, and there are at most 500 of
-- those. Of the others an account holds at most 100: one more is refused with
-- TI006, and the whole request with it. Those older than 8 days are removed
-- first. A phone can carry an import on for 7 days, so none is taken from
-- under it.
--
-- Checked for every row. This function is volatile, so its reads see the rows
-- that the same request has already added, and a request with thousands stops
-- at the first that doesn't fit.
--
-- A repeat of an import that is there adds nothing. It is let through to the
-- primary key, which answers it as a repeat, as before.
--
-- Held to it: a signed-in person's own inserts, in the app or through the
-- database API (the role claim `authenticated`, which they can't change), as
-- the item limits are. A restore isn't.
--
-- Lock order (threat 92): the account's lock, shared, first, as before. The
-- deletion takes it before it removes anything, so an import waits for a
-- deletion there and holds nothing. Then the lock for imports, then the
-- account's row, which the new row's foreign key takes anyway, and only then
-- the old records, without waiting.
--
-- The old records are looked at again once they are locked: a save into one
-- may have finished in between, and a save locks the record it names
-- (items_before_insert).
-- ---------------------------------------------------------------------------
create or replace function private.imports_before_insert()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_unnamed_max constant integer := 100;
  c_unnamed_age constant interval := interval '8 days';
  v_old uuid[];
begin
  perform pg_catalog.pg_advisory_xact_lock_shared(private.skip_ai_lock_key(new.user_id));

  if new.skip_ai is null then
    select s.skip_ai_by_default into new.skip_ai
      from public.user_settings s
     where s.user_id = new.user_id;
    new.skip_ai := coalesce(new.skip_ai, false);
  end if;

  if coalesce(auth.jwt() ->> 'role', '') <> 'authenticated' then
    return new;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(private.import_limit_lock_key(new.user_id));
  if exists (select 1 from public.imports m where m.id = new.id and m.user_id = new.user_id) then
    return new;
  end if;
  perform 1 from auth.users u where u.id = new.user_id for key share;

  select pg_catalog.array_agg(l.id) into v_old
    from (select m.id
            from public.imports m
           where m.user_id = new.user_id
             and m.created_at < pg_catalog.now() - c_unnamed_age
             and not exists (select 1 from public.items i where i.import_id = m.id)
           order by m.id
             for update of m skip locked) l;
  if v_old is not null then
    delete from public.imports m
     where m.id = any (v_old) and m.user_id = new.user_id
       and not exists (select 1 from public.items i where i.import_id = m.id);
  end if;

  if (select count(*)
        from public.imports m
       where m.user_id = new.user_id
         and not exists (select 1 from public.items i where i.import_id = m.id)) >= c_unnamed_max then
    raise exception 'too many imports started' using errcode = 'TI006', detail = c_unnamed_max::text;
  end if;
  return new;
end;
$$;

revoke all on function private.imports_before_insert() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- folder_files: how many files one account's folder holds now
--
-- Read as folder_bytes reads it (20261209070000_file_limit.sql). p_except
-- leaves one name out (the file being written). Owner's rights, for the
-- function below only.
-- ---------------------------------------------------------------------------
create function private.folder_files(p_user_id uuid, p_except text)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)
    from storage.objects o
   where o.bucket_id = 'items'
     and o.name collate "C" >= p_user_id::text || '/'
     and o.name collate "C" < p_user_id::text || '0'
     and pg_catalog.starts_with(o.name, p_user_id::text || '/')
     and o.name is distinct from p_except
$$;
revoke all on function private.folder_files(uuid, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- file_limit_check: as in 20261223040000_one_file_per_upload_id.sql, with a
-- bound on the number of files and on the details sent with one
--
-- The number. An account holds at most two files for each item it may have, a
-- picture and its small copy, and 200 more for uploads not yet saved: 1,200. It is worked out from the item limit, so the README's step
-- that changes one changes the other. Counted under the account's lock, for a
-- file with no bytes too. A file that replaces one of its own name adds no
-- row, so the worker's clean copy passes at the bound.
--
-- The details. Storage keeps what it knows of a file in `metadata`, a few
-- hundred bytes, and what the sender adds in `user_metadata`, which the app
-- doesn't use. Together they are at most 4 KB. A row that held more before this rule can still be written, as
-- long as it doesn't grow.
--
-- Both are refused with TS003, which the app shows as any failed save.
--
-- A row with no `metadata` at all is counted without the lock. Storage gives
-- every file it stores its metadata, so no upload arrives this way, and
-- thousands of such rows in one transaction, one lock each, would run out of
-- lock memory (a test fixture did).
--
-- The trigger gains `user_metadata` among the columns it watches. Replaced,
-- not dropped and made again: that needs only the TRIGGER right on storage's
-- table, which isn't ours.
-- ---------------------------------------------------------------------------
create or replace function private.file_limit_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_details_max constant integer := 4096;
  c_files_spare constant integer := 200;
  v_owner   uuid;
  v_max     bigint;
  v_files   bigint;
  v_moved   boolean;
  v_details integer;
  v_size    bigint;
  v_old     bigint;
  v_used    bigint;
  v_item    text;
begin
  -- Upload links, resumable and multipart uploads are not accepted into
  -- this bucket at all (upload_way_refused), for any role: a link is refused
  -- when it would be signed, the others at their creation and every chunk.
  if private.upload_way_refused() then
    raise exception 'this way of uploading is not accepted' using errcode = 'TS002';
  end if;

  v_owner := case when new.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
                  then pg_catalog.split_part(new.name, '/', 1)::uuid
             end;
  if v_owner is null then
    return new;
  end if;

  -- Only the writer's own folder (USE-217). A signed-in person or a visitor
  -- writing into a folder that isn't their own is left to the folder policy,
  -- which refuses it: no rule below reads that folder for them, and they never
  -- take its lock. The two roles are named, and the role is the one the write
  -- runs as, because that is what row-level security goes by; this definer
  -- function doesn't change it. The folder test is items_files_insert_own's
  -- own, so every write skipped here is one that policy refuses, and a
  -- visitor has no folder. Every other role, the service key's and the
  -- database's own included, stores in any folder and is held to every rule.
  -- If a policy ever lets a visitor or a session write outside its own
  -- folder, this skip has to go.
  if pg_catalog.current_setting('role') in ('anon', 'authenticated')
     and (storage.foldername(new.name))[1] is distinct from auth.uid()::text then
    return new;
  end if;

  -- The details sent with the file (USE-395). No name, size or detail in the message.
  v_details := pg_catalog.octet_length(coalesce(new.metadata::text, '')) + pg_catalog.octet_length(coalesce(new.user_metadata::text, ''));
  if v_details > c_details_max
     and (tg_op = 'INSERT'
          or v_details > pg_catalog.octet_length(coalesce(old.metadata::text, '')) + pg_catalog.octet_length(coalesce(old.user_metadata::text, ''))) then
    raise exception 'file details too large' using errcode = 'TS003';
  end if;

  v_size := private.object_bytes(new.metadata);
  if new.metadata is not null then
    perform pg_catalog.pg_advisory_xact_lock(private.file_limit_lock_key(v_owner));
  end if;

  -- One file per item id (USE-217, decision 200). Only an original's three
  -- names (.jpg, .png, .webp). A small copy's two names (USE-115) are not
  -- checked here: attach_small_image records only one, and the sweep removes
  -- an unrecorded one after 24 hours, like any unconfirmed file.
  -- Read after the lock, so another upload of the id that held it is seen
  -- once it has committed. A row already stored under this name is this
  -- file being replaced, not a second one; on an update, the row as it was
  -- is this file being moved. A file with no bytes is not held to it: no
  -- confirm accepts one, and the sweep removes it.
  if v_size > 0
     and new.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$' then
    v_item := pg_catalog.split_part(new.name, '.', 1);
    if not exists (select 1 from storage.objects o where o.bucket_id = 'items' and o.name = new.name)
       and exists (
         select 1
           from storage.objects o
          where o.bucket_id = 'items'
            and o.name in (v_item || '.jpg', v_item || '.png', v_item || '.webp')
            and o.name <> new.name
            and not (tg_op = 'UPDATE' and old.bucket_id = 'items' and o.name = old.name)
       ) then
      -- Answered as storage answers a second file of the same name. No name
      -- or size in it.
      raise exception 'an item id holds one file' using errcode = 'unique_violation';
    end if;
  end if;

  select l.files_bytes_max, l.items_max::bigint * 2 + c_files_spare into v_max, v_files from private.account_limits() l;
  -- A file moved within the folder: the row as it was is not another file.
  v_moved := tg_op = 'UPDATE' and old.bucket_id = 'items' and old.name is distinct from new.name
             and pg_catalog.starts_with(old.name, v_owner::text || '/');

  -- The number of files (USE-395).
  if private.folder_files(v_owner, new.name) - (case when v_moved then 1 else 0 end) >= v_files
     and not exists (select 1 from storage.objects o where o.bucket_id = 'items' and o.name = new.name) then
    raise exception 'too many files' using errcode = 'TS003', detail = v_files::text;
  end if;

  -- A row that records no size adds nothing to the sum, so it cannot take the
  -- account past its limit. It is checked when its size is set (UPDATE OF
  -- metadata).
  if v_size = 0 then
    return new;
  end if;

  v_used := private.folder_bytes(v_owner, new.name);
  if v_moved then
    v_used := v_used - private.object_bytes(old.metadata);
  end if;

  if v_used + v_size <= v_max then
    return new;
  end if;

  select private.object_bytes(o.metadata) into v_old
    from storage.objects o
   where o.bucket_id = 'items' and o.name = new.name;
  if found and v_size <= v_old + 1 then
    return new;
  end if;

  -- DETAIL is the account's own limit and nothing else: never a name or a size.
  raise exception 'file space limit reached' using errcode = 'TS001', detail = v_max::text;
end;
$$;
revoke all on function private.file_limit_check() from public, anon, authenticated, service_role;

create or replace trigger items_file_limit
  before insert or update of metadata, user_metadata, name, bucket_id on storage.objects
  for each row
  when (new.bucket_id = 'items')
  execute function private.file_limit_check();

-- ---------------------------------------------------------------------------
-- account_details_bounded: the details an account keeps about itself in the
-- sign-in service (threat 294)
--
-- They are in `raw_user_meta_data`. The app writes nothing there but the mark
-- of a sign-up nobody has confirmed. At most 16 KB: past that a write that
-- makes it larger is refused with TA004, which the service answers as an
-- error of its own.
--
-- An error on auth.users stops sign-ins, so it is raised only for a value
-- that is too large and has grown. Signing in and renewing a session work for
-- an account at the bound, and for one that held more before.
--
-- The caller's rights, and only the sign-in service's role may run it: it
-- reads and writes nothing but the row it is given.
-- ---------------------------------------------------------------------------
create function private.account_details_bounded()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c_max constant integer := 16384;
  v_new integer := pg_catalog.octet_length(coalesce(new.raw_user_meta_data::text, ''));
begin
  if v_new > c_max
     and (tg_op = 'INSERT' or v_new > pg_catalog.octet_length(coalesce(old.raw_user_meta_data::text, ''))) then
    raise exception 'account details too large' using errcode = 'TA004';
  end if;
  return new;
end;
$$;
revoke all on function private.account_details_bounded() from public, anon, authenticated, service_role;
grant execute on function private.account_details_bounded() to supabase_auth_admin;

create trigger account_details_bounded
  before insert or update of raw_user_meta_data on auth.users
  for each row
  execute function private.account_details_bounded();

-- ---------------------------------------------------------------------------
-- complete_enrich_job: as in 20261223180000_shared_title.sql, and an account
-- holds at most 100 MB of page text
--
-- One item can hold up to 200,000 characters of text and the words search
-- finds it by. Past 100 MB for the account, a new item is stored without its
-- page text: its title, its summary, its tags and the search by those work as
-- before. An item that already has text keeps what it has, unless the new
-- text takes no more room, so reading a page again never takes its text away.
--
-- Two jobs of one account that finish at the same moment don't see each
-- other's text, so the bound can be passed by one item for each job that runs
-- at once.
--
-- Replaced in place: same arguments, answers, caller's rights and grant.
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
  c_page_text_max    constant bigint := 104857600;
  v_item_id          uuid;
  v_job              public.jobs%rowtype;
  v_skip_ai          boolean;
  v_store            boolean;
  v_owner_changed_at timestamptz;
  v_text_new         bigint;
  v_text_own         bigint;
  v_text_others      bigint;
  v_text_full        boolean := false;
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

    -- USE-395: what the account's page text takes, this item's own apart.
    -- Neither size reads the text itself.
    v_text_new := coalesce(pg_catalog.octet_length(p_extracted_text_sealed), 0) + coalesce(pg_catalog.pg_column_size(p_text_words), 0);
    select coalesce(pg_catalog.sum(s.bytes) filter (where s.item_id = v_job.item_id), 0),
           coalesce(pg_catalog.sum(s.bytes) filter (where s.item_id <> v_job.item_id), 0)
      into v_text_own, v_text_others
      from (select c.item_id,
                   coalesce(pg_catalog.octet_length(c.extracted_text_sealed), 0) + coalesce(pg_catalog.pg_column_size(c.text_words), 0) as bytes
              from public.item_content c
             where c.user_id = v_job.user_id) s;
    v_text_full := v_text_new > v_text_own and v_text_others + v_text_new > c_page_text_max;

    -- Naming `model` is what moves updated_at (item_content_touch_updated_at).
    update public.item_content c
       set title_sealed = p_title_sealed,
           summary_sealed = p_summary_sealed,
           item_type_sealed = p_item_type_sealed,
           tags_sealed = p_tags_sealed,
           extracted_text_sealed = case when v_text_full then c.extracted_text_sealed else p_extracted_text_sealed end,
           model = p_model,
           head_words = p_head_words,
           text_words = case when v_text_full then c.text_words else p_text_words end,
           -- The oldest version among the row's lists, where text_words is kept.
           words_version = case when v_text_full and c.text_words is not null then least(c.words_version, p_words_version) else p_words_version end
     where c.item_id = v_job.item_id and c.user_id = v_job.user_id;
    if not found then
      insert into public.item_content (
        item_id, user_id, title_sealed, summary_sealed, item_type_sealed, tags_sealed, extracted_text_sealed,
        model, head_words, text_words, words_version)
      values (
        v_job.item_id, v_job.user_id, p_title_sealed, p_summary_sealed, p_item_type_sealed, p_tags_sealed, case when v_text_full then null else p_extracted_text_sealed end,
        p_model, p_head_words, case when v_text_full then null else p_text_words end, p_words_version);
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

-- ---------------------------------------------------------------------------
-- check_capacity: as in 20261223000000_small_images.sql, and old session
-- renewals, code checks and unfinished sign-ins go
--
-- Each renewal of a session marks its record in auth.refresh_tokens as used
-- and adds a new one, and each check of an authenticator app's code adds a
-- row to auth.mfa_challenges. Both go after a day.
--
--   * A used renewal stays for a day, however often the session renews in
--     between: the service ends a session whose older record is used again,
--     which is how a stolen one is found out (threat 294).
--   * The newest used one of each session stays, however old: a device whose
--     last answer was lost comes back with it.
--   * One not used yet goes after a day too, once its session has 20 newer
--     ones not used either. When a used one is sent again within 10 seconds,
--     the service can add another and leave those before it as they are. A
--     device holds the last one it was given. Newer ones come only from the
--     same session, so 20 can't appear while the device is away.
--   * Each session's own mark is found first, in one read, and its older ones
--     compared with it.
--   * A sign-in that was started and not finished can leave a row in
--     auth.flow_state. It goes after a day, long after it could be finished,
--     in a block of its own, so a failure in one clean-up leaves the others as
--     they are.
--   * A session keeps the browser name it was sent. One longer than 2,000
--     bytes is cut here and not at the sign-in, so a fault can't stop a
--     sign-in or a renewal.
--   * The rows are chosen once, in an array, as with the email records, and
--     never waited for.
--   * A failure, running out of time included, changes nothing else here, and
--     the next run catches up.
--
-- Replaced in place: same arguments, answer, owner's rights and grant.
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

  -- While Postgres's figures about a table are old, it can choose a nested
  -- loop for the clean-up below, which reads the table again for every
  -- session. Off for this transaction only.
  perform pg_catalog.set_config('enable_nestloop', 'off', true);

  -- USE-395: used renewal records, those left behind unused, and checks of an
  -- app's code, older than a day. Last, so these rows are held only for a
  -- moment, and nothing is waited for afterwards.
  -- Here and below, `execute` plans each statement for the tables as they are
  -- at that run.
  begin
    execute $q$
    delete from auth.refresh_tokens
     where id = any (array(select t.id
                             from auth.refresh_tokens t
                             join (select n.session_id, max(n.id) as id
                                     from auth.refresh_tokens n
                                    where n.revoked
                                    group by n.session_id) newest
                               on newest.session_id = t.session_id and t.id < newest.id
                            where t.revoked
                              and t.updated_at < pg_catalog.now() - interval '24 hours'
                            limit 10000
                              for update of t skip locked))
    $q$;
    execute $q$
    delete from auth.refresh_tokens
     where id = any (array(select t.id
                             from auth.refresh_tokens t
                             join (select r.session_id, r.id
                                     from (select n.session_id, n.id,
                                                  pg_catalog.row_number() over (partition by n.session_id order by n.id desc) as place
                                             from auth.refresh_tokens n
                                            where not n.revoked) r
                                    where r.place = 20) twentieth
                               on twentieth.session_id = t.session_id and t.id < twentieth.id
                            where not t.revoked
                              and t.updated_at < pg_catalog.now() - interval '24 hours'
                            limit 10000
                              for update of t skip locked))
    $q$;
    execute $q$
    delete from auth.mfa_challenges
     where id = any (array(select c.id
                             from auth.mfa_challenges c
                            where c.created_at < pg_catalog.now() - interval '24 hours'
                            limit 10000
                              for update skip locked))
    $q$;
  exception
    when query_canceled then
      -- Out of time: the check above stays, and the rest waits for the next run.
      return next;
      return;
    when others then
      null;
  end;

  -- USE-395: sign-ins that were started and not finished, older than a day.
  begin
    execute $q$
    delete from auth.flow_state
     where id = any (array(select f.id
                             from auth.flow_state f
                            where f.created_at < pg_catalog.now() - interval '24 hours'
                            limit 10000
                              for update skip locked))
    $q$;
  exception
    when query_canceled then
      -- Out of time: the check above stays, and the rest waits for the next run.
      return next;
      return;
    when others then
      null;
  end;

  -- USE-395: a session's browser name longer than 2,000 bytes.
  begin
    execute $q$
    update auth.sessions s
       set user_agent = pg_catalog.left(s.user_agent, 500)
     where s.id = any (array(select l.id
                               from auth.sessions l
                              where pg_catalog.octet_length(l.user_agent) > 2000
                              limit 10000
                                for update skip locked))
    $q$;
  exception
    when query_canceled then
      -- Out of time: the check above stays, and the rest waits for the next run.
      return next;
      return;
    when others then
      null;
  end;

  return next;
end
$$;
