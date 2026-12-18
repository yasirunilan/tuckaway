-- Each account's image allowance for its billing cycle (USE-166, decision
-- 145, threat 240).
--
-- Within the daily caps one account could cause about 1.1 GB of egress a
-- day, so it could close sign-ups in about 3 days and use up the free plan's
-- egress in about 5 (threat 235). Each account now has its own share: what
-- USE-108 already counts, kept per account on the account's image row of
-- private.request_counts, against one number for every account.
--
--   * capacity.account_budget_mb: the owner's number, 300 by default,
--     changed with one SQL line (README, "Each account's image allowance")
--   * request_counts.month_read_bytes: the worker's file reads for the
--     account in the cycle, beside month_units, the image route's units
--   * request_counts.sent_day, sent_day_units: the ceiling on the units
--     counted into month_units per account and UTC day
--   * capacity_turnover_after: the moment the counts next start again
--   * data_budget_used, data_budget_reached: what the account has counted
--     this cycle, and whether it is at its allowance
--   * count_image_sent: the units of a reply that carried a file
--   * count_request_units: the image kind now counts the rate only
--   * count_file_read: also counts the read on the account's own row
--   * take_image_units: the image route's count since USE-166
--   * take_image_request: kept for the app before USE-166
--   * file_read_budget: the worker's question before it reads a file
--   * data_budget_for_me: the signed-in account's own figures
--   * finish_image_cleanup: a clean-up held at the allowance waits for the
--     next UTC day with its attempt given back
--
-- What counts (the owner's decisions of 17 December 2026, USE-166):
--   * the image route's units of a reply that carried a file (a 304, a 404
--     and a refusal count in the rate limit only), at most 400 a UTC day;
--   * every byte the worker reads from storage for the account: describing,
--     the clean copy, retries, "Analyze this".
-- Nothing lowers the count within a cycle: no delete touches it. Only a new
-- cycle starts it again.
--
-- Where it is refused: before any byte leaves storage. The image route's
-- first count, made with the caller's session, refuses an account at its
-- allowance, so the service-key read never runs; the worker asks
-- file_read_budget before its download.
--
-- Rule 1: no new table. The image row is already "this account, this
-- cycle": user_id not null, a cascade from auth.users, row-level security
-- with no policy and no privilege for any API role or the service role.
-- capacity gains one whole-project number and stays decision 140's exception.
--
-- The app before USE-166 keeps working on this schema, so the owner pushes
-- this migration first, from the pull request's branch (README, the USE-166
-- upgrade note): take_image_request and count_file_read keep their
-- signatures and their grants, and the old route then refuses an account at
-- its allowance with its own "today's limit" words.

-- ---------------------------------------------------------------------------
-- capacity.account_budget_mb: the owner's number
--
-- In decimal MB, so 300 is 300,000,000 bytes, counted the way USE-108
-- counts. 5000 is the whole free plan, which in practice means "off".
-- ---------------------------------------------------------------------------
alter table private.capacity
  add column account_budget_mb integer not null default 300
    check (account_budget_mb between 10 and 5000);

-- ---------------------------------------------------------------------------
-- request_counts: the account's reads, and the day's ceiling on sent units
--
-- month_read_bytes is set and cleared with month_start and month_units, on
-- the image kind's row only. sent_day and sent_day_units are the units
-- counted into month_units on that UTC day: since USE-166 month_units no
-- longer follows the rate count, so this keeps USE-108's bound on a direct
-- caller, at most capacity_image_units_per_day() a day.
-- ---------------------------------------------------------------------------
alter table private.request_counts
  add column month_read_bytes bigint check (month_read_bytes >= 0),
  add column sent_day date,
  add column sent_day_units integer check (sent_day_units >= 0);

update private.request_counts set month_read_bytes = 0 where month_start is not null;
-- Today's admitted units are taken as sent: the ceiling may bind early on
-- the day of the push, never late.
update private.request_counts
   set sent_day = day, sent_day_units = least(day_count, private.capacity_image_units_per_day())
 where kind = 'image' and day = (pg_catalog.now() at time zone 'utc')::date;

