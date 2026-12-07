-- Stored images lose their location, time and device details (USE-58,
-- threats 48 and 134 to 138).
--
--   * image_cleanups: one row per image item, the worker's clean-up queue
--   * items_after_insert: every new image gets its row, whatever saved it and
--     whatever "don't analyze" says
--   * a row for every image already stored, so the owner does nothing
--   * claim_image_cleanups, finish_image_cleanup: the only state changes of
--     a row, for the service role only
--
-- The worker cleans the file itself (src/lib/worker/cleanup.ts): it reads
-- it, builds a clean copy with the same picture, and writes the copy over the
-- original. Nothing here reads or writes a file.
--
-- None of the AI queue's functions change: claim_jobs, complete_enrich_job,
-- fail_job, release_job, retry_item and the USE-54 sweep. A clean-up is kept
-- apart from that queue's rules and from the AI's health: a wrong AI setting
-- or a busy provider never holds one back.
--
-- Lock order: the item, then its clean-up row, as item then job elsewhere.
-- finish_image_cleanup takes both in that order. delete_item takes the item
-- and reaches the row through the cascade. claim_image_cleanups takes
-- clean-up rows only, skipping any that are held, and never waits. No cycle
-- can form (tests/db/lock-order.test.ts).

-- Every save waits for this migration, and the migration for every save
-- already under way: an image saved while it runs either is in the rows added
-- below, or is saved after it and gets its row from the new trigger. Never
-- neither. The lock is taken inside a block because the Supabase CLI runs a
-- migration file as one implicit transaction, where LOCK TABLE on its own is
-- refused; inside the block it holds until the file commits.
do $$
begin
  lock table public.items in share mode;
end;
$$;

-- ---------------------------------------------------------------------------
-- image_cleanups
--
-- Users get nothing: row-level security with no policy, and no privilege.
-- The service role may read rows and change six columns; rows are added only
-- by the insert trigger (security definer) and by this migration, and go only
-- with their item, by the cascade.
-- ---------------------------------------------------------------------------
create table public.image_cleanups (
  item_id      uuid primary key,
  user_id      uuid not null,
  status       text not null default 'queued'
               check (status in ('queued', 'running', 'done', 'failed')),
  -- 0: a new save. 1: an imported image, or one stored before this migration.
  priority     smallint not null default 0 check (priority in (0, 1)),
  attempts     integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 5 check (max_attempts between 1 and 10),
  run_after    timestamptz not null default now(),
  locked_at    timestamptz,
  lock_token   uuid,
  -- Only fixed codes fit: no path, message or content can be stored here.
  last_error   text constraint image_cleanups_last_error_is_code
               check (last_error ~ '^[a-z_]{1,40}$'),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  foreign key (item_id, user_id) references public.items (id, user_id) on delete cascade,
  constraint image_cleanups_running_is_locked
    check (status <> 'running' or (locked_at is not null and lock_token is not null))
);

create index image_cleanups_due_idx     on public.image_cleanups (priority, run_after) where status = 'queued';
create index image_cleanups_running_idx on public.image_cleanups (locked_at) where status = 'running';
create index image_cleanups_user_idx    on public.image_cleanups (user_id);

create trigger image_cleanups_touch_updated_at
  before update on public.image_cleanups
  for each row execute function private.touch_updated_at();

alter table public.image_cleanups enable row level security;
revoke all on table public.image_cleanups from public, anon, authenticated, service_role;
grant select on table public.image_cleanups to service_role;
grant update (status, attempts, run_after, locked_at, lock_token, last_error)
  on table public.image_cleanups to service_role;

-- ---------------------------------------------------------------------------
-- items_after_insert: every image gets its clean-up row
--
-- The function as in 20261206220000_delete_item.sql, with one step added
-- after the deleted-id check, beside the AI job: an image item queues its
-- clean-up, for the add box, Android share, capture tokens, imports and a
-- direct insert through the database API alike, and whether it is analyzed
-- or not. An imported image waits behind new saves, as its AI job does.
-- ---------------------------------------------------------------------------
create or replace function private.items_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.item_deletions d where d.item_id = new.id) then
    raise exception 'this item id cannot be used' using errcode = 'unique_violation';
  end if;

  if not new.skip_ai then
    insert into public.jobs (user_id, item_id, kind, priority)
    values (new.user_id, new.id, 'enrich', case when new.import_id is null then 0 else 1 end);
  end if;

  if new.kind = 'image' then
    insert into public.image_cleanups (item_id, user_id, priority)
    values (new.id, new.user_id, case when new.import_id is null then 0 else 1 end);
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
-- Images already stored: cleaned in the background, behind new saves.
-- ---------------------------------------------------------------------------
insert into public.image_cleanups (item_id, user_id, priority)
select i.id, i.user_id, 1
  from public.items i
 where i.kind = 'image';

