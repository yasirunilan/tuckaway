-- Worker tidy-up after QA (USE-30).
--
--   * queue_served: when each account was last served, kept where deleting
--     items cannot erase it (threat 91)
--   * claim_jobs: never waits for a row lock, so it cannot be part of a
--     deadlock (threat 92), and reads and writes queue_served
--   * items.file_path: the database check refuses the same paths as
--     isInOwnFolder in src/lib/storage-path.ts (threat 4)

-- ---------------------------------------------------------------------------
-- queue_served: one row per account, written only by claim_jobs
--
-- "Last served" used to be the newest jobs.claimed_at of the account. Jobs go
-- with their items, so an account that deleted every item looked as if it had
-- never been served and went to the front of the queue. Deleting items does
-- not touch this table; deleting the account does.
--
-- Signed-in users get nothing here: row-level security is on with no policy,
-- and no privilege is granted to them, the same as for jobs.
-- ---------------------------------------------------------------------------
create table public.queue_served (
  user_id        uuid primary key references auth.users (id) on delete cascade,
  last_served_at timestamptz not null
);

alter table public.queue_served enable row level security;

revoke all on table public.queue_served from public, anon, authenticated, service_role;
grant select, insert, update on table public.queue_served to service_role;

-- Carry over what the jobs still remember. The join leaves out a job whose
-- account no longer exists, which the foreign key would refuse.
insert into public.queue_served (user_id, last_served_at)
select j.user_id, max(j.claimed_at)
  from public.jobs j
  join auth.users u on u.id = j.user_id
 where j.claimed_at is not null
 group by j.user_id;

-- Only the old "last served" lookup used it. jobs.claimed_at stays as history.
drop index public.jobs_user_claimed_idx;

-- ---------------------------------------------------------------------------
-- claim_jobs: the same signature and result, so `create or replace` keeps the
-- grants of the queue migration (service role only).
--
-- Lock order. Every other writer of a job takes the item, then the job, then
-- the usage row: complete_enrich_job, fail_job, release_job, retry_item (which
-- locks no existing job), the capture trigger, and deleting an item, which
-- reaches its jobs through the foreign key. A claim waits on none of those
-- rows. It takes the advisory claim lock, which only claims hold, and every
-- row lock after that with SKIP LOCKED. An expired job whose item or job row
-- is busy right now (a worker is finishing it, or the owner is deleting it) is
-- left for the next claim. Waiting for those rows instead, even in id order,
-- would still allow a cycle with a delete of several items, which takes its
-- locks in its own order, and would stall every claim behind one user's
-- transaction while the claim lock is held.
--
-- The final claim locks jobs with SKIP LOCKED and changes no key column, so it
-- takes no lock on items. Its write to queue_served can still wait, outside
-- the item-then-job order: on that row, if another transaction holds it (only
-- claims write it), and for an account's first row, on its auth.users row,
-- which the foreign key locks with key share, if a transaction holds that row
-- for update or is deleting it. Deleting an account can therefore deadlock
-- with a claim of the account's job (docs/THREAT_MODEL.md, threat 92).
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
    select j.user_id, count(*) as n
      from public.jobs j
     where j.status = 'running'
     group by j.user_id
  ),
  ranked as (
    select j.id, j.user_id, j.run_after,
           row_number() over (partition by j.user_id order by j.run_after, j.id) as position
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
    --   2. among jobs at the same position, the user who was served longest
    --      ago goes first, and a user who was never served goes before all;
    --   3. remaining ties go to the job that has been due longest.
    -- So a user with a large backlog is never chosen ahead of a user who
    -- was served less recently, or never, and has a job due.
    select r.id
      from ranked r
      join served s on s.user_id = r.user_id
      left join running u on u.user_id = r.user_id
     where r.position <= p_per_user_max - coalesce(u.n, 0)
     order by r.position, s.last_served_at asc nulls first, r.run_after, r.id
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

-- ---------------------------------------------------------------------------
-- items.file_path: the same rule as isInOwnFolder (src/lib/storage-path.ts)
--
-- The old check looked only for a literal "..", so a climb written with a
-- percent escape or with a tab between the dots got through. Now, as in code:
--   * at most 512 characters, and the first part is exactly the owner's id
--     (char_length counts code points, the code counts UTF-16 units: they
--     differ only for characters outside the Basic Multilingual Plane, which
--     no path the app builds holds);
--   * at least two parts, none of them empty, and no leading slash;
--   * no part that is "." or "..";
--   * no backslash, "?", "#", "%" or control character.
-- A NUL cannot reach the check: Postgres text cannot hold one.
--
-- Adding the check reads every row. A database holding a path that the new
-- rule refuses stops this migration, on purpose: that row needs a person to
-- look at it. The ALTER locks items for as long as the read takes.
-- ---------------------------------------------------------------------------
alter table public.items
  drop constraint items_file_in_own_folder,
  add constraint items_file_in_own_folder check (
    char_length(file_path) <= 512
    and split_part(file_path, '/', 1) = user_id::text
    and file_path ~ '^[^/]+(/[^/]+)+$'
    and file_path !~ '(^|/)\.\.?(/|$)'
    and file_path !~ '[\\?#%\x01-\x1f\x7f]'
  );
