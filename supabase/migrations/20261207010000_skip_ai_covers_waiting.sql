-- Turning "Don't analyze new items" on also stops items still waiting (USE-54,
-- threats 103 and 125 to 127).
--
--   * skip_ai_lock_key: one advisory lock key per account
--   * user_settings_after_write: turning the setting on marks the owner's
--     waiting items "don't analyze" and ready, closes their queued jobs, and
--     turns the owner's batches that still analyze to "don't analyze", in
--     the same transaction as the change
--   * items_before_insert, imports_before_insert: take the account's lock,
--     shared, first
--   * retry_item: takes the account's lock, shared, first, and refuses while
--     the setting is on (`setting_on`)
--   * fail_job, release_job: a job whose item is "don't analyze" by now ends
--     `done` and its item ready, never queued again or failed
--   * claim_jobs: the same for a job whose lock expired
--
-- No table, column, policy or grant changes. Every function is replaced
-- from its newest version on main, named at each one.

-- ---------------------------------------------------------------------------
-- skip_ai_lock_key: the advisory lock key of one account
--
-- Every save, every new import batch and every retry takes it in shared mode,
-- first; turning the setting on takes it in exclusive mode before it looks
-- for waiting items. So a save or a batch either commits before the sweep,
-- and is swept, or reads the setting after it, and is saved "don't analyze"
-- (threat 125). These, with retry_item, are every reader of the setting in
-- the database. Two accounts whose
-- keys collide only wait for each other's sweep, for milliseconds; nothing
-- depends on the key being unique.
-- ---------------------------------------------------------------------------
create function private.skip_ai_lock_key(p_user_id uuid)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.hashtextextended('tuckaway.skip_ai:' || p_user_id::text, 0)
$$;