alter table private.request_counts
  add constraint request_counts_read_pair check ((month_start is null) = (month_read_bytes is null)),
  add constraint request_counts_sent_pair check ((sent_day is null) = (sent_day_units is null));

-- ---------------------------------------------------------------------------
-- capacity_turnover_after: the moment the counts next start again
--
-- 00:00 UTC on the day after the next cycle's first day, which is when
-- capacity_cycle_start next changes (a cycle's first day is counted in the
-- cycle before it). The next first day is the same day of the following
-- month, held to that month's last day, as capacity_cycle_start holds it.
-- It is worked out from the month, never by adding a month to a date: the
-- 28th of February plus a month is the 28th of March, not the 31st.
--
-- capacity_cycle_start, not capacity_count_start: counting_from only delays
-- the first cycle's start, never its end. The one-argument form reads the
-- stored cycle_day without a lock, so a screen never waits for
-- check_capacity; it is null only if the capacity row is missing.
-- ---------------------------------------------------------------------------
create function private.capacity_turnover_after(p_today date, p_cycle_day smallint)
returns timestamptz
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_start date;
  v_month date;
  v_next  date;
begin
  v_start := private.capacity_cycle_start(p_today, p_cycle_day);
  v_month := (pg_catalog.date_trunc('month', v_start) + interval '1 month')::date;
  v_next := v_month + (least(p_cycle_day::integer, extract(day from (v_month + interval '1 month' - interval '1 day'))::integer) - 1);
  return (v_next + 1)::timestamp at time zone 'utc';
end
$$;
revoke all on function private.capacity_turnover_after(date, smallint) from public, anon, authenticated, service_role;

create function private.capacity_turnover_after(p_today date)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select private.capacity_turnover_after(p_today, c.cycle_day)
    from private.capacity c where c.id
$$;
revoke all on function private.capacity_turnover_after(date) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- data_budget_used: the bytes counted for `p_user_id` in the cycle that
-- starts on `p_cycle`
--
-- month_units at 256 KiB each, plus month_read_bytes, from the image row;
-- 0 when there is no row or its count is from an earlier cycle. Made in
-- numeric and held at 9e15, so it never overflows. Read without a lock.
-- The 1.25 factor of the shared estimate is not applied: the allowance is
-- compared with what was counted.
-- ---------------------------------------------------------------------------
create function private.data_budget_used(p_user_id uuid, p_cycle date)
returns bigint
language sql
stable
set search_path = ''
as $$
  select coalesce((
    select least(r.month_units::numeric * 262144 + coalesce(r.month_read_bytes, 0), 9000000000000000)::bigint
      from private.request_counts r
     where r.user_id = p_user_id and r.kind = 'image' and r.month_start >= p_cycle
  ), 0)
$$;
revoke all on function private.data_budget_used(uuid, date) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- data_budget_reached: null while `p_user_id` may read; otherwise the moment
-- its counts start again
--
-- Reads capacity without a lock, so it never waits for check_capacity. With
-- no capacity row it answers null: it fails open, as count_request_units
-- does, and the shared estimate's latch is the backstop.
-- ---------------------------------------------------------------------------
create function private.data_budget_reached(p_user_id uuid)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
declare
  v_today  date := (pg_catalog.now() at time zone 'utc')::date;
  v_budget integer;
  v_day    smallint;
  v_cycle  date;
begin
  select c.account_budget_mb, c.cycle_day into v_budget, v_day from private.capacity c where c.id;
  if not found then
    return null;
  end if;
  v_cycle := private.capacity_count_start(v_today);
  if private.data_budget_used(p_user_id, v_cycle)::numeric >= v_budget::numeric * 1000000 then
    return private.capacity_turnover_after(v_today, v_day);
  end if;
  return null;
