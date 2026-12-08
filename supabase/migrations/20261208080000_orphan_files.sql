-- Uploaded files that never became items are removed (USE-28, threats 46
-- and 191).
--
--   * items_after_insert: an item may name a stored file only within 23
--     hours of its upload (the confirm deadline), whatever saved it
--   * capture_with_token: answers that refusal as `upload_expired`
--   * orphan_file_owners, list_orphan_files: what the worker's sweep may
--     remove, decided here, for the service role only
--   * items_user_file_idx: the per-user lookup both of them make
--   * items_files_app_names: a signed-in user can store only the names the
--     app makes, so every file in the bucket is one the sweep can remove
--
-- The sweep itself is the worker's (src/lib/worker/orphans.ts). It removes
-- files only through the Storage API, because storage refuses a direct
-- DELETE on storage.objects, and only in one user's folder at a time. This
-- migration writes and deletes nothing.
--
-- Why the deadline makes the sweep safe: a file is listed only once it is
-- more than 24 hours old, by the database's clock. An insert naming it must
-- have passed the deadline check before the file was 23 hours old, and
-- commits within its own transaction's few seconds, so by the time the file
-- can be listed every item that will ever name it is visible to the listing.
-- items.file_path cannot be changed afterwards: no role holds that grant.
-- The hour between the two limits is the margin.

-- ---------------------------------------------------------------------------
-- The listing's anti-join, and finish_image_cleanup's look for another item
-- naming the same file.
-- ---------------------------------------------------------------------------
create index items_user_file_idx on public.items (user_id, file_path) where file_path is not null;

-- ---------------------------------------------------------------------------
-- items_after_insert: the confirm deadline
--
-- The function as in 20261207040000_image_cleanups.sql, with one check at
-- its end. It runs for sessions, capture tokens, imports and direct inserts
-- through the database API alike. A file stored more than 23 hours ago can no
-- longer become an item: the save is refused with TI002, and the whole insert
-- goes with it (no job, no clean-up row, no usage counted). A path with no
-- stored file is not refused here: capture checks the file exists first.
-- ---------------------------------------------------------------------------
create or replace function private.items_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.item_deletions d where d.item_id = new.id) then
    raise exception 'this item id cannot be used' using errcode = 'unique_violation';
  end if;

  if not new.skip_ai then
    insert into public.jobs (user_id, item_id, kind, priority)
    values (new.user_id, new.id, 'enrich', case when new.import_id is null then 0 else 1 end);
  end if;

  if new.kind = 'image' then
    insert into public.image_cleanups (item_id, user_id, priority)
    values (new.id, new.user_id, case when new.import_id is null then 0 else 1 end);
  end if;

  if new.import_id is null then
    insert into public.usage (user_id, day, captures)
    values (new.user_id, current_date, 1)
    on conflict (user_id, day) do update set captures = public.usage.captures + 1;
  else
    insert into public.usage (user_id, day, imported)
    values (new.user_id, current_date, 1)
    on conflict (user_id, day) do update set imported = public.usage.imported + 1;
  end if;

  -- The clock, not the transaction's start: a long transaction must not
  -- stretch the deadline.
  if new.file_path is not null and exists (
    select 1 from storage.objects o
     where o.bucket_id = 'items' and o.name = new.file_path
       and o.created_at < pg_catalog.clock_timestamp() - interval '23 hours') then
    raise exception 'upload too old' using errcode = 'TI002';
  end if;

  return new;
