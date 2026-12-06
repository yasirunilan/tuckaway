-- Screenshot import (USE-24, threats 104 to 109).
--
--   * imports: one row per batch, holding the batch's "don't analyze"
--   * items.import_id: the batch an image came in with
--   * items_before_insert: an imported item takes "don't analyze" from its
--     batch, whatever the request said
--   * jobs.priority: imported images are background work (1)
--   * items_after_insert: the job's priority, and an imported item counts in
--     usage.imported instead of usage.captures
--   * claim_jobs: an account's normal jobs come before its background ones,
--     and background jobs hold at most all but one of its running slots
--   * check_import: the batch's counts, and whether the caller may start a
--     worker run now (at most 300 a day)
--   * import_backlog: imported images still waiting, for home's import row

-- ---------------------------------------------------------------------------
-- imports: one row per batch
--
-- The id is chosen by the browser, as item ids are, so creating it again is
-- harmless. The owner comes from the session: user_id is in no grant. There
-- is no update and no delete, by policy and by grant: a batch's choice is
-- fixed the moment it starts, and the row goes with the account.
--
-- unique (id, user_id) lets items reference the pair, so an item can only
-- name a batch of its own owner, whoever inserts it.
-- ---------------------------------------------------------------------------
create table public.imports (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- Filled by the insert trigger when the request leaves it out.
  skip_ai    boolean not null,
  created_at timestamptz not null default now(),
  unique (id, user_id)
);

-- A missing "don't analyze" follows the owner's setting, read once, now. Later
-- changes to the setting do not change a batch that has started. The same
-- rule, and the same reasons for security definer, as items_before_insert
-- (20261206170000_skip_ai_by_default.sql): it reads only the row of
-- new.user_id and writes only to `new`.
create function private.imports_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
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

create trigger imports_before_insert
  before insert on public.imports
  for each row execute function private.imports_before_insert();

alter table public.imports enable row level security;

create policy imports_select_own on public.imports
  for select to authenticated using ((select auth.uid()) = user_id);
create policy imports_insert_own on public.imports
  for insert to authenticated with check ((select auth.uid()) = user_id);

-- Start from nothing, then grant the minimum. The service role gets nothing:
-- the worker and the token path never read or write a batch.
revoke all on table public.imports from public, anon, authenticated, service_role;
grant select (id, user_id, skip_ai, created_at) on public.imports to authenticated;
grant insert (id, skip_ai) on public.imports to authenticated;

-- ---------------------------------------------------------------------------
-- items.import_id
--
-- Insertable, never updatable: an item cannot be moved into a batch, or out
-- of one, after it is saved. The pair (import_id, user_id) must name a batch
-- of the item's own owner. Only images come in a batch.
-- ---------------------------------------------------------------------------
alter table public.items add column import_id uuid;

alter table public.items
  add constraint items_import_fk foreign key (import_id, user_id)
    references public.imports (id, user_id) on delete set null (import_id),
  add constraint items_import_is_image check (import_id is null or kind = 'image');

-- check_import counts one batch's items by status, and import_backlog finds
-- the batches with images still waiting.
create index items_import_idx on public.items (import_id, status) where import_id is not null;

grant insert (import_id) on public.items to authenticated;

-- ---------------------------------------------------------------------------
-- items_before_insert: as USE-25 left it, plus the batch's "don't analyze"
--
-- An imported item takes skip_ai from its batch, whatever the request sent,
-- so the switch applies to every image of the batch as a rule of the
-- database, not as something each of hundreds of requests must get right
-- (threat 107). A batch that is not the owner's is not found here, and the
-- foreign key then refuses the row.
--
-- An import holds at most 1,000 images (threat 109; the owner's decision of
-- 6 December 2026). The import row is locked while its images are counted,
-- so two saves at once cannot both take the last place. Only saves into the
-- same import wait for each other. Apart from them, only deleting the account
-- touches an import row, and it already removes everything of the account
-- (threat 92); the lock adds no cycle to the item, job, usage order. A repeat of an image that
-- is already saved is let through to the unique check, which answers it as a
-- repeat, as before.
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
-- jobs.priority: 0 normal, 1 background (an imported image)
--
-- Set only by the items insert trigger. retry_item leaves it at 0: a retry is
-- something the owner asked for now.
-- ---------------------------------------------------------------------------
alter table public.jobs add column priority smallint not null default 0 check (priority in (0, 1));

