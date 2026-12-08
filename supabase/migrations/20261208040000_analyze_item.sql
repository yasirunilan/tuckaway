-- "Analyze this" on a single item that was not analyzed (USE-61, threat 188).
--
--   * analyze_item: for one of the caller's own items that is ready and marked
--     "don't analyze", clears the mark, sets the item pending and queues one
--     normal enrich job, in one transaction, under "Try again"'s limits
--
-- No table, column, policy or table grant changes. retry_item is not changed:
-- "Try again" keeps its own answers, and the two owner actions stay apart in
-- logs and on the page. This function copies retry_item's limits and its
-- per-item count; tests/db/analyze.test.ts holds the two equal.
--
-- Rollback: drop function public.analyze_item(uuid);

-- ---------------------------------------------------------------------------
-- analyze_item
--
-- Eight fixed words, and it never raises on its input:
--   queued           the item is pending, no longer "don't analyze", and one
--                    new job waits for it
--   already_pending  the item is waiting already; nothing was written
--   ready            the item is not marked "don't analyze" (already
--                    analyzed, as a stale tab may not know); nothing was written
--   failed           the item failed; "Try again" is its way back. Nothing
--                    was written
--   setting_on       "Don't analyze new items" is on: nothing is sent to an
--                    AI provider while it is. Nothing is written or counted
--   busy             a job of the item is still open: the setting stopped it
--                    while it ran, and the worker has not closed it yet
--   limit            the item's or the account's limit is reached. The limits
--                    and their counts are retry_item's, shared with it
--   not_found        no such item for the caller (or no caller)
--
-- Another account's item is `not_found` before anything else is read, so the
-- answer never reveals that account's setting or the item's state.
--
-- `busy` keeps an item from being stranded: a job the setting stopped while it
-- ran ends through the worker's path for "don't analyze" items, and if the
-- mark were cleared first that path would leave the item ready, with no
-- description, no mark and so no button. Under the item lock no other job can
-- be opened for the item, and the worker's end-of-job functions wait for the
-- item lock, so the check is exact.
--
-- Lock order: the account's lock (shared), then the item, then the caller's
-- usage row. The same as retry_item. No existing job row is locked.
-- ---------------------------------------------------------------------------
create function public.analyze_item(p_item_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- retry_item's limits, counted together with it.
  c_retries_per_item  constant integer := 3;   -- in any 24 hours
  c_account_per_day   constant integer := 50;
  c_attempts          constant integer := 3;
  v_uid     uuid := auth.uid();
  v_status  text;
  v_skip_ai boolean;
  v_retries integer;
  v_counted integer;
  -- "Today" is the UTC date, worked out from the clock, as in retry_item.
  v_day     date := (pg_catalog.now() at time zone 'utc')::date;
begin
  if v_uid is null or p_item_id is null then
    return 'not_found';
  end if;

  -- Before the item: an analyze either commits before the owner's sweep,
  -- which then stops the item again, or runs after it and reads the setting on.
  perform pg_catalog.pg_advisory_xact_lock_shared(private.skip_ai_lock_key(v_uid));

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
  elsif v_status = 'failed' then
    return 'failed';
  end if;

  if not v_skip_ai then
    return 'ready';
  end if;

  if exists (select 1 from public.user_settings s where s.user_id = v_uid and s.skip_ai_by_default) then
    return 'setting_on';
  end if;

  if exists (
    select 1
      from public.jobs j
     where j.item_id = p_item_id and j.user_id = v_uid
       and j.status in ('queued', 'running')
  ) then
    return 'busy';
  end if;

  -- retry_item's count, word for word, so "Try again" and "Analyze this"
  -- share it: the item's enrich jobs after its first one, in the last 24
  -- hours. The first is the item's first reading: the job its save queued,
  -- or, for an item saved "don't analyze", the job its first analyze queues.
  -- Either way it is left out by its place in the order (created_at, then
  -- id), never by its settings.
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

  -- One statement, so two calls at once cannot both take the last slot. The
  -- account's count is retry_item's own column: the two share 50 a day.
  insert into public.usage (user_id, day, retries)
  values (v_uid, v_day, 1)
  on conflict (user_id, day) do update
    set retries = public.usage.retries + 1
    where public.usage.retries < c_account_per_day;
  get diagnostics v_counted = row_count;
  if v_counted = 0 then
    return 'limit';
  end if;

  -- Normal priority for every kind, an imported image included: the owner
  -- asked for this item now. No conflict clause: the check above, under the
  -- item lock, leaves no open job, and if one were there anyway the whole
  -- call must fail rather than leave a pending item with no job.
  insert into public.jobs (user_id, item_id, kind, max_attempts, priority)
  values (v_uid, p_item_id, 'enrich', c_attempts, 0);

  update public.items i
     set skip_ai = false, status = 'pending'
   where i.id = p_item_id and i.user_id = v_uid;

  return 'queued';
end;
$$;

revoke execute on function public.analyze_item(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.analyze_item(uuid)
  to authenticated;
