-- Retry a failed item (USE-33).
--
--   * usage.retries counts the retries an account asked for today
--   * retry_item: the signed-in owner asks for one failed item to be read again
--
-- Signed-in users have no privilege on jobs and cannot write items.status, and
-- must not get either (threat 10): they could then forge job state. So retry
-- is one function that runs with its owner's rights (security definer). Its
-- own filters are the only barrier inside it: every statement carries
-- user_id = auth.uid(), and it takes an item id and nothing else.

-- ---------------------------------------------------------------------------
-- usage.retries: retries asked for today. Read through the existing select
-- grant and row policy; signed-in users still cannot write to this table.
-- ---------------------------------------------------------------------------
alter table public.usage add column retries integer not null default 0;

-- ---------------------------------------------------------------------------
-- retry_item
--
-- Returns one of six fixed words and never raises on its input:
--   queued           a new job was queued and the item is pending again
--   already_pending  the item is waiting already; nothing was written
--   ready            the item is ready; nothing was written
--   not_retryable    "don't analyze", or a failure that cannot change
--   limit            the item's or the account's retry limit is reached
--   not_found        no such item for the caller (or no caller)
--
-- The limits (the owner's decision of 5 December 2026) are constants here and
-- never parameters, because the caller is the user:
--   * 3 retries of one item in any 24 hours: at most 3 enrich jobs created
--     for the item in the last 24 hours, not counting the item's first job
--     (the one its save queued), however recent that is;
--   * 50 retries per account per day (UTC);
--   * 3 attempts for a retried job (waits of about 30 s and 2 min).
--
-- Lock order: the item, then the caller's usage row. An existing job row is
-- never locked. complete_enrich_job and fail_job take item, job, usage; the
-- capture trigger item, job, usage; deleting an item takes the item, then its
-- jobs. This function waits only on the item and on the caller's usage row,
-- and whoever holds a usage row waits for nothing else, so no cycle can form.
--
-- A new job row is written, not the failed one reset. The failed job stays as
-- history, and the per-item limit counts that history. The new job is due now
-- and has no claimed_at, so the account's "last served" time, which comes
-- from its other jobs, does not change: a retry does not move the account
-- ahead of others in claim_jobs.
-- ---------------------------------------------------------------------------
create function public.retry_item(p_item_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_retries_per_item  constant integer := 3;   -- in any 24 hours
  c_account_per_day   constant integer := 50;
  c_attempts          constant integer := 3;
  -- Failures that depend only on the stored file or the stored address,
  -- which the owner cannot change: trying again gives the same answer.
  -- blocked_address is not here: it depends on DNS, which can change.
  c_permanent constant text[] := array[
    'file_missing', 'file_too_large', 'not_an_image', 'too_many_pixels',
    'file_outside_folder', 'missing_file', 'missing_url', 'invalid_url',
    'scheme_not_allowed', 'credentials_not_allowed', 'port_not_allowed'
  ];
  v_uid     uuid := auth.uid();
  v_status  text;
  v_skip_ai boolean;
  v_error   text;
  v_retries integer;
  v_counted integer;
  -- "Today" is the UTC date, worked out from the clock. current_date would
  -- follow the session's time zone, which a caller of the database API can
  -- set, and so reach a fresh row of the day before or after.
  v_day     date := (pg_catalog.now() at time zone 'utc')::date;
begin
  if v_uid is null or p_item_id is null then
    return 'not_found';
  end if;

  -- Another account's item does not pass the filter, so it is never locked
  -- or read, and gives the same answer as an id that never existed.
  select i.status, i.skip_ai into v_status, v_skip_ai
    from public.items i
   where i.id = p_item_id and i.user_id = v_uid
     for update;
  if not found then
    return 'not_found';
  end if;

  if v_status = 'pending' then
    return 'already_pending';
  elsif v_status = 'ready' then
    return 'ready';
  end if;

  if v_skip_ai then
    return 'not_retryable';
  end if;

  select j.last_error into v_error
    from public.jobs j
   where j.item_id = p_item_id and j.user_id = v_uid and j.kind = 'enrich'
   order by j.created_at desc, j.id desc
   limit 1;
  if v_error = any (c_permanent) then
    return 'not_retryable';
  end if;

  -- Retries are the item's enrich jobs after its first one, the job its save
  -- queued. The first is left out by its place in the order (created_at,
  -- then id), never by its settings, so an item saved long ago and one saved
  -- a minute ago get the same 3 retries in any 24 hours.
  select count(*) into v_retries
    from public.jobs j
   where j.item_id = p_item_id and j.user_id = v_uid and j.kind = 'enrich'
     and j.created_at > pg_catalog.now() - interval '24 hours'
     and (j.created_at, j.id) > (
           select f.created_at, f.id
             from public.jobs f
            where f.item_id = p_item_id and f.user_id = v_uid and f.kind = 'enrich'
            order by f.created_at, f.id
            limit 1);
  if v_retries >= c_retries_per_item then
    return 'limit';
  end if;

  -- One statement, so two retries at once cannot both take the last slot.
  insert into public.usage (user_id, day, retries)
  values (v_uid, v_day, 1)
  on conflict (user_id, day) do update
    set retries = public.usage.retries + 1
    where public.usage.retries < c_account_per_day;
  get diagnostics v_counted = row_count;
  if v_counted = 0 then
    return 'limit';
  end if;

  -- The conflict clause only keeps this from raising if an open job exists
  -- against the rules; a failed item has none.
  insert into public.jobs (user_id, item_id, kind, max_attempts)
  values (v_uid, p_item_id, 'enrich', c_attempts)
  on conflict (item_id, kind) where status in ('queued', 'running') do nothing;

  update public.items i
     set status = 'pending'
   where i.id = p_item_id and i.user_id = v_uid;

  return 'queued';
end;
$$;

-- The explicit revoke from public is required (see the queue migration).
-- The service role gets nothing: it has no auth.uid(), and retry is never
-- run with the service key.
revoke execute on function public.retry_item(uuid)
  from public, anon, authenticated, service_role;

grant execute on function public.retry_item(uuid)
  to authenticated;