end
$$;
revoke all on function private.data_budget_reached(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- count_image_sent: count `p_units` units of a reply that carried a file
--
-- At most capacity_image_units_per_day() of one account's units are counted
-- into month_units in a UTC day, so a signed-in person who calls
-- take_image_units straight adds at most what the route itself could. A
-- later cycle starts month_units and month_read_bytes again together; an
-- earlier one (the owner moved cycle_day back) keeps adding, so nothing
-- counted is lost. Makes the image row if there is none, and locks it.
-- ---------------------------------------------------------------------------
create function private.count_image_sent(p_user_id uuid, p_units integer)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_today    date := (pg_catalog.now() at time zone 'utc')::date;
  v_cycle    date;
  v_sent_day date;
  v_sent     integer;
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

  select r.sent_day, r.sent_day_units into v_sent_day, v_sent
    from private.request_counts r
   where r.user_id = p_user_id and r.kind = 'image'
     for update;
  if not found then
    return;
  end if;

  v_counted := greatest(0, least(p_units, private.capacity_image_units_per_day() - (case when v_sent_day = v_today then v_sent else 0 end)));

  update private.request_counts c set
    sent_day         = v_today,
    sent_day_units   = (case when c.sent_day = v_today then c.sent_day_units else 0 end) + v_counted,
    month_start      = greatest(coalesce(c.month_start, v_cycle), v_cycle),
    month_units      = case when c.month_start is null or c.month_start < v_cycle then v_counted
                            else least(c.month_units, 9000000000000000) + v_counted end,
    month_read_bytes = case when c.month_start is null or c.month_start < v_cycle then 0
                            else c.month_read_bytes end
   where c.user_id = p_user_id and c.kind = 'image';
end
$$;
revoke all on function private.count_image_sent(uuid, integer) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- count_request_units: as in 20261216170000_capacity.sql, but the image kind
-- counts the rate only
--
-- Since USE-166 the cycle's count of the image kind is the units of replies
-- that carried a file (count_image_sent), so a 304 or a refusal counts in
-- the rate and nowhere else. A new image row starts its cycle's counts at 0.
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
    v_cycle := coalesce(private.capacity_count_start(v_today), private.capacity_cycle_start(v_today, 1::smallint));
  end if;

  insert into private.request_counts as c (user_id, kind, minute_start, minute_count, day, day_count, month_start, month_units, month_read_bytes)
  values (p_user_id, p_kind, v_now, p_units, v_today, p_units, v_cycle,
          case when v_cycle is null then null else 0 end,
          case when v_cycle is null then null else 0 end)
  on conflict (user_id, kind) do update set
    minute_start = case when v_now >= c.minute_start + interval '1 minute' then v_now else c.minute_start end,
    minute_count = case when v_now >= c.minute_start + interval '1 minute' then p_units else least(c.minute_count, 2147483600) + p_units end,
    day          = greatest(c.day, v_today),
    day_count    = case when c.day < v_today then p_units else least(c.day_count, 2147483600) + p_units end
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
-- count_file_read: as in 20261216170000_capacity.sql, and the read counts on
-- the account's own row too
--
-- Lock order: the account's request_counts row first, then the capacity
-- row, the order an account's deletion takes them (the row's delete, then
-- capacity_keep_departed). The other order can deadlock with a deletion.
--
-- The account's part is written only while the account exists: a read for
-- an account deleted meanwhile still counts in the shared row and raises
-- nothing. The exists check covers the usual case, and the handler covers a
-- deletion that commits between the check and the insert. A row this makes
-- has rate counts of 0, so the person's image limit does not move.
-- ---------------------------------------------------------------------------
create or replace function public.count_file_read(p_user_id uuid, p_bytes integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := (pg_catalog.now() at time zone 'utc')::date;
  v_cycle date;
begin
  if p_user_id is null then
    raise exception 'count_file_read needs an account' using errcode = '42501';
  end if;
  if p_bytes is null or p_bytes < 0 or p_bytes > 16777216 then
    raise exception 'bytes must be from 0 to 16777216' using errcode = '22023';
  end if;
  if p_bytes = 0 then
    return;
  end if;

  v_cycle := coalesce(private.capacity_count_start(v_today), private.capacity_cycle_start(v_today, 1::smallint));
  begin
    insert into private.request_counts as c (user_id, kind, minute_start, minute_count, day, day_count, month_start, month_units, month_read_bytes)
    select p_user_id, 'image', pg_catalog.now(), 0, v_today, 0, v_cycle, 0, p_bytes
     where exists (select 1 from auth.users u where u.id = p_user_id)
    on conflict (user_id, kind) do update set
      month_start      = greatest(coalesce(c.month_start, v_cycle), v_cycle),
      month_units      = case when c.month_start is null or c.month_start < v_cycle then 0 else c.month_units end,
      month_read_bytes = case when c.month_start is null or c.month_start < v_cycle then p_bytes
                              else least(c.month_read_bytes::numeric + p_bytes, 9000000000000000)::bigint end;
  exception when foreign_key_violation then
    null;
  end;

  perform private.capacity_add_counted(p_bytes, null);
end
$$;
revoke all on function public.count_file_read(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.count_file_read(uuid, integer) to service_role;

-- ---------------------------------------------------------------------------
-- take_image_units: the image route's count (USE-166)
--
-- For auth.uid() only. `p_units` are the rate's units; `p_sent_units` are
-- the units of a reply that carries a file. In this order:
--   1. the rate, which counts even when the call is refused later;
--   2. the sent units, even when step 1 refused: the route asks for them
--      once the file has started to leave storage;
--   3. a refusal for the rate;
--   4. only for a call with no sent units, the route's first: a refusal at
--      the allowance, with the moment it starts again;
--   5. otherwise allowed.
-- A signed-in person who calls it straight can only add to their own
-- counts, and at most capacity_image_units_per_day() sent units a day.
-- ---------------------------------------------------------------------------
create function public.take_image_units(
  p_units integer,
  p_sent_units integer,
  p_per_minute integer,
  p_per_day integer,
  out allowed boolean,
  out retry_after_seconds integer,
  out budget_resets_at timestamptz
)
returns record
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_wait    integer := 0;
  v_reached timestamptz;
begin
  if v_user is null then
    raise exception 'take_image_units needs a signed-in account' using errcode = '42501';
  end if;
  if p_units is null or p_units < 0 or p_units > 40
     or p_sent_units is null or p_sent_units < 0 or p_sent_units > 40
     or (p_units = 0 and p_sent_units = 0) then
    raise exception 'units must be from 0 to 40, and not both 0' using errcode = '22023';
  end if;
  if p_per_minute is null or p_per_minute < 1 or p_per_minute > 9999999
     or p_per_day is null or p_per_day < 1 or p_per_day > 9999999 then
    raise exception 'request limits must be from 1 to 9999999' using errcode = '22023';
  end if;

  if p_units >= 1 then
    v_wait := private.count_request_units(v_user, 'image', p_per_minute, p_per_day, p_units);
  end if;
  if p_sent_units >= 1 then
    perform private.count_image_sent(v_user, p_sent_units);
  end if;

  if v_wait > 0 then
    allowed := false;
    retry_after_seconds := v_wait;
    return;
  end if;

  if p_sent_units = 0 then
    v_reached := private.data_budget_reached(v_user);
    if v_reached is not null then
      allowed := false;
      retry_after_seconds := greatest(1, pg_catalog.ceil(extract(epoch from (v_reached - pg_catalog.now())))::integer);
      budget_resets_at := v_reached;
      return;
    end if;
  end if;

  allowed := true;
  retry_after_seconds := 0;
end;
$$;

revoke all on function public.take_image_units(integer, integer, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.take_image_units(integer, integer, integer, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- take_image_request: for the app before USE-166; drop in a later migration
--
-- Same signature, outs and grant as in 20261210090000_images_through_the_app.sql,
-- so the app on main keeps working once this is pushed and before the new
-- app is deployed. The rate first; then a refusal at the allowance, with
-- the wait until it starts again; then every admitted unit counted as sent,
-- which is what the old route's count meant.
-- ---------------------------------------------------------------------------
create or replace function public.take_image_request(
  p_units integer,
  p_per_minute integer,
  p_per_day integer,
  out allowed boolean,
  out retry_after_seconds integer
)
returns record
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_reached timestamptz;
begin
  if v_user is null then
    raise exception 'take_image_request needs a signed-in account' using errcode = '42501';
  end if;
  if p_units is null or p_units < 1 or p_units > 40 then
    raise exception 'units must be from 1 to 40' using errcode = '22023';
  end if;
  retry_after_seconds := private.count_request_units(v_user, 'image', p_per_minute, p_per_day, p_units);
  if retry_after_seconds > 0 then
    allowed := false;
    return;
  end if;
  v_reached := private.data_budget_reached(v_user);
  if v_reached is not null then
    allowed := false;
    retry_after_seconds := greatest(1, pg_catalog.ceil(extract(epoch from (v_reached - pg_catalog.now())))::integer);
    return;
  end if;
  perform private.count_image_sent(v_user, p_units);
  allowed := true;
end;
$$;

revoke all on function public.take_image_request(integer, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.take_image_request(integer, integer, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- file_read_budget: the worker's question before it reads a file
--
-- Null while the account may read; otherwise the moment its counts start
-- again. Asked by readFile (src/lib/worker/queue.ts) with the read's own
-- user, before its download (CLAUDE.md rule 2: worker code, one account a
-- call). Service role only: no API role can learn another account's state.
-- ---------------------------------------------------------------------------
create function public.file_read_budget(p_user_id uuid)
returns timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_user_id is null then
    raise exception 'file_read_budget needs an account' using errcode = '42501';
  end if;
  return private.data_budget_reached(p_user_id);
end
$$;
revoke all on function public.file_read_budget(uuid) from public, anon, authenticated, service_role;
grant execute on function public.file_read_budget(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- data_budget_for_me: the signed-in account's own allowance
--
-- No argument: it answers for auth.uid() only, as ai_budget_for_me does.
-- Never another account's figure or the app's total. `resets_at` is always
-- the next turnover. No row when the capacity row is missing; the screens
-- then show nothing about the allowance.
-- ---------------------------------------------------------------------------
create function public.data_budget_for_me()
returns table (used_bytes bigint, budget_bytes bigint, resets_at timestamptz, reached boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user   uuid := auth.uid();
  v_today  date := (pg_catalog.now() at time zone 'utc')::date;
  v_budget integer;
  v_day    smallint;
begin
  if v_user is null then
    raise exception 'data_budget_for_me needs a signed-in account' using errcode = '42501';
  end if;
  select c.account_budget_mb, c.cycle_day into v_budget, v_day from private.capacity c where c.id;
  if not found then
    return;
  end if;
  used_bytes := private.data_budget_used(v_user, private.capacity_count_start(v_today));
  budget_bytes := v_budget::bigint * 1000000;
  resets_at := private.capacity_turnover_after(v_today, v_day);
  reached := used_bytes >= budget_bytes;
  return next;
end
$$;
revoke all on function public.data_budget_for_me() from public, anon, authenticated, service_role;
grant execute on function public.data_budget_for_me() to authenticated;

-- ---------------------------------------------------------------------------
-- finish_image_cleanup: as in 20261207040000_image_cleanups.sql, with one
-- branch for a clean-up held at its account's allowance
--
-- `data_budget`: the worker read nothing (file_read_budget answered first),
-- so the clean-up goes back in the queue until the next 00:00 UTC with the
-- attempt its claim counted given back, as a description held at the
-- allowance does. Checked once a UTC day, so a raised allowance reaches it
-- the next day. The item, user and lock checks are as before.
-- ---------------------------------------------------------------------------
create or replace function public.finish_image_cleanup(
  p_item_id    uuid,
  p_user_id    uuid,
  p_lock_token uuid,
  p_file_path  text,
  p_error_code text,
  p_retryable  boolean
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_row  public.image_cleanups%rowtype;
  v_wait interval;
begin
  if p_item_id is null or p_user_id is null then
    return 'stale';
  end if;

  perform 1
     from public.items i
    where i.id = p_item_id and i.user_id = p_user_id
      for update;
  if not found then
    -- Only this owner's own deleted id counts, so a call naming another
    -- account's deleted item is stale. An item of theirs that still names
    -- the path keeps its file.
    if private.item_id_deleted(p_user_id, p_item_id)
       and not exists (select 1 from public.items i where i.user_id = p_user_id and i.file_path = p_file_path) then
      return 'gone';
    end if;
    return 'stale';
  end if;

  select * into v_row
    from public.image_cleanups c
   where c.item_id = p_item_id and c.user_id = p_user_id
     for update;
  if not found
     or v_row.status <> 'running'
     or v_row.lock_token is distinct from p_lock_token then
    return 'stale';
  end if;

  if p_error_code is null then
    update public.image_cleanups c
       set status = 'done', locked_at = null, lock_token = null, last_error = null
     where c.item_id = p_item_id and c.user_id = p_user_id;
    return 'done';
  end if;

  -- USE-166: held at the account's allowance until the next UTC day.
  if p_error_code = 'data_budget' then
    update public.image_cleanups c
       set status = 'queued',
           run_after = ((pg_catalog.now() at time zone 'utc')::date + 1)::timestamp at time zone 'utc',
           attempts = greatest(c.attempts - 1, 0),
           locked_at = null, lock_token = null, last_error = 'data_budget'
     where c.item_id = p_item_id and c.user_id = p_user_id;
    return 'retry';
  end if;

  if coalesce(p_retryable, false) and v_row.attempts < v_row.max_attempts then
    -- As fail_job: the random factor stops clean-ups that failed together
    -- from retrying together.
    v_wait := least(interval '30 seconds' * pg_catalog.power(4, v_row.attempts - 1), interval '1 hour')
              * (0.8 + pg_catalog.random() * 0.4);
    update public.image_cleanups c
       set status = 'queued', run_after = pg_catalog.now() + v_wait,
           locked_at = null, lock_token = null, last_error = p_error_code
     where c.item_id = p_item_id and c.user_id = p_user_id;
    return 'retry';
  end if;

  update public.image_cleanups c
     set status = 'failed', locked_at = null, lock_token = null, last_error = p_error_code
   where c.item_id = p_item_id and c.user_id = p_user_id;
  return 'failed';
end;
$$;

revoke execute on function public.finish_image_cleanup(uuid, uuid, uuid, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.finish_image_cleanup(uuid, uuid, uuid, text, text, boolean)
  to service_role;

-- ---------------------------------------------------------------------------
-- The seed: the worker has already read each image stored this cycle twice,
-- to describe it and for its clean copy. Counted on each account's own row,
-- as USE-108 counted them in the shared row, so the per-account count starts
-- at the push with what the cycle has already cost. Files deleted before
-- the push are not counted until the turnover. Only accounts that exist and
-- have such a file get a row; an account with none gets nothing.
-- ---------------------------------------------------------------------------
insert into private.request_counts as c (user_id, kind, minute_start, minute_count, day, day_count, month_start, month_units, month_read_bytes)
select u.id, 'image', pg_catalog.now(), 0, (pg_catalog.now() at time zone 'utc')::date, 0,
       private.capacity_count_start((pg_catalog.now() at time zone 'utc')::date), 0, s.bytes
  from (
    select (storage.foldername(o.name))[1] as folder,
           least(2 * coalesce(pg_catalog.sum(private.object_bytes(o.metadata)), 0)::numeric, 9000000000000000)::bigint as bytes
      from storage.objects o, private.capacity k
     where k.id
       and o.bucket_id = 'items'
       and o.created_at >= (private.capacity_cycle_start((pg_catalog.now() at time zone 'utc')::date, k.cycle_day)::timestamp at time zone 'utc')
     group by 1
  ) s
  join auth.users u on u.id::text = s.folder
 where s.bytes > 0
on conflict (user_id, kind) do update set
  month_start      = greatest(coalesce(c.month_start, excluded.month_start), excluded.month_start),
  month_units      = case when c.month_start is null or c.month_start < excluded.month_start then 0 else c.month_units end,
  month_read_bytes = excluded.month_read_bytes;
