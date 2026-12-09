-- Each account has a limit on the items it holds and on the new items it adds
-- in a UTC day (USE-102, threat 205; the owner's decisions of 9 December 2026:
-- 500 items, 50 new items a day, the numbers held in the database).
--
--   * account_limits: the two numbers, in one function. Changing one is the
--     README's SQL Editor step, never a Vercel setting: a signed-in person can
--     insert items through the database API, which no app setting binds
--   * item_limit_lock_key: one advisory lock key per account, a key space of
--     its own
--   * items_after_insert: the two checks, for every way of saving
--   * capture_with_token: answers them as `daily_limit` and `item_limit`, and
--     reads today's count on the UTC day
--   * capture_token_limits: the two numbers for a token's reply
--   * my_limits: what a signed-in person's pages show
--
-- The total is counted from the live rows under the lock, not kept in a
-- counter that could drift. Deleting an item frees room in the total at
-- once. Today's count is the usage row's captures and imports, which a delete
-- never lowers, so deleting does not give back a save for the day.

-- ---------------------------------------------------------------------------
-- account_limits: the numbers every account is held to
--
-- A function, not a table: a table of settings would hold no user_id, which
-- CLAUDE.md rule 1 does not allow. Stable, not immutable, so a plan cached by
-- a session that is already open never keeps a number after the owner
-- changes it. Only the security-definer functions below, which have the same
-- owner, call it.
-- ---------------------------------------------------------------------------
create function private.account_limits(out items_max integer, out items_per_day integer)
returns record
language sql
stable
set search_path = ''
as $$
  select 500, 50
