-- USE-51: items saved while search by meaning was unavailable become findable
-- by meaning later (threat 189).
--
-- An item whose vector could not be made (the embed call failed, or no
-- embedding model was set) was stored without one, for good. Now a ready item
-- that has a description and no vector gets an embed-only job: a `jobs` row
-- of the kind `reindex`, which the first migration allowed and nothing used.
-- The worker builds the text from the stored description and makes one embed
-- call: no page fetch, no file read and no describe call.
--
--   * claim_embed_jobs: keeps at most one embed-only job open per account,
--     queueing it for the account's oldest candidate item when it claims, and
--     claims due embed-only jobs. The worker calls it after claim_jobs, with
--     the room that claim left, so an embed-only job only ever takes a slot
--     no due enrich job could use at that moment.
--   * finish_embed_job: the one end of an embed-only job. It stores the
--     vector, closes the job, holds it, retries it or fails it, and counts the
--     tokens for the job's own user. It never writes the item or its content.
--   * claim_jobs: an expired embed-only lock is reclaimed as before, but its
--     item is never set failed or ready.
--   * fail_job and release_job: `stale` for an embed-only job, so neither can
--     fail a ready item whatever the worker does.
--   * Three schema objects on jobs: a history index for the candidate check,
--     a unique index for one open embed-only job per account, and a check
--     that an embed-only job is background work (priority 1).
--
-- A candidate is an item that is ready and not "don't analyze", has a
-- description (an item_content row whose model is set), has no vector of any
-- model, and has no embed-only job created at or after its description was
-- last written. item_content.updated_at moves only when the AI writes
-- (USE-50), so an item gets a second embed-only job only after it is
-- described again ("Try again" or "Analyze this"). Nothing is queued while no
-- embedding model is set: the worker does not call the claim then.
--
-- No new table, column, policy or table grant. jobs keeps row-level security
-- with no policy. No reindex row exists before this migration, so the index
-- and the check below apply to an empty set.
--
-- Rollback: drop the two new functions, the two indexes and the check; then
-- restore claim_jobs from 20261208020000_ceiling_keeps_place.sql, fail_job
-- from 20261207010000_skip_ai_covers_waiting.sql and release_job from
-- 20261207020000_config_answers.sql.

-- Each item's history of jobs by kind, any status: the candidate check.
create index jobs_item_kind_created_idx on public.jobs (item_id, kind, created_at);

-- One open embed-only job per account, whatever the worker does.
create unique index jobs_one_open_reindex_per_user_idx on public.jobs (user_id)
  where kind = 'reindex' and status in ('queued', 'running');

-- Embed-only work is background work: it shares the lane of imported images,
-- with its per-account cap, and is checked against 80% of the daily ceiling.
alter table public.jobs add constraint jobs_reindex_is_background
  check (kind <> 'reindex' or priority = 1);