-- Called only from the security-definer functions below, which have the
-- same owner. No API role, and not the service role, calls it.
revoke all on function private.skip_ai_lock_key(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- user_settings_after_write: the sweep
--
-- Runs only when skip_ai_by_default goes from off, or from no row, to on.
-- On to on runs nothing, so an item the owner chose to analyze while the
-- setting was on (threat 102) is not swept by a stale tab saving "on" again.
-- Off runs nothing: nothing already saved changes.
--
-- A trigger, not a function the settings page calls: the owner's session
-- keeps its direct insert and update grant on user_settings, so a direct
-- write through the database API must sweep too. The service role can only
-- read user_settings, so no worker or service-key code can start a sweep.
--
-- Security definer, because signed-in users cannot write items.status, jobs
-- or imports.skip_ai and must not be able to (threat 10). Its own filters are
-- the barrier: every statement carries user_id = new.user_id, which for a
-- session is always auth.uid() (user_id is in no insert or update grant, and
-- the policies check the final row).
--
-- Only waiting items (`pending`) change. Ready items, described or not, and
-- failed items are left as they are. A running job is not touched: its item
-- is now "don't analyze", which the worker reads before each AI call, and
-- the worker's end-of-job functions below close it as `not_analyzed`.
--
-- Lock order: the settings row (the write itself), then the account's lock
-- (exclusive), then items in id order, then their queued jobs in id order,
-- then the account's batches. Never usage, tokens or another account's rows.
-- Every holder of the shared lock takes it before any of these, so no cycle
-- can form (tests/db/lock-order.test.ts).
-- ---------------------------------------------------------------------------
create function private.user_settings_after_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_items uuid[];
  v_jobs  uuid[];
begin
  if not new.skip_ai_by_default then
    return null;
  end if;
  if tg_op = 'UPDATE' and old.skip_ai_by_default then
    return null;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(private.skip_ai_lock_key(new.user_id));

  -- Read under the lock, so a save that committed while this waited is seen.
  -- A row whose status changed while this waited for its lock is checked
  -- again, so an item that became ready or failed meanwhile is left alone.
  select coalesce(pg_catalog.array_agg(x.id), '{}') into v_items
    from (
      select i.id
        from public.items i
       where i.user_id = new.user_id and i.status = 'pending'
       order by i.id
         for update of i
    ) x;

  update public.items i
     set skip_ai = true, status = 'ready'
   where i.id = any (v_items) and i.user_id = new.user_id and i.status = 'pending';

  -- Queued only: a running job keeps its lock token and ends through the
  -- worker. A job claimed while this waited is running by now, and skipped.
  select coalesce(pg_catalog.array_agg(x.id), '{}') into v_jobs
    from (
      select j.id
        from public.jobs j
       where j.user_id = new.user_id and j.item_id = any (v_items) and j.status = 'queued'
       order by j.id
         for update of j
    ) x;

  update public.jobs j
     set status = 'done', locked_at = null, lock_token = null, last_error = 'not_analyzed'
   where j.id = any (v_jobs) and j.user_id = new.user_id and j.status = 'queued';

  -- The rest of an import in progress is not analyzed either (the owner's
  -- decision of 6 December 2026; threat 107). Only ever towards "don't
  -- analyze": nothing turns a batch back.
  update public.imports m
     set skip_ai = true
   where m.user_id = new.user_id and not m.skip_ai;

  return null;
end;
$$;

revoke all on function private.user_settings_after_write() from public, anon, authenticated, service_role;

create trigger user_settings_after_write
  after insert or update of skip_ai_by_default on public.user_settings
  for each row execute function private.user_settings_after_write();

-- ---------------------------------------------------------------------------
-- items_before_insert: from 20261206190000_imports.sql, with the account's
-- lock taken first
--
-- Shared, so saves never wait for each other, only for their owner's sweep.
-- A transaction that inserts many rows takes it again without waiting. The
-- rest is unchanged: an imported image takes its batch's "don't analyze",
-- which the sweep may have turned on.
--
-- Lock order: the capture token row (token path only), then the account's
-- lock, then the import row, then the new item, its job and usage.
-- ---------------------------------------------------------------------------
create or replace function private.items_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_max_per_import constant integer := 1000;
  v_batch_skip_ai boolean;
  v_count         integer;
begin
  perform pg_catalog.pg_advisory_xact_lock_shared(private.skip_ai_lock_key(new.user_id));

  if new.import_id is not null then
    select m.skip_ai into v_batch_skip_ai
      from public.imports m
     where m.id = new.import_id and m.user_id = new.user_id
       for no key update;
    if found then
      new.skip_ai := v_batch_skip_ai;
      if not exists (select 1 from public.items i where i.id = new.id) then
        select count(*) into v_count
          from public.items i
         where i.import_id = new.import_id and i.user_id = new.user_id;
        if v_count >= c_max_per_import then
          -- A fixed code the capture endpoint turns into 400 `import_full`.
          raise exception 'import is full' using errcode = 'TI001';
        end if;
      end if;
    end if;
  end if;
  if new.skip_ai is null then
    select s.skip_ai_by_default into new.skip_ai
      from public.user_settings s
     where s.user_id = new.user_id;
    new.skip_ai := coalesce(new.skip_ai, false);
  end if;
  -- the client never chooses the status
  new.status := case when new.skip_ai then 'ready' else 'pending' end;
  return new;
end;
$$;

revoke all on function private.items_before_insert() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- imports_before_insert: from 20261206190000_imports.sql, with the account's
-- lock taken first
--
-- A batch that leaves out "don't analyze" reads the owner's setting. Shared,
-- and first, as for an item: a batch either commits before the change, and
-- is turned to "don't analyze" by it, or reads the setting after it. Taken
-- whatever the request says, so every batch insert is ordered against the
-- change: one that asks for analysis and commits first is turned by it too,
-- and one that asks after it is the owner's choice while the setting is on,
-- as for an item (threat 102).
--
-- Lock order: the account's lock, then the new import row.
-- ---------------------------------------------------------------------------
create or replace function private.imports_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock_shared(private.skip_ai_lock_key(new.user_id));

  if new.skip_ai is null then
    select s.skip_ai_by_default into new.skip_ai
      from public.user_settings s
     where s.user_id = new.user_id;
    new.skip_ai := coalesce(new.skip_ai, false);
  end if;
  return new;
end;
$$;

revoke all on function private.imports_before_insert() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- retry_item: from 20261206090000_retry_item.sql, with the account's lock
-- taken first, and one more answer.
--
-- Seven fixed words now:
--   queued           a new job was queued and the item is pending again
--   already_pending  the item is waiting already; nothing was written
--   ready            the item is ready; nothing was written
--   not_retryable    "don't analyze", or a failure that cannot change
--   setting_on       "Don't analyze new items" is on: nothing is sent to an
--                    AI provider while it is (the owner's decision of
--                    6 December 2026). Nothing is written or counted.
--   limit            the item's or the account's retry limit is reached
--   not_found        no such item for the caller (or no caller)
--
-- `not_retryable` comes before `setting_on`, so the page never suggests that
-- turning the setting off would help an item that cannot be read. Another
-- account's item is `not_found` first, so the answer never reveals that
-- account's setting.
--
-- Lock order: the account's lock (shared), then the item, then the caller's
-- usage row.
-- ---------------------------------------------------------------------------
create or replace function public.retry_item(p_item_id uuid)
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

  -- Before the item: a retry either commits before the owner's sweep, which
  -- then stops the item again, or runs after it and reads the setting on.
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

  if exists (select 1 from public.user_settings s where s.user_id = v_uid and s.skip_ai_by_default) then
    return 'setting_on';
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

-- create or replace keeps the grants; they are stated again so this file
-- reads complete.
revoke execute on function public.retry_item(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.retry_item(uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- fail_job: from 20261205090000_job_queue.sql, plus `not_analyzed`
--
-- A job whose item is "don't analyze" by now (the owner's setting stopped it
-- while it ran) is never queued again and never fails its item: it ends
-- `done`, and the item is ready. Tokens already spent are still counted. A
-- stale lock token is still `stale`, and nothing is written.
-- ---------------------------------------------------------------------------
create or replace function public.fail_job(
  p_job_id           uuid,
  p_user_id          uuid,
  p_lock_token       uuid,
  p_error_code       text,
  p_retryable        boolean,
  p_ai_input_tokens  bigint,
  p_ai_output_tokens bigint,
  p_embedding_tokens bigint
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_item_id uuid;
  v_skip_ai boolean;
  v_job     public.jobs%rowtype;
  v_wait    interval;
begin
  select j.item_id into v_item_id
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id;
  if not found then
    return 'stale';
  end if;

  -- Item before job, as in complete_enrich_job. The lock makes the owner's
  -- sweep wait, so the value read here is the value at commit.
  select i.skip_ai into v_skip_ai
    from public.items i
   where i.id = v_item_id and i.user_id = p_user_id
     for update;

  select * into v_job
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id
     for update;

  if not found
     or v_job.status <> 'running'
     or v_job.lock_token is distinct from p_lock_token then
    return 'stale';
  end if;

  -- Tokens spent in a failed attempt are still spend.
  perform private.add_ai_usage(v_job.user_id, p_ai_input_tokens, p_ai_output_tokens, p_embedding_tokens);

  if v_skip_ai then
    update public.jobs j
       set status = 'done', locked_at = null, lock_token = null, last_error = 'not_analyzed'
     where j.id = v_job.id and j.user_id = v_job.user_id;
    update public.items i
       set status = 'ready'
     where i.id = v_job.item_id and i.user_id = v_job.user_id;
    return 'not_analyzed';
  end if;

  if coalesce(p_retryable, false) and v_job.attempts < v_job.max_attempts then
    -- About 30 s, 2 min, 8 min, 32 min, capped at an hour. The random factor
    -- stops jobs that failed together from retrying together.
    v_wait := least(interval '30 seconds' * pg_catalog.power(4, v_job.attempts - 1), interval '1 hour')
              * (0.8 + pg_catalog.random() * 0.4);
    update public.jobs j
       set status = 'queued', run_after = pg_catalog.now() + v_wait,
           locked_at = null, lock_token = null, last_error = p_error_code
     where j.id = v_job.id and j.user_id = v_job.user_id;
    return 'retry';
  end if;

  update public.jobs j
     set status = 'failed', locked_at = null, lock_token = null, last_error = p_error_code
   where j.id = v_job.id and j.user_id = v_job.user_id;

  update public.items i
     set status = 'failed'
   where i.id = v_job.item_id and i.user_id = v_job.user_id;

  return 'failed';
end;
$$;

revoke execute on function public.fail_job(uuid, uuid, uuid, text, boolean, bigint, bigint, bigint)
  from public, anon, authenticated;
grant execute on function public.fail_job(uuid, uuid, uuid, text, boolean, bigint, bigint, bigint)
  to service_role;

-- ---------------------------------------------------------------------------
-- release_job: from 20261206210000_ai_ceiling.sql (the 10-argument one),
-- plus `not_analyzed`, as in fail_job: a job whose item is "don't analyze"
-- by now is not handed back to the queue, whichever release was asked for.
-- ---------------------------------------------------------------------------
create or replace function public.release_job(
  p_job_id             uuid,
  p_user_id            uuid,
  p_lock_token         uuid,
  p_error_code         text,
  p_give_back_attempt  boolean,
  p_not_before_seconds integer,
  p_ai_input_tokens    bigint,
  p_ai_output_tokens   bigint,
  p_embedding_tokens   bigint,
  p_next_utc_day       boolean
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_item_id uuid;
  v_skip_ai boolean;
  v_job     public.jobs%rowtype;
  v_hold    interval;
  v_wait    interval;
  v_due     timestamptz;
begin
  if p_give_back_attempt is null or p_next_utc_day is null then
    raise exception 'release_job: invalid arguments' using errcode = '22023';
  end if;
  -- A job held to the next day keeps its attempt: waiting for a ceiling is
  -- never a failure of the item.
  if p_next_utc_day and not p_give_back_attempt then
    raise exception 'release_job: invalid arguments' using errcode = '22023';
  end if;

  select j.item_id into v_item_id
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id;
  if not found then
    return 'stale';
  end if;

  -- Item before job, as in complete_enrich_job and fail_job.
  select i.skip_ai into v_skip_ai
    from public.items i
   where i.id = v_item_id and i.user_id = p_user_id
     for update;

  select * into v_job
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id
     for update;

  if not found
     or v_job.status <> 'running'
     or v_job.lock_token is distinct from p_lock_token then
    return 'stale';
  end if;

  -- Tokens spent before the provider said no are still spend. A refused
  -- request itself reports none.
  perform private.add_ai_usage(v_job.user_id, p_ai_input_tokens, p_ai_output_tokens, p_embedding_tokens);

  if v_skip_ai then
    update public.jobs j
       set status = 'done', locked_at = null, lock_token = null, last_error = 'not_analyzed'
     where j.id = v_job.id and j.user_id = v_job.user_id;
    update public.items i
       set status = 'ready'
     where i.id = v_job.item_id and i.user_id = v_job.user_id;
    return 'not_analyzed';
  end if;

  -- The caller's wait, from none to an hour. A provider cannot hold a job
  -- back for longer than that.
  v_hold := pg_catalog.make_interval(secs => least(greatest(coalesce(p_not_before_seconds, 0), 0), 3600));

  if p_give_back_attempt then
    if p_next_utc_day then
      -- The next UTC midnight, whatever the session's time zone.
      v_due := (pg_catalog.date_trunc('day', pg_catalog.now() at time zone 'utc') + interval '1 day') at time zone 'utc';
    else
      v_due := pg_catalog.now() + v_hold;
    end if;
    -- The claim counted an attempt; this gives it back. The job never fails
    -- here, however often it is released.
    update public.jobs j
       set status = 'queued', attempts = greatest(j.attempts - 1, 0),
           run_after = v_due,
           locked_at = null, lock_token = null, last_error = p_error_code
     where j.id = v_job.id and j.user_id = v_job.user_id;
    return 'released';
  end if;

  if v_job.attempts < v_job.max_attempts then
    -- fail_job's wait, or the caller's when that is longer.
    v_wait := greatest(
      least(interval '30 seconds' * pg_catalog.power(4, v_job.attempts - 1), interval '1 hour')
        * (0.8 + pg_catalog.random() * 0.4),
      v_hold);
    update public.jobs j
       set status = 'queued', run_after = pg_catalog.now() + v_wait,
           locked_at = null, lock_token = null, last_error = p_error_code
     where j.id = v_job.id and j.user_id = v_job.user_id;
    return 'retry';
  end if;

  update public.jobs j
     set status = 'failed', locked_at = null, lock_token = null, last_error = p_error_code
   where j.id = v_job.id and j.user_id = v_job.user_id;

  update public.items i
     set status = 'failed'
   where i.id = v_job.item_id and i.user_id = v_job.user_id;

  return 'failed';
end;
$$;

revoke execute on function public.release_job(uuid, uuid, uuid, text, boolean, integer, bigint, bigint, bigint, boolean)
  from public, anon, authenticated;
grant execute on function public.release_job(uuid, uuid, uuid, text, boolean, integer, bigint, bigint, bigint, boolean)
  to service_role;

-- ---------------------------------------------------------------------------
-- claim_jobs: from 20261206190000_imports.sql, plus one step
--
-- In the expired-lock step, a job whose item is "don't analyze" by now ends
-- `done` and its item ready, with attempts left or none, as fail_job does.
-- The later `dead` and requeue updates then no longer match it. Nothing else
-- changes.
-- ---------------------------------------------------------------------------
create or replace function public.claim_jobs(
  p_limit              integer,
  p_global_max         integer,
  p_per_user_max       integer,
  p_visibility_seconds integer,
  p_item_kinds         text[]
)
returns table (
  job_id       uuid,
  user_id      uuid,
  item_id      uuid,
  kind         text,
  attempts     integer,
  max_attempts integer,
  lock_token   uuid
)
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_cutoff  timestamptz;
  v_running integer;
  v_room    integer;
  v_items   uuid[];
  v_jobs    uuid[];
begin
  if p_limit is null or p_global_max is null or p_per_user_max is null
     or p_visibility_seconds is null or p_visibility_seconds < 1 then
    raise exception 'claim_jobs: invalid arguments' using errcode = '22023';
  end if;

  -- Claims run one at a time, so the caps below are exact. A claim takes
  -- milliseconds; the work itself happens outside this transaction.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tuckaway.claim_jobs'));

  -- Taken after the lock: now() is the transaction start, which may be
  -- earlier than the moment this call got its turn.
  v_cutoff := pg_catalog.clock_timestamp() - pg_catalog.make_interval(secs => p_visibility_seconds);

  -- A lock older than the visibility timeout belongs to a worker that died or
  -- hung. Take the items of those jobs, then the jobs, the same order as every
  -- other writer, and skip any row someone else holds.
  select coalesce(pg_catalog.array_agg(x.id), '{}') into v_items
    from (
      select i.id
        from public.items i
       where exists (
               select 1
                 from public.jobs j
                where j.item_id = i.id and j.user_id = i.user_id
                  and j.status = 'running' and j.locked_at < v_cutoff)
       order by i.id
         for update of i skip locked
    ) x;

  select coalesce(pg_catalog.array_agg(x.id), '{}') into v_jobs
    from (
      select j.id
        from public.jobs j
       where j.item_id = any (v_items)
         and j.status = 'running' and j.locked_at < v_cutoff
       order by j.id
         for update of j skip locked
    ) x;

  -- The item is "don't analyze" by now (USE-54): the job ends, and its item
  -- is ready, never failed or queued again.
  with stopped as (
    update public.jobs j
       set status = 'done', locked_at = null, lock_token = null, last_error = 'not_analyzed'
     where j.id = any (v_jobs)
       and j.status = 'running' and j.locked_at < v_cutoff
       and exists (select 1 from public.items i where i.id = j.item_id and i.user_id = j.user_id and i.skip_ai)
    returning j.item_id, j.user_id
  )
  update public.items i
     set status = 'ready'
    from stopped s
   where i.id = s.item_id and i.user_id = s.user_id;

  -- Out of attempts: the job and its item fail.
  with dead as (
    update public.jobs j
       set status = 'failed', locked_at = null, lock_token = null, last_error = 'timed_out'
     where j.id = any (v_jobs)
       and j.status = 'running' and j.locked_at < v_cutoff and j.attempts >= j.max_attempts
    returning j.item_id, j.user_id
  )
  update public.items i
     set status = 'failed'
    from dead d
   where i.id = d.item_id and i.user_id = d.user_id;

  -- Attempts left: back in the queue, due now.
  update public.jobs j
     set status = 'queued', run_after = pg_catalog.now(), locked_at = null, lock_token = null,
         last_error = 'timed_out'
   where j.id = any (v_jobs)
     and j.status = 'running' and j.locked_at < v_cutoff;

  select count(*) into v_running from public.jobs j where j.status = 'running';
  v_room := least(p_limit, p_global_max - v_running);
  if v_room <= 0 then
    return;
  end if;

  return query
  with running as (
    select j.user_id, count(*) as n, count(*) filter (where j.priority = 1) as background
      from public.jobs j
     where j.status = 'running'
     group by j.user_id
  ),
  ranked as (
    select j.id, j.user_id, j.run_after, j.priority,
           -- The account's own queue: normal jobs first.
           row_number() over (partition by j.user_id order by j.priority, j.run_after, j.id) as position,
           -- The place in its lane, for the background cap.
           row_number() over (partition by j.user_id, j.priority order by j.run_after, j.id) as lane_position
      from public.jobs j
      join public.items i on i.id = j.item_id and i.user_id = j.user_id
     where j.status = 'queued'
       and j.kind = 'enrich'
       and j.run_after <= pg_catalog.now()
       and i.kind = any (p_item_kinds)
  ),
  served as (
    -- When each waiting user was last served. Null: never.
    select w.user_id, q.last_served_at
      from (select distinct r.user_id from ranked r) w
      left join public.queue_served q on q.user_id = w.user_id
  ),
  chosen as (
    -- Fairness between users, within one claim and across claims:
    --   1. everyone's oldest job comes before anyone's second (position);
    --   2. at the same position, a normal job before a background one;
    --   3. then the user who was served longest ago goes first, and a user
    --      who was never served goes before all;
    --   4. remaining ties go to the job that has been due longest.
    -- So a user with a large backlog is never chosen ahead of a user who
    -- was served less recently, or never, and has a job due.
    select r.id
      from ranked r
      join served s on s.user_id = r.user_id
      left join running u on u.user_id = r.user_id
     where r.position <= p_per_user_max - coalesce(u.n, 0)
       and (r.priority = 0
            or r.lane_position <= greatest(1, p_per_user_max - 1) - coalesce(u.background, 0))
     order by r.position, r.priority, s.last_served_at asc nulls first, r.run_after, r.id
     limit v_room
  ),
  locked as (
    select j.id
      from public.jobs j
     where j.id in (select c.id from chosen c) and j.status = 'queued'
       for update skip locked
  ),
  -- Attempts are counted here, at claim time, so a job that crashes its
  -- worker still runs out of attempts.
  claimed as (
    update public.jobs j
       set status = 'running',
           locked_at = pg_catalog.clock_timestamp(),
           claimed_at = pg_catalog.clock_timestamp(),
           lock_token = pg_catalog.gen_random_uuid(),
           attempts = j.attempts + 1
      from locked l
     where j.id = l.id
    returning j.id, j.user_id, j.item_id, j.kind, j.attempts, j.max_attempts, j.lock_token, j.claimed_at
  ),
  -- Keyed by the user of the jobs just claimed, and never moved backwards.
  served_now as (
    insert into public.queue_served (user_id, last_served_at)
    select c.user_id, max(c.claimed_at)
      from claimed c
     group by c.user_id
    on conflict (user_id) do update
      set last_served_at = greatest(public.queue_served.last_served_at, excluded.last_served_at)
  )
  select c.id, c.user_id, c.item_id, c.kind, c.attempts, c.max_attempts, c.lock_token
    from claimed c;
end;
$$;

revoke execute on function public.claim_jobs(integer, integer, integer, integer, text[])
  from public, anon, authenticated;
grant execute on function public.claim_jobs(integer, integer, integer, integer, text[])
  to service_role;