$$;
revoke all on function private.account_limits() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- item_limit_lock_key: the advisory lock key of one account's item limits
--
-- Apart from skip_ai_lock_key: the two locks are taken for different reasons
-- and in a fixed order (the skip lock in the BEFORE trigger, this one in the
-- AFTER trigger), and sharing a key would turn the skip lock's shared hold
-- into an exclusive one for every save.
-- ---------------------------------------------------------------------------
create function private.item_limit_lock_key(p_user_id uuid)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.hashtextextended('tuckaway.item_limit:' || p_user_id::text, 0)
$$;
revoke all on function private.item_limit_lock_key(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- items_after_insert: the item limits
--
-- The function as in 20261208080000_orphan_files.sql, with two changes:
--
--   * usage is written to the UTC day worked out from the clock. current_date
--     follows the session's time zone, which a caller of the database API can
--     set, and a far time zone would reach another day's row (threat 205).
--     On Supabase the database's own zone is UTC, so rows written before mean
--     the same.
--   * after the usage step, the account's two limits are checked, and over
--     either the save is refused with TI003 (new items today) or TI004 (items
--     held). The raise takes the item, its job, its clean-up row and its
--     usage with it. DETAIL carries the number that was passed, so a refusal
--     can name it; it is the account's own limit and nothing else.
--
-- An AFTER trigger on purpose: a repeat of an id already saved fails on the
-- primary key before AFTER triggers run, so a repeat at the limit is still
-- answered as a repeat, not as a refusal.
--
-- The lock: two saves of one account wait for each other here, so the second
-- counts after the first has committed or rolled back. Each count is its own
-- statement after the lock, so it reads with a snapshot that sees the other
-- save. The usage row's lock alone does not cover two saves on either side
-- of midnight, nor the total.
--
-- Bound: every insert made in a signed-in user's request (the app's pages,
-- the database API and any function a user calls alike: the request's role
-- claim is `authenticated`, which a user cannot change), and every
-- capture-token save (capture_token_id is set by capture_with_token and by
-- nothing else). Not bound: the service key's own inserts that are not a
-- token's save, and the database owner's (the SQL Editor). The app makes
-- neither; both are held by the owner, the tests and a restore, and both
-- bypass every policy already. Those inserts are still counted in usage.
-- ---------------------------------------------------------------------------
create or replace function private.items_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_day       date := (pg_catalog.now() at time zone 'utc')::date;
  v_items_max integer;
  v_per_day   integer;
  v_today     integer;
  v_held      bigint;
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
    values (new.user_id, v_day, 1)
    on conflict (user_id, day) do update set captures = public.usage.captures + 1;
  else
    insert into public.usage (user_id, day, imported)
    values (new.user_id, v_day, 1)
    on conflict (user_id, day) do update set imported = public.usage.imported + 1;
  end if;

  if new.capture_token_id is not null or coalesce(auth.jwt() ->> 'role', '') = 'authenticated' then
    perform pg_catalog.pg_advisory_xact_lock(private.item_limit_lock_key(new.user_id));
    select l.items_max, l.items_per_day into v_items_max, v_per_day from private.account_limits() l;

    -- This save included.
    select u.captures + u.imported into v_today
      from public.usage u
     where u.user_id = new.user_id and u.day = v_day;
    if coalesce(v_today, 0) > v_per_day then
      raise exception 'daily item limit reached' using errcode = 'TI003', detail = v_per_day::text;
    end if;

    select count(*) into v_held from public.items i where i.user_id = new.user_id;
    if v_held > v_items_max then
      raise exception 'item limit reached' using errcode = 'TI004', detail = v_items_max::text;
    end if;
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
-- item_limit_reached: whether the account's next new item would pass a limit
--
-- `daily_limit`, `item_limit`, or null. It is the same reading as the
-- trigger's, without the lock, so capture_with_token can name the account's
-- own limit before its token-only ceiling: with both at 50, the day's limit
-- would otherwise always be answered as the token's `over_limit`. The trigger
-- stays the guard: a save that passes this look is still counted under the
-- lock. Owner's rights, for the service role only, and for one account.
-- ---------------------------------------------------------------------------
create function private.item_limit_reached(p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_items_max integer;
  v_per_day   integer;
begin
  select l.items_max, l.items_per_day into v_items_max, v_per_day from private.account_limits() l;
  if coalesce((select u.captures + u.imported from public.usage u
                where u.user_id = p_user_id and u.day = (pg_catalog.now() at time zone 'utc')::date), 0) >= v_per_day then
    return 'daily_limit';
  end if;
  if (select count(*) from public.items i where i.user_id = p_user_id) >= v_items_max then
    return 'item_limit';
  end if;
  return null;
end;
$$;
revoke all on function private.item_limit_reached(uuid) from public, anon, authenticated;
grant execute on function private.item_limit_reached(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- capture_with_token: the item limits, and the UTC day
--
-- The function as in 20261208080000_orphan_files.sql. After a repeat and a
-- deleted id, the account's item limits are looked at first, so a token at
-- the day's limit is told `daily_limit`, with its number and time, as every
-- other way of saving is (the coordinator's decision of 9 December 2026).
-- Then its own ceiling (`p_daily_cap`, CAPTURE_TOKEN_DAILY_CAP), now on the
-- UTC day as the trigger counts it: a setting lower than the daily item limit
-- answers `over_limit`, and one at or above it never binds. The insert's
-- block also catches TI003 and TI004, for a save that passed the look but met
-- another save under the trigger's lock; its rollback takes everything the
-- trigger wrote. create or replace keeps the grants.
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
  v_limit    text;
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

  -- The account's own limits, before the token's: the answer names them.
  v_limit := private.item_limit_reached(v_user_id);
  if v_limit is not null then
    return v_limit;
  end if;

  -- A hard ceiling on what a leaked token can cost. It counts every capture
  -- the account made today, by token or by session, on the UTC day.
  select u.captures into v_captures
    from public.usage u
   where u.user_id = v_user_id and u.day = (pg_catalog.now() at time zone 'utc')::date;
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
    when sqlstate 'TI003' then
      -- The account's new items for today (USE-102).
      return 'daily_limit';
    when sqlstate 'TI004' then
      -- The items the account holds (USE-102).
      return 'item_limit';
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
-- capture_token_limits: the numbers a token's refusal names
--
-- Asked only after capture_with_token has answered `daily_limit` or
-- `item_limit`, so the reply can carry the number that was passed. The owner
-- comes from the token inside the database, as in capture_id_deleted: no user
-- id is a parameter. An unknown or revoked token gets no row. For the
-- service role only.
-- ---------------------------------------------------------------------------
create function public.capture_token_limits(p_token_hash text)
returns table (items_max integer, items_per_day integer)
language sql
stable
security definer
set search_path = ''
as $$
  select l.items_max, l.items_per_day
    from public.capture_tokens t
    cross join private.account_limits() l
   where t.token_hash = p_token_hash and t.revoked_at is null
$$;

revoke execute on function public.capture_token_limits(text) from public, anon, authenticated;
grant execute on function public.capture_token_limits(text) to service_role;

-- ---------------------------------------------------------------------------
-- my_limits: the signed-in person's limits and where they stand
--
-- One row: the items held, today's new items (saved, imported or added with
-- a token, deleted ones included, on the UTC day), the two limits, and when
-- today's count starts again (the next UTC midnight). The two file columns
-- are filled by USE-101; until then they are null. It takes no argument and
-- reads only auth.uid(), so it cannot be pointed at another account. A
-- caller with no user gets no row. Owner's rights only to call
-- account_limits.
-- ---------------------------------------------------------------------------
create function public.my_limits()
returns table (
  items           bigint,
  items_max       integer,
  items_today     integer,
  items_per_day   integer,
  files_bytes     bigint,
  files_bytes_max bigint,
  resets_at       timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_day date := (pg_catalog.now() at time zone 'utc')::date;
begin
  if v_uid is null then
    return;
  end if;
  return query
    select (select count(*) from public.items i where i.user_id = v_uid),
           l.items_max,
           coalesce((select u.captures + u.imported from public.usage u where u.user_id = v_uid and u.day = v_day), 0),
           l.items_per_day,
           null::bigint,
           null::bigint,
           ((v_day + 1)::timestamp at time zone 'utc')
      from private.account_limits() l;
end;
$$;

-- The service role gets nothing: it has no auth.uid().
revoke execute on function public.my_limits() from public, anon, authenticated, service_role;
grant execute on function public.my_limits() to authenticated;