-- ---------------------------------------------------------------------------
-- claim_jobs: from 20261208020000_ceiling_keeps_place.sql. The only change is
-- in the reclaim of expired locks: the `stopped` and `dead` steps write the
-- item for enrich jobs only. An expired embed-only job is still reclaimed
-- (closed `not_analyzed`, failed `timed_out`, or queued again), so a stale
-- one never holds a slot for good; its item stays ready. The ranking is
-- unchanged, and `j.kind = 'enrich'` already keeps embed-only jobs out of
-- this claim. create or replace keeps the grants; they are stated again so
-- this file reads complete.
-- ---------------------------------------------------------------------------
create or replace function public.claim_jobs(
  p_limit                 integer,
  p_global_max            integer,
  p_per_user_max          integer,
  p_visibility_seconds    integer,
  p_item_kinds            text[],
  p_skip_job_ids          uuid[] default '{}',
  p_skip_background_users uuid[] default '{}',
  p_skip_users            uuid[] default '{}'
)
returns table (
  job_id       uuid,
  user_id      uuid,
  item_id      uuid,
  kind         text,
  attempts     integer,
  max_attempts integer,
  lock_token   uuid,
  priority     smallint
)
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  c_max_skipped constant integer := 100;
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
  -- One dimension, or none for an empty list: array_position below cannot
  -- search more, and would fail with another code.
  if pg_catalog.array_ndims(p_skip_job_ids) > 1
     or pg_catalog.array_ndims(p_skip_background_users) > 1
     or pg_catalog.array_ndims(p_skip_users) > 1 then
    raise exception 'claim_jobs: invalid arguments' using errcode = '22023';
  end if;
  if p_skip_job_ids is null
     or pg_catalog.cardinality(p_skip_job_ids) > c_max_skipped
     or pg_catalog.array_position(p_skip_job_ids, null) is not null then
    raise exception 'claim_jobs: invalid arguments' using errcode = '22023';
  end if;
  -- A null id would make `= any` unknown for every job, so `not (...)` would
  -- leave out every background job: refused, as for the skip list.
  if p_skip_background_users is null
     or pg_catalog.cardinality(p_skip_background_users) > c_max_skipped
     or pg_catalog.array_position(p_skip_background_users, null) is not null then
    raise exception 'claim_jobs: invalid arguments' using errcode = '22023';
  end if;
  -- A null id would make `<> all` unknown for every job, so the claim would
  -- silently take nothing at all: refused, as for the other lists (USE-69).
  if p_skip_users is null
     or pg_catalog.cardinality(p_skip_users) > c_max_skipped
     or pg_catalog.array_position(p_skip_users, null) is not null then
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
  -- is ready, never failed or queued again. An embed-only job (USE-51) ends
  -- the same way, and its item, which is ready already, is not written.
  with stopped as (
    update public.jobs j
       set status = 'done', locked_at = null, lock_token = null, last_error = 'not_analyzed'
     where j.id = any (v_jobs)
       and j.status = 'running' and j.locked_at < v_cutoff
       and exists (select 1 from public.items i where i.id = j.item_id and i.user_id = j.user_id and i.skip_ai)
    returning j.item_id, j.user_id, j.kind
  )
  update public.items i
     set status = 'ready'
    from stopped s
   where i.id = s.item_id and i.user_id = s.user_id and s.kind = 'enrich';

  -- Out of attempts: the job and its item fail. An embed-only job fails
  -- alone: its item keeps its description and stays ready (USE-51).
  with dead as (
    update public.jobs j
       set status = 'failed', locked_at = null, lock_token = null, last_error = 'timed_out'
     where j.id = any (v_jobs)
       and j.status = 'running' and j.locked_at < v_cutoff and j.attempts >= j.max_attempts
    returning j.item_id, j.user_id, j.kind
  )
  update public.items i
     set status = 'failed'
    from dead d
   where i.id = d.item_id and i.user_id = d.user_id and d.kind = 'enrich';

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
       -- Left out before the places are counted (USE-52).
       and j.id <> all (p_skip_job_ids)
       -- A held import, likewise (USE-56): its account's other jobs move up.
       and not (j.priority = 1 and j.user_id = any (p_skip_background_users))
       -- A user found at their whole ceiling, likewise (USE-69): none of
       -- their jobs takes a place or a fairness rank in this claim.
       and j.user_id <> all (p_skip_users)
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
    returning j.id, j.user_id, j.item_id, j.kind, j.attempts, j.max_attempts, j.lock_token, j.claimed_at, j.priority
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
  select c.id, c.user_id, c.item_id, c.kind, c.attempts, c.max_attempts, c.lock_token, c.priority
    from claimed c;
end;
$$;

revoke execute on function public.claim_jobs(integer, integer, integer, integer, text[], uuid[], uuid[], uuid[])
  from public, anon, authenticated;
grant execute on function public.claim_jobs(integer, integer, integer, integer, text[], uuid[], uuid[], uuid[])
  to service_role;