end;
$$;
revoke all on function private.items_after_insert() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- capture_with_token: the deadline is `upload_expired`
--
-- The function as in 20261206220000_delete_item.sql. The insert's own block
-- also catches TI002; the block's rollback takes the insert and everything
-- the trigger wrote with it (job, clean-up row, usage). create or replace
-- keeps the grants.
-- ---------------------------------------------------------------------------
create or replace function public.capture_with_token(
  p_token_hash text,
  p_id         uuid,
  p_kind       text,
  p_source_url text,
  p_file_path  text,
  p_user_note  text,
  p_skip_ai    boolean,
  p_daily_cap  integer
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_token_id uuid;
  v_user_id  uuid;
  v_captures integer;
  v_inserted integer;
begin
  if p_id is null or p_daily_cap is null or p_daily_cap < 0 then
    raise exception 'capture_with_token: invalid arguments' using errcode = '22023';
  end if;

  -- The lock makes a concurrent revoke or delete of this token wait until
  -- this transaction ends, and a capture that starts after a revoke has
  -- committed finds no row. It is the lock an update takes, not a shared one:
  -- two captures holding a shared lock would deadlock when both went on to
  -- write last_used_at. Captures with one token therefore run one at a time,
  -- each for the length of one insert.
  select t.id, t.user_id into v_token_id, v_user_id
    from public.capture_tokens t
   where t.token_hash = p_token_hash and t.revoked_at is null
     for no key update;
  if not found then
    return 'unauthorized';
  end if;

  -- Already saved by this owner: a repeat. It costs nothing, so the ceiling
  -- does not apply. Only the owner's own rows are looked at.
  if exists (select 1 from public.items i where i.id = p_id and i.user_id = v_user_id) then
    perform private.touch_capture_token(v_token_id, v_user_id);
    return 'duplicate';
  end if;

  -- One of this owner's deleted items: refused, before the ceiling, so a
  -- replay at the ceiling is not told to try again tomorrow (threat 115).
  -- Another account's deleted id is not looked at here: at the ceiling it is
  -- answered like an unused id, and below it the insert trigger refuses it
  -- like any taken id.
  if private.item_id_deleted(v_user_id, p_id) then
    return 'conflict';
  end if;

  -- A hard ceiling on what a leaked token can cost. It counts every capture
  -- the account made today, by token or by session.
  select u.captures into v_captures
    from public.usage u
   where u.user_id = v_user_id and u.day = current_date;
  if coalesce(v_captures, 0) >= p_daily_cap then
    return 'over_limit';
  end if;

  begin
    -- true, or null for the insert trigger to fill from the owner's setting.
    insert into public.items (id, user_id, kind, source_url, file_path, user_note, skip_ai, capture_token_id)
    values (p_id, v_user_id, p_kind, p_source_url, p_file_path, p_user_note, case when p_skip_ai then true end, v_token_id)
    on conflict (id) do nothing;
    get diagnostics v_inserted = row_count;
  exception
    when unique_violation then
      -- Raised by the insert trigger: the id was deleted while this waited on it.
      return 'conflict';
    when sqlstate 'TI002' then
      -- The file was uploaded more than 23 hours ago (USE-28).
      return 'upload_expired';
  end;

  perform private.touch_capture_token(v_token_id, v_user_id);

  if v_inserted = 1 then
    return 'created';
  end if;
  -- The id was taken between the look above and the insert. By the same
  -- owner: a repeat. By anyone else: refused, and nothing of that item is read.
  if exists (select 1 from public.items i where i.id = p_id and i.user_id = v_user_id) then
    return 'duplicate';
  end if;
  return 'conflict';
end;
$$;

-- ---------------------------------------------------------------------------
-- orphan_file_owners: the accounts that have a file to sweep
--
-- Ids only, never a path, as claim_jobs and claim_image_cleanups hand out
-- work with its own user. A candidate is a file in the items bucket, in the
-- folder of an account that exists, stored more than 24 hours ago, that no
-- item of that account names. A folder whose account was deleted is left
-- alone: decision 113, taken on the owner's behalf under the 30-minute rule
-- on 8 December 2026 (follow-up USE-89; threat 191). Accounts with the
-- oldest candidate come first, so each run resumes where the last stopped
-- with nothing stored.
--
-- Security definer: it reads storage.objects and auth.users, which the
-- service role's own rights do not reach. It reads nothing else of an item.
-- ---------------------------------------------------------------------------
create function public.orphan_file_owners(p_limit integer)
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
  select u.id
    from storage.objects o
    join auth.users u on u.id::text = pg_catalog.split_part(o.name, '/', 1)
   where o.bucket_id = 'items'
     and o.created_at < pg_catalog.clock_timestamp() - interval '24 hours'
     and not exists (
       select 1 from public.items i
        where i.user_id = u.id and i.file_path = o.name)
   group by u.id
   order by pg_catalog.min(o.created_at), u.id
   limit p_limit;
end;
$$;

-- ---------------------------------------------------------------------------
-- list_orphan_files: one account's files to sweep, a page at a time
--
-- Names in the items bucket inside p_user_id's folder, stored more than 24
-- hours ago, that no item of p_user_id names. The folder is written as a
-- range over the bucket's C-collated name index: every name that starts
-- with "<id>/" sorts at or after it and before "<id>0", since "0" follows
-- "/"; p_after is a bound on the same index. Ordered by name, after p_after
-- (null: from the start), so the worker pages through them
-- without holding anything between pages. A null created_at never
-- qualifies. Nothing is locked or written.
-- ---------------------------------------------------------------------------
create function public.list_orphan_files(p_user_id uuid, p_after text, p_limit integer)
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
     and not exists (
       select 1 from public.items i
        where i.user_id = p_user_id and i.file_path = o.name)
   order by o.name collate "C"
   limit p_limit;
end;
$$;

-- The explicit revoke from public is required (see the queue migration).
revoke execute on function public.orphan_file_owners(integer) from public, anon, authenticated;
revoke execute on function public.list_orphan_files(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.orphan_file_owners(integer) to service_role;
grant execute on function public.list_orphan_files(uuid, text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- items_files_app_names: only the names the app makes
--
-- The app stores every image as "<user id>/<item id>.<jpg|png|webp>", both
-- ids lower-case uuids (imagePath in src/lib/capture/capture.ts). Before
-- this, a signed-in user could store any name in their own folder through
-- the storage API, including one the worker's path rule refuses (a "?", a
-- "%", a nested folder), which the sweep would never remove. Restrictive, so
-- it narrows the folder policy and the session guard and widens nothing.
-- The service role is not held to it; the app's service-key uploads use the
-- same names.
-- ---------------------------------------------------------------------------
create policy items_files_app_names on storage.objects
  as restrictive
  for insert
  to authenticated
  with check (
    bucket_id <> 'items'
    or name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
  );