-- ---------------------------------------------------------------------------
-- usage: imported images, and import checks that may start a run
--
-- An imported image counts in `imported`, not in `captures`, so a large
-- import does not use up the capture-token ceiling for the rest of the day
-- (threat 108; the owner's decision of 6 December 2026).
-- ---------------------------------------------------------------------------
alter table public.usage add column imported integer not null default 0;
alter table public.usage add column import_checks integer not null default 0;

create or replace function private.items_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not new.skip_ai then
    insert into public.jobs (user_id, item_id, kind, priority)
    values (new.user_id, new.id, 'enrich', case when new.import_id is null then 0 else 1 end);
  end if;

  if new.import_id is null then
    insert into public.usage (user_id, day, captures)
    values (new.user_id, current_date, 1)
    on conflict (user_id, day) do update set captures = public.usage.captures + 1;
  else
    insert into public.usage (user_id, day, imported)
    values (new.user_id, current_date, 1)
    on conflict (user_id, day) do update set imported = public.usage.imported + 1;
  end if;

  return new;
end;
$$;

revoke all on function private.items_after_insert() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- claim_jobs: the background lane (threat 105)
--
-- Two changes, both inside the final choice; the locks, their order, SKIP
-- LOCKED, the expiry of old locks and queue_served are as in
-- 20261206153000_worker_tidy_up.sql:
--
--   * within an account, normal jobs come before background ones (position
--     is counted by priority first), so a link saved during an import is the
--     account's next job;
--   * an account's background jobs may hold at most
--     greatest(1, p_per_user_max - 1) running slots, so with two or more
--     slots one is always left for a new save's own run.
--
-- Between accounts, a normal job comes before a background job at the same
-- position, then the existing turn-taking decides.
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

-- ---------------------------------------------------------------------------
-- check_import: one batch's counts, and whether a worker run may start now
--
-- The import screen calls this every 30 seconds while it is open. It answers
-- the batch's counts by status and, when the batch still has a pending item,
-- counts one check for the caller's UTC day and says `run`. The route then
-- starts one worker run after its reply (threat 104; the owner's decision
-- of 6 December 2026). At most 300 checks a day say `run`, decided in one statement,
-- so two checks at once cannot both take the last one.
--
-- Security definer, because signed-in users cannot write usage and must not
-- be able to. Its own filters are the barrier: every statement carries
-- user_id = auth.uid(), and it takes a batch id and nothing else. Another
-- account's batch, or one that does not exist, gives no row and counts
-- nothing.
--
-- Lock order: it writes the caller's usage row only. Whoever holds a usage
-- row waits for nothing else.
-- ---------------------------------------------------------------------------
create function public.check_import(p_import_id uuid)
returns table (pending integer, ready integer, failed integer, run boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_checks_per_day constant integer := 300;
  v_uid     uuid := auth.uid();
  v_pending integer;
  v_ready   integer;
  v_failed  integer;
  v_counted integer := 0;
  -- The UTC date, worked out from the clock, as in retry_item: current_date
  -- follows the session's time zone, which a caller can set.
  v_day     date := (pg_catalog.now() at time zone 'utc')::date;
begin
  if v_uid is null or p_import_id is null then
    return;
  end if;

  if not exists (select 1 from public.imports m where m.id = p_import_id and m.user_id = v_uid) then
    return;
  end if;

  select count(*) filter (where i.status = 'pending'),
         count(*) filter (where i.status = 'ready'),
         count(*) filter (where i.status = 'failed')
    into v_pending, v_ready, v_failed
    from public.items i
   where i.import_id = p_import_id and i.user_id = v_uid;

  if v_pending > 0 then
    insert into public.usage (user_id, day, import_checks)
    values (v_uid, v_day, 1)
    on conflict (user_id, day) do update
      set import_checks = public.usage.import_checks + 1
      where public.usage.import_checks < c_checks_per_day;
    get diagnostics v_counted = row_count;
  end if;

  return query select v_pending, v_ready, v_failed, v_counted = 1;
end;
$$;

-- The explicit revoke from public is required (see the queue migration).
-- The service role gets nothing: it has no auth.uid().
revoke execute on function public.check_import(uuid) from public, anon, authenticated, service_role;
grant execute on function public.check_import(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- import_backlog: imported images still waiting to be read, for home
--
-- One row: how many wait, how many images the batches they belong to hold,
-- and when the newest of those batches started. Zeros and null when nothing
-- waits. It runs with the caller's rights, so row-level security and the
-- grants decide what it sees; the user_id filters repeat that rule.
-- ---------------------------------------------------------------------------
create function public.import_backlog()
returns table (waiting integer, total integer, latest timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  with open_batches as (
    select distinct i.import_id
      from public.items i
     where i.user_id = (select auth.uid()) and i.import_id is not null and i.status = 'pending'
  )
  select (count(*) filter (where i.status = 'pending'))::integer,
         count(*)::integer,
         max(m.created_at)
    from open_batches o
    join public.imports m on m.id = o.import_id and m.user_id = (select auth.uid())
    join public.items i on i.import_id = o.import_id and i.user_id = (select auth.uid());
$$;

revoke execute on function public.import_backlog() from public, anon, authenticated, service_role;
grant execute on function public.import_backlog() to authenticated;
