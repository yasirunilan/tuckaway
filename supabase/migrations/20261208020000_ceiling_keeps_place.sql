-- USE-69: a job held at the full daily AI ceiling keeps its place in line.
--
-- At its whole ceiling a user's job used to wait for the next UTC midnight,
-- even when the ceiling was raised or prices fell during the day. The worker
-- now gives it back as it gives back a held import (USE-56): its attempt is
-- returned, it has no wait, and it keeps its place. So that a run does not
-- take it again, the run leaves that user out of its later claims:
--
--   * claim_jobs takes an 8th argument, p_skip_users: the users this run
--     found at their whole ceiling. Every queued job of theirs is left out
--     before places are counted, so it takes no place and no fairness rank,
--     and their other jobs are not claimed either. Every other account's
--     jobs are claimed as before. The list only leaves jobs out of this one
--     claim: it writes nothing to them, and cannot make the claim take a job
--     that is not due, of another kind or over a cap. A run keeps the list in
--     its own memory, so the next run claims the user's oldest job once and
--     checks it again (threat 186).
--   * The reclaim of expired locks is not filtered: a held user's job whose
--     lock has expired still goes back to the queue.
--
-- A null list, a null id in it, more than 100 ids, or a list of more than one
-- dimension raises 22023, as for the other two lists. The defaults keep every
-- caller that passes 5, 6 or 7 arguments working.
--
-- Jobs already held to midnight when this ships are not put back in the
-- queue: they are read by that midnight, as promised, and their original
-- place cannot be recovered.
--
-- Nothing else changes: release_job, ai_budget_for_job and every other
-- function are as they were. No new table, column, policy or grant beyond the
-- claim's. The body is that of 20261208010000_claim_skip_list_shape.sql with
-- the new list added.

drop function public.claim_jobs(integer, integer, integer, integer, text[], uuid[], uuid[]);

create function public.claim_jobs(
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