-- ---------------------------------------------------------------------------
-- claim_image_cleanups: hand out up to p_limit due clean-ups
--
-- Each row comes back with its own user, a fresh lock token and its attempt
-- counted. A worker that died leaves a lease that expires after
-- p_visibility_seconds: the row goes back in the queue, due now, or fails
-- with `timed_out` when it has no attempt left.
--
-- Order: a new save before stored backlog (priority), and each account's
-- first row before anyone's second (its place in its own line), then the
-- longest due. So one account's thousand stored images never hold back
-- another account's new photo.
--
-- It reads and locks clean-up rows only, never items, jobs or usage, and
-- writes nothing else. It takes no advisory lock: rows are taken with
-- `skip locked`, so two workers claim different rows and neither waits.
-- ---------------------------------------------------------------------------
create function public.claim_image_cleanups(p_limit integer, p_visibility_seconds integer)
returns table (item_id uuid, user_id uuid, lock_token uuid, attempts integer)
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_cutoff  timestamptz;
  v_expired uuid[];
begin
  if p_limit is null or p_limit < 1 or p_limit > 10
     or p_visibility_seconds is null or p_visibility_seconds < 1 then
    raise exception 'claim_image_cleanups: invalid arguments' using errcode = '22023';
  end if;

  v_cutoff := pg_catalog.clock_timestamp() - pg_catalog.make_interval(secs => p_visibility_seconds);

  select coalesce(pg_catalog.array_agg(x.item_id), '{}') into v_expired
    from (
      select c.item_id
        from public.image_cleanups c
       where c.status = 'running' and c.locked_at < v_cutoff
       order by c.item_id
         for update skip locked
    ) x;

  -- Out of attempts: failed. The item and its file are not touched.
  update public.image_cleanups c
     set status = 'failed', locked_at = null, lock_token = null, last_error = 'timed_out'
   where c.item_id = any (v_expired)
     and c.status = 'running' and c.locked_at < v_cutoff and c.attempts >= c.max_attempts;

  -- Attempts left: back in the queue, due now.
  update public.image_cleanups c
     set status = 'queued', run_after = pg_catalog.now(), locked_at = null, lock_token = null,
         last_error = 'timed_out'
   where c.item_id = any (v_expired)
     and c.status = 'running' and c.locked_at < v_cutoff;

  return query
  with ranked as (
    select c.item_id, c.priority, c.run_after,
           row_number() over (partition by c.user_id order by c.priority, c.run_after, c.item_id) as position
      from public.image_cleanups c
     where c.status = 'queued' and c.run_after <= pg_catalog.now()
  ),
  chosen as (
    select r.item_id
      from ranked r
     order by r.priority, r.position, r.run_after, r.item_id
     limit p_limit
  ),
  locked as (
    select c.item_id
      from public.image_cleanups c
     where c.item_id in (select h.item_id from chosen h) and c.status = 'queued'
       for update skip locked
  ),
  -- Attempts are counted here, at claim time, so a clean-up that crashes its
  -- worker still runs out of attempts.
  claimed as (
    update public.image_cleanups c
       set status = 'running',
           locked_at = pg_catalog.clock_timestamp(),
           lock_token = pg_catalog.gen_random_uuid(),
           attempts = c.attempts + 1
      from locked l
     where c.item_id = l.item_id
    returning c.item_id, c.user_id, c.lock_token, c.attempts
  )
  select c.item_id, c.user_id, c.lock_token, c.attempts
    from claimed c;
end;
$$;

-- ---------------------------------------------------------------------------
-- finish_image_cleanup: record how one clean-up ended
--
-- Returns one of five fixed words:
--   done    p_error_code is null: the file is clean (cleaned now or already)
--   retry   a failure that can pass, with attempts left: queued again after
--           fail_job's wait (about 30 seconds, 2, 8 and 32 minutes)
--   failed  any other failure: kept with its code, and the file as it is
--   stale   the lease is not this caller's (another or no token, another
--           user, an item that is not there): nothing was written
--   gone    the item was deleted by its owner while this ran, and no other
--           item of that owner names p_file_path. The worker then removes
--           the file, which its write may have put back (threat 136)
--
-- Every statement carries user_id = p_user_id, and nothing is written without
-- the lock token the claim handed out. It never writes items, jobs or usage,
-- and never reads user_settings. The item is locked first, then the row, so
-- the owner's delete waits for this or this waits for it, and never both.
-- ---------------------------------------------------------------------------
create function public.finish_image_cleanup(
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

-- The explicit revoke from public is required (see the queue migration).
revoke execute on function public.claim_image_cleanups(integer, integer)
  from public, anon, authenticated;
revoke execute on function public.finish_image_cleanup(uuid, uuid, uuid, text, text, boolean)
  from public, anon, authenticated;

grant execute on function public.claim_image_cleanups(integer, integer)
  to service_role;
grant execute on function public.finish_image_cleanup(uuid, uuid, uuid, text, text, boolean)
  to service_role;