-- ---------------------------------------------------------------------------
-- fail_job: from 20261207010000_skip_ai_covers_waiting.sql, answering `stale`
-- for a job that is not an enrich job. An embed-only job ends only through
-- finish_embed_job, which never writes the item.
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
     or v_job.kind <> 'enrich'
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
-- release_job: from 20261207020000_config_answers.sql, answering `stale` for
-- a job that is not an enrich job, as fail_job does.
-- ---------------------------------------------------------------------------
create or replace function public.release_job(
  p_job_id               uuid,
  p_user_id              uuid,
  p_lock_token           uuid,
  p_error_code           text,
  p_give_back_attempt    boolean,
  p_not_before_seconds   integer,
  p_ai_input_tokens      bigint,
  p_ai_output_tokens     bigint,
  p_embedding_tokens     bigint,
  p_next_utc_day         boolean,
  p_count_config_answer  boolean
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  -- Counted answers that fail the job: the owner's decision of 7 December
  -- 2026 (a fixed constant, not a setting). Changing it is a migration.
  c_limit   constant integer := 5;
  v_item_id uuid;
  v_skip_ai boolean;
  v_job     public.jobs%rowtype;
  v_hold    interval;
  v_wait    interval;
  v_due     timestamptz;
begin
  if p_give_back_attempt is null or p_next_utc_day is null or p_count_config_answer is null then
    raise exception 'release_job: invalid arguments' using errcode = '22023';
  end if;
  -- A job held to the next day keeps its attempt: waiting for a ceiling is
  -- never a failure of the item.
  if p_next_utc_day and not p_give_back_attempt then
    raise exception 'release_job: invalid arguments' using errcode = '22023';
  end if;
  -- A count is only ever part of a give-back that keeps the job's place.
  if p_count_config_answer
     and (not p_give_back_attempt or p_next_utc_day or p_not_before_seconds is distinct from 0) then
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
     or v_job.kind <> 'enrich'
     or v_job.lock_token is distinct from p_lock_token then
    return 'stale';
  end if;

  -- Tokens spent before the provider said no are still spend. A refused
  -- request itself reports none. A settings probe the worker sent for this
  -- job is counted here too, for this job's user only.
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

  if p_count_config_answer then
    if v_job.config_answers + 1 >= c_limit then
      -- The item keeps meeting an answer its runs found to be about it. It
      -- fails, and "Try again" may queue it once more (retry_item).
      update public.jobs j
         set status = 'failed', config_answers = j.config_answers + 1,
             locked_at = null, lock_token = null, last_error = 'ai_config_repeated'
       where j.id = v_job.id and j.user_id = v_job.user_id;
      update public.items i
         set status = 'failed'
       where i.id = v_job.item_id and i.user_id = v_job.user_id;
      return 'failed';
    end if;
    update public.jobs j
       set status = 'queued', attempts = greatest(j.attempts - 1, 0), config_answers = j.config_answers + 1,
           locked_at = null, lock_token = null, last_error = p_error_code
     where j.id = v_job.id and j.user_id = v_job.user_id;
    return 'released';
  end if;

  -- The caller's wait, from none to an hour. A provider cannot hold a job
  -- back for longer than that.
  v_hold := pg_catalog.make_interval(secs => least(greatest(coalesce(p_not_before_seconds, 0), 0), 3600));

  if p_give_back_attempt then
    if p_next_utc_day then
      -- The next UTC midnight, whatever the session's time zone.
      v_due := (pg_catalog.date_trunc('day', pg_catalog.now() at time zone 'utc') + interval '1 day') at time zone 'utc';
    elsif v_hold > interval '0' then
      v_due := pg_catalog.now() + v_hold;
    else
      -- No wait: the job keeps its place in line.
      v_due := v_job.run_after;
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

revoke execute on function public.release_job(uuid, uuid, uuid, text, boolean, integer, bigint, bigint, bigint, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.release_job(uuid, uuid, uuid, text, boolean, integer, bigint, bigint, bigint, boolean, boolean)
  to service_role;

-- ---------------------------------------------------------------------------
-- claim_embed_jobs
--
-- The embed-only lane's claim. The worker calls it right after claim_jobs,
-- with the room that claim left. Its arguments are claim_jobs' own, less the
-- three that only enrich jobs need (the visibility timeout, the item kinds
-- and the jobs to skip): it reclaims no expired lock, because the run's
-- claim_jobs just before it did. The two lists are the run's (USE-56,
-- USE-69): a user whose imports are held at 80% of their ceiling, or who is
-- at their whole ceiling, gets no embed-only job claimed, since embed-only
-- work is background work.
--
-- Steps, under the claim lock that claim_jobs takes, so the caps are exact:
--   1. Room: the global cap less every running job of either kind.
--   2. Top-up: for at most 100 accounts with no open embed-only job, the
--      least recently served first, queue a job for the account's oldest
--      candidate. The item rows are taken FOR KEY SHARE SKIP LOCKED before
--      the insert, so the claim never waits for a row lock (threat 92): an
--      item another transaction holds is left for the next claim. The job's
--      user_id is the item row's, and the composite foreign key holds the two
--      equal.
--   3. Claim: due embed-only jobs, under each account's caps of both kinds
--      and the background lane's cap, the least recently served account
--      first. Like claim_jobs, it counts the attempt, sets the lock and
--      records when the account was served. It does not filter on skip_ai: an
--      open job of an item that became "don't analyze" is claimed, so that
--      the worker closes it and "Analyze this" stops answering `busy`.
--
-- A null argument, a null id in a list, more than 100 ids, or a list of more
-- than one dimension raises 22023, as in claim_jobs.
-- ---------------------------------------------------------------------------
create function public.claim_embed_jobs(
  p_limit                 integer,
  p_global_max            integer,
  p_per_user_max          integer,
  p_skip_background_users uuid[] default '{}',
  p_skip_users            uuid[] default '{}'
)
returns table (
  job_id       uuid,
  user_id      uuid,
  item_id      uuid,
  kind         text,
  attempts     integer,
  max_attempts integer,
  lock_token   uuid,
  priority     smallint
)
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  c_max_skipped  constant integer := 100;
  -- Accounts topped up in one claim: bounds the claim's own work.
  c_max_accounts constant integer := 100;
  v_running    integer;
  v_room       integer;
  v_candidates uuid[];
begin
  if p_limit is null or p_global_max is null or p_per_user_max is null then
    raise exception 'claim_embed_jobs: invalid arguments' using errcode = '22023';
  end if;
  if pg_catalog.array_ndims(p_skip_background_users) > 1
     or pg_catalog.array_ndims(p_skip_users) > 1 then
    raise exception 'claim_embed_jobs: invalid arguments' using errcode = '22023';
  end if;
  -- A null id would make `<> all` unknown for every job, so the claim would
  -- silently take nothing: refused, as in claim_jobs.
  if p_skip_background_users is null
     or pg_catalog.cardinality(p_skip_background_users) > c_max_skipped
     or pg_catalog.array_position(p_skip_background_users, null) is not null then
    raise exception 'claim_embed_jobs: invalid arguments' using errcode = '22023';
  end if;
  if p_skip_users is null
     or pg_catalog.cardinality(p_skip_users) > c_max_skipped
     or pg_catalog.array_position(p_skip_users, null) is not null then
    raise exception 'claim_embed_jobs: invalid arguments' using errcode = '22023';
  end if;

  -- claim_jobs' lock: the two claims run one at a time, so the caps below
  -- count every running job of both kinds exactly.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tuckaway.claim_jobs'));

  select count(*) into v_running from public.jobs j where j.status = 'running';
  v_room := least(p_limit, p_global_max - v_running);
  if v_room <= 0 then
    return;
  end if;

  -- Each account's oldest candidate, for accounts with no open embed-only job.
  select coalesce(pg_catalog.array_agg(c.id), '{}') into v_candidates
    from (
      select o.id
        from (
          select distinct on (i.user_id) i.user_id, i.id
            from public.items i
            join public.item_content ic on ic.item_id = i.id and ic.user_id = i.user_id
           where i.status = 'ready'
             and not i.skip_ai
             and ic.model is not null
             and not exists (
                   select 1 from public.item_embeddings e
                    where e.item_id = i.id and e.user_id = i.user_id)
             and not exists (
                   select 1 from public.jobs h
                    where h.item_id = i.id and h.kind = 'reindex' and h.created_at >= ic.updated_at)
             and not exists (
                   select 1 from public.jobs w
                    where w.user_id = i.user_id and w.kind = 'reindex' and w.status in ('queued', 'running'))
           order by i.user_id, i.created_at, i.id
        ) o
        left join public.queue_served q on q.user_id = o.user_id
       order by q.last_served_at asc nulls first, o.user_id
       limit c_max_accounts
    ) c;

  -- Taken before the insert, whose foreign key check would otherwise wait
  -- for an item that another transaction holds (a delete, an end of a job).
  -- The item's state is read again under the lock.
  with locked as (
    select i.id, i.user_id
      from public.items i
     where i.id = any (v_candidates)
       and i.status = 'ready' and not i.skip_ai
     order by i.id
       for key share of i skip locked
  )
  insert into public.jobs (user_id, item_id, kind, priority, max_attempts)
  select l.user_id, l.id, 'reindex', 1, 5
    from locked l
  on conflict do nothing;

  return query
  with running as (
    select j.user_id, count(*) as n, count(*) filter (where j.priority = 1) as background
      from public.jobs j
     where j.status = 'running'
     group by j.user_id
  ),
  chosen as (
    -- At most one open embed-only job per account, so at most one per
    -- account here: the caps need no place in line.
    select j.id
      from public.jobs j
      left join running u on u.user_id = j.user_id
      left join public.queue_served q on q.user_id = j.user_id
     where j.status = 'queued'
       and j.kind = 'reindex'
       and j.run_after <= pg_catalog.now()
       and j.user_id <> all (p_skip_users)
       and j.user_id <> all (p_skip_background_users)
       and coalesce(u.n, 0) < p_per_user_max
       and coalesce(u.background, 0) < greatest(1, p_per_user_max - 1)
     order by q.last_served_at asc nulls first, j.run_after, j.id
     limit v_room
  ),
  locked as (
    select j.id
      from public.jobs j
     where j.id in (select c.id from chosen c) and j.status = 'queued'
       for update skip locked
  ),
  claimed as (
    update public.jobs j
       set status = 'running',
           locked_at = pg_catalog.clock_timestamp(),
           claimed_at = pg_catalog.clock_timestamp(),
           lock_token = pg_catalog.gen_random_uuid(),
           attempts = j.attempts + 1
      from locked l
     where j.id = l.id
    returning j.id, j.user_id, j.item_id, j.kind, j.attempts, j.max_attempts, j.lock_token, j.claimed_at, j.priority
  ),
  served_now as (
    insert into public.queue_served (user_id, last_served_at)
    select c.user_id, max(c.claimed_at)
      from claimed c
     group by c.user_id
    on conflict (user_id) do update
      set last_served_at = greatest(public.queue_served.last_served_at, excluded.last_served_at)
  )
  select c.id, c.user_id, c.item_id, c.kind, c.attempts, c.max_attempts, c.lock_token, c.priority
    from claimed c;
end;
$$;

revoke execute on function public.claim_embed_jobs(integer, integer, integer, uuid[], uuid[])
  from public, anon, authenticated;
grant execute on function public.claim_embed_jobs(integer, integer, integer, uuid[], uuid[])
  to service_role;

-- ---------------------------------------------------------------------------
-- finish_embed_job
--
-- The one end of an embed-only job. It matches the job on (id, user_id), and
-- needs kind `reindex`, status running and the claim's lock token; otherwise
-- it answers `stale` and writes nothing. It locks the item, then the job, as
-- complete_enrich_job does, and never writes the item or its content.
--
-- p_outcome:
--   store   store the vector with the job's user_id (`stored`). The job is done.
--   done    the job is done with the given code (`done`).
--   hold    the attempt is given back; p_wait_seconds (0 to 3600) from now,
--           or none, which keeps the job's place, or the next UTC midnight
--           with p_next_utc_day (`held`).
--   retry   a failed attempt: queued again after about 1, 2, 4 and 8 hours,
--           failed after the fifth (`retry` or `failed`). The database picks
--           the wait.
--   fail    the job fails (`failed`).
-- Whatever the outcome, an item that is "don't analyze" at commit stores
-- nothing and closes the job `not_analyzed`, and an item that is not ready
-- closes it `not_ready` (`done`). The item lock makes the switch wait, so the
-- value read is the value at commit.
--
-- Every answer except `stale` adds p_embedding_tokens to the job's own user's
-- usage: a call made is spend, whatever became of it. An unknown outcome, a
-- vector with any outcome but `store`, `store` without one, or a code that is
-- not a fixed code raises 22023 before anything is read.
-- ---------------------------------------------------------------------------
create function public.finish_embed_job(
  p_job_id           uuid,
  p_user_id          uuid,
  p_lock_token       uuid,
  p_outcome          text,
  p_error_code       text,
  p_wait_seconds     integer,
  p_next_utc_day     boolean,
  p_embedding        double precision[],
  p_embedding_model  text,
  p_embedding_tokens bigint
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_item_id uuid;
  v_status  text;
  v_skip_ai boolean;
  v_job     public.jobs%rowtype;
  v_due     timestamptz;
begin
  if p_outcome is null or p_outcome not in ('store', 'done', 'hold', 'retry', 'fail')
     or p_next_utc_day is null
     or (p_next_utc_day and p_outcome <> 'hold') then
    raise exception 'finish_embed_job: invalid arguments' using errcode = '22023';
  end if;
  if p_outcome = 'store' then
    if p_embedding is null or pg_catalog.array_ndims(p_embedding) <> 1
       or pg_catalog.array_position(p_embedding, null) is not null
       or p_embedding_model is null or pg_catalog.char_length(p_embedding_model) not between 1 and 200
       or p_error_code is not null then
      raise exception 'finish_embed_job: invalid arguments' using errcode = '22023';
    end if;
  elsif p_embedding is not null or p_embedding_model is not null
        or p_error_code is null or p_error_code !~ '^[a-z_]{1,40}$' then
    raise exception 'finish_embed_job: invalid arguments' using errcode = '22023';
  end if;

  -- A job's item never changes, so it can be read before any lock is taken.
  select j.item_id into v_item_id
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id;
  if not found then
    return 'stale';
  end if;

  -- Item before job, as in every other end of a job.
  select i.status, i.skip_ai into v_status, v_skip_ai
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
     or v_job.kind <> 'reindex'
     or v_job.lock_token is distinct from p_lock_token then
    return 'stale';
  end if;

  perform private.add_ai_usage(v_job.user_id, 0, 0, p_embedding_tokens);

  if v_skip_ai or v_status <> 'ready' then
    update public.jobs j
       set status = 'done', locked_at = null, lock_token = null,
           last_error = case when v_skip_ai then 'not_analyzed' else 'not_ready' end
     where j.id = v_job.id and j.user_id = v_job.user_id;
    return case when v_skip_ai then 'not_analyzed' else 'done' end;
  end if;

  if p_outcome = 'store' then
    insert into public.item_embeddings (item_id, user_id, model, dimensions, embedding)
    values (v_job.item_id, v_job.user_id, p_embedding_model, pg_catalog.cardinality(p_embedding), p_embedding::extensions.vector)
    on conflict (item_id, model) do update
      set dimensions = excluded.dimensions,
          embedding = excluded.embedding
      where public.item_embeddings.user_id = excluded.user_id;
    update public.jobs j
       set status = 'done', locked_at = null, lock_token = null, last_error = null
     where j.id = v_job.id and j.user_id = v_job.user_id;
    return 'stored';
  end if;

  if p_outcome = 'done' then
    update public.jobs j
       set status = 'done', locked_at = null, lock_token = null, last_error = p_error_code
     where j.id = v_job.id and j.user_id = v_job.user_id;
    return 'done';
  end if;

  if p_outcome = 'hold' then
    if p_next_utc_day then
      v_due := (pg_catalog.date_trunc('day', pg_catalog.now() at time zone 'utc') + interval '1 day') at time zone 'utc';
    elsif coalesce(p_wait_seconds, 0) > 0 then
      v_due := pg_catalog.now() + pg_catalog.make_interval(secs => least(p_wait_seconds, 3600));
    else
      -- No wait: the job keeps its place in line.
      v_due := v_job.run_after;
    end if;
    update public.jobs j
       set status = 'queued', attempts = greatest(j.attempts - 1, 0), run_after = v_due,
           locked_at = null, lock_token = null, last_error = p_error_code
     where j.id = v_job.id and j.user_id = v_job.user_id;
    return 'held';
  end if;

  if p_outcome = 'retry' and v_job.attempts < v_job.max_attempts then
    -- About 1, 2, 4 and 8 hours: a provider that is down for an afternoon
    -- does not use up the five attempts. The random factor stops jobs that
    -- failed together from retrying together.
    update public.jobs j
       set status = 'queued',
           run_after = pg_catalog.now()
                       + least(interval '1 hour' * pg_catalog.power(2, v_job.attempts - 1), interval '12 hours')
                         * (0.8 + pg_catalog.random() * 0.4),
           locked_at = null, lock_token = null, last_error = p_error_code
     where j.id = v_job.id and j.user_id = v_job.user_id;
    return 'retry';
  end if;

  -- `fail`, or `retry` with no attempt left. The item stays ready.
  update public.jobs j
     set status = 'failed', locked_at = null, lock_token = null, last_error = p_error_code
   where j.id = v_job.id and j.user_id = v_job.user_id;
  return 'failed';
end;
$$;

revoke execute on function public.finish_embed_job(uuid, uuid, uuid, text, text, integer, boolean, double precision[], text, bigint)
  from public, anon, authenticated;
grant execute on function public.finish_embed_job(uuid, uuid, uuid, text, text, integer, boolean, double precision[], text, bigint)
  to service_role;
