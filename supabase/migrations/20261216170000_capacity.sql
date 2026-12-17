-- Sign-ups close by themselves before a free limit runs out (USE-108,
-- decision 140, threat 235).
--
--   * capacity: one row for the whole app. Three sizes, the billing cycle's
--     first day, and the latch that closes sign-ups. No account's data
--   * request_counts: the image kind's count for this billing cycle, on the
--     row the image route already writes, for the egress estimate
--   * capacity_cycle_start: the first day of the billing cycle a day is
--     counted in
--   * capacity_count_stored and its trigger on storage.objects: adds each
--     image's bytes to the cycle's count when it is stored, so deleting it
--     takes nothing off
--   * count_request_units: as before, and for the image kind it also adds to
--     the cycle's count
--   * check_capacity: the scheduled run's one call. Measures, stores, closes
--     sign-ups past the share, and answers four numbers. Service role only
--   * signups_closed_by_capacity: whether the latch is set
--   * reopen_signups: the owner's SQL Editor step that clears it
--   * sign_up_state and sign_up_claim (USE-106): `closed` while the latch is
--     set, for every address, and no first sign-in of a new account
--
-- Why a latch. Sign-ups reopen only when the owner reopens them (USE-108,
-- "Done when"). Egress starts again from 0 at each billing cycle, and
-- deleting accounts lowers the sizes, so a state worked out from the numbers
-- would reopen by itself. Nothing in the app clears closed_at.
--
-- Rule 1 exception (the owner's decision of 16 December 2026, USE-108,
-- question 1; docs/ARCHITECTURE.md, decision 140). `capacity` has no user_id
-- because it holds nothing of any account: three sizes of the whole project,
-- an estimate, a day of the month and the latch. Row-level security is on,
-- with no policy and no privilege for any API role or the service role.

-- ---------------------------------------------------------------------------
-- capacity: the one row
--
-- cycle_day is the day of the month Supabase's billing cycle starts on,
-- which the owner reads once on the Usage page and sets in the SQL Editor
-- (README, "Free-plan limits, and sign-ups that close by themselves"), 1 to
-- 31; a month without that day uses its last day, as Supabase does. The
-- sizes are what the last check measured; closed_at and closed_for are the
-- latch, set together and cleared together.
--
-- stored_cycle_start and stored_cycle_bytes are the bytes of every image
-- stored in the items bucket during that cycle, added when each is stored
-- (capacity_count_stored). The worker reads each image twice whether or not
-- it is deleted afterwards, so a deletion must not take its bytes off the
-- egress estimate (QA on PR #141: delete and save again, and the egress
-- went unseen). A whole-project number: no account's data.
-- ---------------------------------------------------------------------------
create table private.capacity (
  id            boolean primary key default true check (id),
  cycle_day     smallint not null default 1 check (cycle_day between 1 and 31),
  checked_at    timestamptz,
  db_bytes      bigint check (db_bytes >= 0),
  storage_bytes bigint check (storage_bytes >= 0),
  egress_bytes  bigint check (egress_bytes >= 0),
  closed_at     timestamptz,
  closed_for    text check (closed_for in ('database', 'storage', 'egress')),
  reopened_at   timestamptz,
  stored_cycle_start date,
  stored_cycle_bytes bigint check (stored_cycle_bytes >= 0),
  constraint capacity_latch_pair check ((closed_at is null) = (closed_for is null)),
  constraint capacity_stored_pair check ((stored_cycle_start is null) = (stored_cycle_bytes is null))
);

insert into private.capacity default values;

alter table private.capacity enable row level security;
revoke all on table private.capacity from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- request_counts: the image kind's count for the billing cycle
--
-- month_start is the first day of the cycle the count belongs to, and
-- month_units the image units counted in it (256 KiB each, rounded up, so the
-- bytes are over-counted, never under). Only the image kind's row carries
-- them. A row from an earlier cycle is not summed, and starts again at its
-- next request.
-- ---------------------------------------------------------------------------
alter table private.request_counts
  add column month_start date,
  add column month_units bigint check (month_units >= 0),
  add constraint request_counts_month_pair check ((month_start is null) = (month_units is null));

-- ---------------------------------------------------------------------------
-- capacity_cycle_start: the first day of the billing cycle that `p_today`
-- is counted in, for a cycle that starts on day `p_cycle_day` of each month
--
-- A month without that day (the 29th to 31st) starts its cycle on its last
-- day, as Supabase's billing does (its "Your monthly invoice" page, read 17
-- December 2026). The cycle day itself is counted in the cycle before:
-- Supabase starts a cycle at the time of day the organisation was made, so a
-- count that started again at 00:00 UTC on that day would drop up to a day of
-- egress Supabase still counts. Starting a day later only over-counts that
-- day. So the date returned is the cycle's first day, and the count turns
-- over at 00:00 UTC the day after it.
-- ---------------------------------------------------------------------------
create function private.capacity_cycle_start(p_today date, p_cycle_day smallint)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_counted date;
  v_month   date;
  v_start   date;
