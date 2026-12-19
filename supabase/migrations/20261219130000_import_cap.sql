-- A day's screenshot import leaves room for what the person saves later that
-- day (USE-189, decision 172, threats 205 and 108). Decided by the owner on
-- 19 December 2026: the room is a fifth of the day, and nothing of the
-- 500-item total is held back.
--
--   * import_cap: the count of the day's new items at which an import's saves
--     stop, four fifths of the day's limit (40 of 50)
--   * items_after_insert: refuses an imported image's save with TI005 once
--     the day's new items, every way of saving counted, pass the cap
--   * my_limits: carries the cap, for the import page's plan
--
-- No table, column, policy, column grant, lock or counter is added. The 50
-- and the 500 don't change, and are checked first.

-- ---------------------------------------------------------------------------
-- import_cap: the import cap, from the day's limit
--
-- An import's save is refused once the day's new items, however saved, reach
-- it. Four fifths of the day's limit, rounded down (40 of 50), as USE-56
-- gives imports four fifths of the app's AI money; the last fifth is kept for
-- other saves. Worked out from the day's limit, so the README's step changes
-- it with the 50 (24 of 30, 80 of 100). Not a setting of its own: that would
-- make the room a setting (out of scope), and one left behind when the day's
-- number is lowered could leave no room at all. A fixed room would be a
-- one-line change here. Counted in bigint so that no day's limit an integer
-- can hold overflows. Only the security-definer functions below, which have
-- the same owner, call it.
-- ---------------------------------------------------------------------------
create function private.import_cap(p_items_per_day integer)
returns integer
language sql
immutable
set search_path = ''
as $$
  select (greatest(p_items_per_day, 0)::bigint * 4 / 5)::integer
$$;
revoke all on function private.import_cap(integer) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- items_after_insert: the import cap
--
-- The function as in 20261209040000_item_limits.sql, the newest, with one
-- check added at the end of the limits block, after TI004: an imported
-- image's save (import_id set) is refused with TI005 when today's
-- `captures + imported`, this save included, is over the cap. DETAIL is the
-- cap: the account's own number, nothing from the row. The raise takes the
-- item, its job, its clean-up row and its usage count with it, as TI003 does.
--
-- Checked last, so a full day still answers TI003 and a full library TI004;
-- the cap's code is given only while cap < new items today <= the day's
-- limit and the library has room. Every other save keeps the whole day.
--
-- The cap counts every save of the day, not imports apart: counted apart,
-- saves made before an import could leave no room after it.
--
-- Read under the same lock and in the same statement as TI003, so imports
-- from two tabs or two devices at once, and imports mixed with other saves,
-- share one cap: each save counts after the account's other saves have
-- committed or rolled back. Another account's saves never wait on it.
--
-- Only the account's own session can mark a save as imported: import_id is
-- set only when an item is inserted, it names one of the account's own
-- imports, and capture_with_token never sets it. Marking or not marking a
-- save only moves it between two parts of the account's own day.
--
-- Bound as the day's limit is. Not bound: the service key's own inserts that
-- are not a token's save, and the database owner's; they are still counted.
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

    -- The import cap (USE-189): every save of the day counts towards it, and
    -- only an imported image's save is held to it.
    if new.import_id is not null and coalesce(v_today, 0) > private.import_cap(v_per_day) then
      raise exception 'import cap reached' using errcode = 'TI005', detail = private.import_cap(v_per_day)::text;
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
-- my_limits: the import cap too
--
-- As in 20261209070000_file_limit.sql, with import_cap after items_per_day:
-- the count of the day's new items at which an import's saves stop, which
-- the import page plans with. Dropped and made again, because its result
-- gains a column, which create or replace cannot do; nothing in the catalog
-- depends on it. A database without this migration sends no import_cap, and
-- the page then works as before. It still takes no argument, reads only
-- auth.uid() and gives a caller with no user no row. The grants are stated
-- again: a new function is executable by every API role until revoked.
-- ---------------------------------------------------------------------------
drop function public.my_limits();
create function public.my_limits()
returns table (
  items           bigint,
  items_max       integer,
  items_today     integer,
  items_per_day   integer,
  import_cap      integer,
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
           private.import_cap(l.items_per_day),
           private.folder_bytes(v_uid, null),
           l.files_bytes_max,
           ((v_day + 1)::timestamp at time zone 'utc')
      from private.account_limits() l;
end;
$$;

-- The service role gets nothing: it has no auth.uid().
revoke execute on function public.my_limits() from public, anon, authenticated, service_role;
grant execute on function public.my_limits() to authenticated;
