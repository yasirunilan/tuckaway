-- A saved item that keeps stopping the worker fails on its own (USE-52,
-- threats 86 and 128 to 130).
--
--   * jobs.config_answers: how often the job was given back for a "wrong
--     setting" answer that its run found to be about the item
--   * release_job: an 11th argument, p_count_config_answer, which adds one to
--     that count and fails the job and its item at the fifth; and a
--     give-back with no wait keeps the job's place in line
--   * claim_jobs: a 6th argument, p_skip_job_ids, the jobs the calling run
--     has already given back and must not be handed again
--
-- The worker decides when an answer is about the item: only when the same
-- run saw a describe call of the same input type answered, or its settings
-- probe answered (src/lib/worker/enrich.ts, docs/ARCHITECTURE.md section 2).
-- Both functions are replaced from their newest versions on main, in
-- 20261207010000_skip_ai_covers_waiting.sql.

-- ---------------------------------------------------------------------------
-- jobs.config_answers
--
-- Written only by release_job. A retried item gets a new job, which starts
-- at 0. jobs keeps row-level security with no policy, and signed-in users and
-- visitors have no privilege on it, so the column needs no grant.
-- ---------------------------------------------------------------------------
alter table public.jobs
  add column config_answers smallint not null default 0
    constraint jobs_config_answers_range check (config_answers between 0 and 100);

comment on column public.jobs.config_answers is
  'How often this job was given back for a wrong-setting answer that its worker run found to be about the item, not the settings. release_job fails the job and its item at 5 (ai_config_repeated).';

-- ---------------------------------------------------------------------------
-- release_job: from 20261207010000_skip_ai_covers_waiting.sql (the
-- 10-argument one), with p_count_config_answer added last.
--
-- The new argument may not be null. Counting is part of a give-back with no
-- wait only: with it, p_give_back_attempt must be true, p_next_utc_day false
-- and p_not_before_seconds 0, or the call raises 22023 and writes nothing.
--
-- The `not_analyzed` branch stays first, so nothing is counted for an item
-- that is "don't analyze" by now. A give-back with no wait leaves run_after
-- as it was: the job was due when it was claimed, so it is still due at once,
-- and it keeps its place behind the jobs that were due before it. Before
-- this, run_after became the moment of release, which put the job behind
-- every older waiting job of its account. Give-backs with a wait, and the
-- failed-attempt branch, set run_after as before.
--
-- Lock order and filters as before: the item, then the job, then usage, and
-- (id, user_id) with the claim's lock token in every statement.
-- ---------------------------------------------------------------------------
drop function public.release_job(uuid, uuid, uuid, text, boolean, integer, bigint, bigint, bigint, boolean);

create function public.release_job(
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
-- claim_jobs: from 20261207010000_skip_ai_covers_waiting.sql (the 5-argument
-- one), with p_skip_job_ids added last.
--
-- The jobs the calling run has already given back for a wrong-setting
-- answer. They are left out before positions are counted, so a skipped job
-- takes no place in its account's queue or lane, and the next job of that
-- account moves up. The list only leaves jobs out of this one claim: it
-- cannot make the claim take a job that is not due, of another kind or over
-- a cap, and nothing is written to a skipped job. A run keeps the list in its
-- own memory, so a run that ends abnormally leaves no hold behind. The
-- default keeps every caller that passes five arguments working.
--
-- A null list, a null id in it (which would make `<> all` leave out every
-- job), or more than 100 ids raises 22023. The expired-lock step is
-- unchanged.
-- ---------------------------------------------------------------------------
drop function public.claim_jobs(integer, integer, integer, integer, text[]);

create function public.claim_jobs(
  p_limit              integer,
  p_global_max         integer,
  p_per_user_max       integer,
  p_visibility_seconds integer,
  p_item_kinds         text[],
  p_skip_job_ids       uuid[] default '{}'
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
  if p_skip_job_ids is null
     or pg_catalog.cardinality(p_skip_job_ids) > c_max_skipped
     or pg_catalog.array_position(p_skip_job_ids, null) is not null then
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
       -- Left out before the places are counted (USE-52).
       and j.id <> all (p_skip_job_ids)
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

revoke execute on function public.claim_jobs(integer, integer, integer, integer, text[], uuid[])
  from public, anon, authenticated;
grant execute on function public.claim_jobs(integer, integer, integer, integer, text[], uuid[])
  to service_role;