begin
  if p_today is null or p_cycle_day is null or p_cycle_day < 1 or p_cycle_day > 31 then
    raise exception 'capacity_cycle_start: invalid arguments' using errcode = '22023';
  end if;
  v_counted := p_today - 1;
  v_month := pg_catalog.date_trunc('month', v_counted)::date;
  v_start := v_month + (least(p_cycle_day::integer, extract(day from (v_month + interval '1 month' - interval '1 day'))::integer) - 1);
  if v_start > v_counted then
    v_month := (v_month - interval '1 month')::date;
    v_start := v_month + (least(p_cycle_day::integer, extract(day from (v_month + interval '1 month' - interval '1 day'))::integer) - 1);
  end if;
  return v_start;
end
$$;
revoke all on function private.capacity_cycle_start(date, smallint) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- capacity_count_stored: add an image's bytes to the cycle's count when it is
-- stored
--
-- After a row of the items bucket is inserted, or its size or bucket
-- changes, in storage's own transaction: a refused or failed upload rolls
-- the count back with its row, and storage's policy test, which inserts a
-- row and rolls it back, counts nothing. Only growth counts: a file whose
-- size shrinks, moves or is deleted takes nothing off, so the count for a
-- cycle only grows. storage writes a file with INSERT ... ON CONFLICT DO
-- UPDATE, so a file written over (the worker's clean copy, USE-58) runs the
-- update branch and adds only what it grew by.
--
-- The cycle comes from the stored cycle_day and the database's UTC date, as
-- for the image route's count: a later cycle starts the count again, an
-- earlier one (the owner moved cycle_day back) keeps adding. The row is
-- locked until storage's transaction ends, which is after the bytes are
-- stored, so two uploads wait for each other only that long. The account's
-- file lock (items_file_limit, before the row) is always taken first, and
-- check_capacity takes this row only after it has measured, so they never
-- wait in a circle.
-- ---------------------------------------------------------------------------
create function private.capacity_count_stored()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := (pg_catalog.now() at time zone 'utc')::date;
  v_added bigint;
begin
  v_added := private.object_bytes(new.metadata);
  if tg_op = 'UPDATE' and old.bucket_id = 'items' then
    v_added := v_added - private.object_bytes(old.metadata);
  end if;
  if v_added <= 0 then
    return null;
  end if;

  update private.capacity c set
    stored_cycle_bytes = case when c.stored_cycle_start is null
                                or c.stored_cycle_start < private.capacity_cycle_start(v_today, c.cycle_day)
                              then v_added
                              else least(c.stored_cycle_bytes, 9000000000000000) + v_added end,
    stored_cycle_start = greatest(coalesce(c.stored_cycle_start, private.capacity_cycle_start(v_today, c.cycle_day)),
                                  private.capacity_cycle_start(v_today, c.cycle_day))
   where c.id;
  return null;
end
$$;
revoke all on function private.capacity_count_stored() from public, anon, authenticated, service_role;

create trigger items_capacity_count
  after insert or update of metadata, bucket_id on storage.objects
  for each row
  when (new.bucket_id = 'items')
  execute function private.capacity_count_stored();

-- The images already stored this cycle, before this migration: as the live
-- sum counted them.
update private.capacity c set
  stored_cycle_start = private.capacity_cycle_start((pg_catalog.now() at time zone 'utc')::date, c.cycle_day),
  stored_cycle_bytes = (select coalesce(pg_catalog.sum(private.object_bytes(o.metadata)), 0)::bigint
                          from storage.objects o
                         where o.bucket_id = 'items'
                           and o.created_at >= (private.capacity_cycle_start((pg_catalog.now() at time zone 'utc')::date, c.cycle_day)::timestamp at time zone 'utc'))
 where c.id;

-- ---------------------------------------------------------------------------
-- count_request_units: as in 20261210090000_images_through_the_app.sql, and
-- for the image kind it also counts the units in the billing cycle
--
-- The cycle is the database's own: its UTC date and the cycle_day stored in
-- capacity, never anything the caller passes. A caller can only add 1 to 40
-- units, so a person calling take_image_request directly can raise their own
-- count, never lower or reset it. The capacity row is read without a lock,
-- so an image request never waits for check_capacity.
-- ---------------------------------------------------------------------------
create or replace function private.count_request_units(p_user_id uuid, p_kind text, p_per_minute integer, p_per_day integer, p_units integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now          timestamptz := pg_catalog.now();
  v_today        date := (pg_catalog.now() at time zone 'utc')::date;
  v_cycle        date;
  v_minute_start timestamptz;
  v_minute_count integer;
  v_day          date;
  v_day_count    integer;
  v_wait         integer := 0;
begin
  if p_user_id is null then
    raise exception 'count_request needs an account' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('search', 'export', 'item', 'capture', 'image') then
    raise exception 'unknown request kind' using errcode = '22023';
  end if;
  if p_per_minute is null or p_per_minute < 1 or p_per_minute > 9999999
     or p_per_day is null or p_per_day < 1 or p_per_day > 9999999 then
    raise exception 'request limits must be from 1 to 9999999' using errcode = '22023';
  end if;
  if p_units is null or p_units < 1 or p_units > 40 then
    raise exception 'units must be from 1 to 40' using errcode = '22023';
  end if;

  if p_kind = 'image' then
    select private.capacity_cycle_start(v_today, coalesce((select c.cycle_day from private.capacity c), 1::smallint)) into v_cycle;
  end if;

  insert into private.request_counts as c (user_id, kind, minute_start, minute_count, day, day_count, month_start, month_units)
  values (p_user_id, p_kind, v_now, p_units, v_today, p_units, v_cycle, case when v_cycle is null then null else p_units end)
  on conflict (user_id, kind) do update set
    minute_start = case when v_now >= c.minute_start + interval '1 minute' then v_now else c.minute_start end,
    minute_count = case when v_now >= c.minute_start + interval '1 minute' then p_units else least(c.minute_count, 2147483600) + p_units end,
    day          = greatest(c.day, v_today),
    day_count    = case when c.day < v_today then p_units else least(c.day_count, 2147483600) + p_units end,
    -- Only the image kind's cycle count moves. A cycle that is later than the
    -- row's starts it again; an earlier one (the owner moved cycle_day back)
    -- keeps adding, so nothing counted is lost.
    month_start  = case when v_cycle is null then c.month_start else greatest(coalesce(c.month_start, v_cycle), v_cycle) end,
    month_units  = case when v_cycle is null then c.month_units
                        when c.month_start is null or c.month_start < v_cycle then p_units
                        else least(c.month_units, 9000000000000000) + p_units end
  returning c.minute_start, c.minute_count, c.day, c.day_count
       into v_minute_start, v_minute_count, v_day, v_day_count;

  if v_minute_count > p_per_minute then
    v_wait := greatest(v_wait, pg_catalog.ceil(extract(epoch from (v_minute_start + interval '1 minute' - v_now)))::integer);
  end if;
  if v_day_count > p_per_day then
    v_wait := greatest(v_wait, pg_catalog.ceil(extract(epoch from (((v_day + 1)::timestamp at time zone 'utc') - v_now)))::integer);
  end if;
  if v_minute_count > p_per_minute or v_day_count > p_per_day then
    return greatest(v_wait, 1);
  end if;
  return 0;
end;
$$;

revoke all on function private.count_request_units(uuid, text, integer, integer, integer) from public, anon, authenticated, service_role;
-- verify_capture_token runs with the service role's rights and reaches this through count_request.
grant execute on function private.count_request_units(uuid, text, integer, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- check_capacity: measure, store, latch, and answer with numbers only
--
-- For the scheduled run only (src/lib/worker/capacity.ts), with the service
-- key: the one call made with it that is tied to no account (the owner's
-- decision of 16 December 2026, USE-108, question 2, as for ai_admit_job).
-- It reads whole-project totals and answers four numbers, never a row or an
-- id. The limits come from the app (src/lib/capacity/limits.ts), so a test
-- can cross the share with small numbers.
--
--   * database: every database's size that this role may connect to, as
--     Supabase's own measure sums them. The quota uses the cycle's daily
--     average, so the live size is the earlier signal
--   * storage: every file in every bucket, as storage recorded it
--   * egress, an estimate: the image units counted this cycle at 256 KiB
--     each, plus twice the bytes of the images stored this cycle (the worker
--     reads each one twice), all times (100 + p_other_percent) / 100 for
--     what the app cannot count, such as Data API replies and sign-in. The
--     images stored are the cycle's count (capacity_count_stored), which a
--     deletion never lowers, or the images of the cycle still in storage
--     when that is more: after the owner moves cycle_day to a later day the
--     count starts again, and the files still there are counted all the same
--
-- The first measure at or over p_share percent of its limit, in that order,
-- sets closed_at and closed_for, unless they are set already. Nothing here
-- clears them; reopen_signups does. The one row is locked for the update
-- only after the measures, so a stored image waits for the update alone.
-- ---------------------------------------------------------------------------
create function public.check_capacity(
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
  v_cycle_day smallint;
  v_cycle     date;
  v_db        bigint;
  v_storage   bigint;
  v_served    numeric;
  v_stored    numeric;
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

  select c.cycle_day into v_cycle_day from private.capacity c where c.id;
  if not found then
    raise exception 'check_capacity: no capacity row' using errcode = 'P0002';
  end if;
  v_cycle := private.capacity_cycle_start((pg_catalog.now() at time zone 'utc')::date, v_cycle_day);

  select coalesce(pg_catalog.sum(pg_catalog.pg_database_size(d.oid)), 0)::bigint into v_db
    from pg_catalog.pg_database d
   where pg_catalog.has_database_privilege(d.oid, 'CONNECT');

  select coalesce(pg_catalog.sum(private.object_bytes(o.metadata)), 0)::bigint into v_storage
    from storage.objects o;

  select coalesce(pg_catalog.sum(r.month_units), 0)::numeric * 262144 into v_served
    from private.request_counts r
   where r.kind = 'image' and r.month_start >= v_cycle;

  select coalesce(pg_catalog.sum(private.object_bytes(o.metadata)), 0)::numeric into v_stored
    from storage.objects o
   where o.bucket_id = 'items' and o.created_at >= (v_cycle::timestamp at time zone 'utc');

  select case when c.stored_cycle_start >= v_cycle then c.stored_cycle_bytes else 0 end::numeric into v_counted
    from private.capacity c where c.id for update;
  v_stored := greatest(v_stored, coalesce(v_counted, 0));

  v_egress := least(pg_catalog.ceil((v_served + 2 * v_stored) * (100 + p_other_percent) / 100), 9000000000000000000)::bigint;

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

revoke all on function public.check_capacity(integer, bigint, bigint, bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.check_capacity(integer, bigint, bigint, bigint, integer) to service_role;

-- ---------------------------------------------------------------------------
-- signups_closed_by_capacity: whether the latch is set
--
-- For sign_up_state and sign_up_claim, which run with the owner's rights. No
-- role is granted it. A plain read, so a sign-up never waits for
-- check_capacity's lock.
-- ---------------------------------------------------------------------------
create function private.signups_closed_by_capacity()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.capacity c where c.closed_at is not null)
$$;
revoke all on function private.signups_closed_by_capacity() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- reopen_signups: clear the latch, from the SQL Editor
--
-- The owner's step (README, "Free-plan limits, and sign-ups that close by
-- themselves"), the same kind of step as stop_account. Caller's rights, and
-- no API role or the service role may call it, so only the database owner
-- can. If a measure is still over the share, the next scheduled run closes
-- sign-ups again.
-- ---------------------------------------------------------------------------
create function private.reopen_signups()
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update private.capacity c
     set closed_at = null, closed_for = null, reopened_at = pg_catalog.now()
   where c.id;
end
$$;
revoke all on function private.reopen_signups() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- sign_up_state: as in 20261216100000_sign_ups.sql, and `closed` while the
-- latch is set
--
-- One closed state with two causes, the owner's cap of 0 and this latch, and
-- one answer for both and for every address (threat 37). The create-account
-- step already shows the closed view for `closed` (USE-106). The latch is a
-- branch of its own, after the cap of 0 and before `full`, so later reasons
-- (USE-104's) can follow `full` unchanged.
-- ---------------------------------------------------------------------------
create or replace function public.sign_up_state()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_max integer;
begin
  select l.accounts_max into v_max from private.account_limits() l;
  if v_max is null or v_max <= 0 then
    return 'closed';
  end if;
  -- USE-108: closed by the latch, with the same word as the owner's cap of 0.
  if private.signups_closed_by_capacity() then
    return 'closed';
  end if;
  if private.counted_accounts() >= v_max then
    return 'full';
  end if;
  return 'open';
end
$$;
revoke all on function public.sign_up_state() from public, anon, authenticated, service_role;
grant execute on function public.sign_up_state() to anon;

-- ---------------------------------------------------------------------------
-- sign_up_claim: as in 20261216100000_sign_ups.sql, and refused while the
-- latch is set
--
-- A sign-up made before the latch closed takes no place until its first
-- sign-in, so that sign-in is refused too, as at a cap of 0. Accounts that
-- signed in before, and accounts with no marker (`pnpm owner:create`), are
-- never refused here: the trigger's `when` is unchanged.
-- ---------------------------------------------------------------------------
create or replace function private.sign_up_claim()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('tuckaway.sign_up_claim', 0));
  select l.accounts_max into v_max from private.account_limits() l;
  if v_max is null or v_max <= 0 or private.signups_closed_by_capacity() or private.counted_accounts() >= v_max then
    raise exception 'no room for a new account' using errcode = 'TA001';
  end if;
  return new;
end
$$;
revoke all on function private.sign_up_claim() from public, anon, authenticated, service_role;
