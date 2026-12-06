-- The daily AI ceiling (USE-38), one for each user.
--
-- The ceiling is money, worked out from the token counters that usage already
-- keeps: describe input, describe output, and embeddings (items and search
-- queries use the same embed model). The prices and the ceiling are settings
-- of the app, passed in on every worker check; nothing about them is stored.
-- Spend is the user's own row for the UTC day, and nothing else: there is no
-- ceiling for the whole deployment, so one user's spending never blocks
-- another's (the owner's decision of 6 December 2026).
--
-- One table is created, in `private`: for each user, when a job of theirs
-- last met "the account cannot pay" and last had a call answered
-- (private.ai_credit_events, below).
-- Signed-in users keep exactly the privileges on usage they had: they read
-- their own row and write nothing.


-- ---------------------------------------------------------------------------
-- add_ai_usage: the same function, writing to the UTC day. current_date
-- follows the session's time zone; the checks below read the UTC day, and
-- the counters must be written under the day they are read under.
-- ---------------------------------------------------------------------------
create or replace function private.add_ai_usage(
  p_user_id          uuid,
  p_ai_input_tokens  bigint,
  p_ai_output_tokens bigint,
  p_embedding_tokens bigint
)
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.usage (user_id, day, ai_input_tokens, ai_output_tokens, embedding_tokens)
  select p_user_id, (pg_catalog.now() at time zone 'utc')::date,
         greatest(coalesce(p_ai_input_tokens, 0), 0),
         greatest(coalesce(p_ai_output_tokens, 0), 0),
         greatest(coalesce(p_embedding_tokens, 0), 0)
   where greatest(coalesce(p_ai_input_tokens, 0), coalesce(p_ai_output_tokens, 0), coalesce(p_embedding_tokens, 0)) > 0
  on conflict (user_id, day) do update
    set ai_input_tokens  = public.usage.ai_input_tokens  + excluded.ai_input_tokens,
        ai_output_tokens = public.usage.ai_output_tokens + excluded.ai_output_tokens,
        embedding_tokens = public.usage.embedding_tokens + excluded.embedding_tokens;
$$;

-- create or replace keeps the grants; they are stated again so this file
-- reads complete.
revoke execute on function private.add_ai_usage(uuid, bigint, bigint, bigint) from public, anon, authenticated;
grant execute on function private.add_ai_usage(uuid, bigint, bigint, bigint) to service_role;

-- ---------------------------------------------------------------------------
-- release_job: a new kind of release, to the next UTC day.
--
-- A job that meets a ceiling goes back with the attempt its claim counted,
-- and is not due again before the next UTC midnight. The database chooses
-- that time, so a caller cannot hold a job back for longer. Everything else
-- is as before: the lock token, (id, user_id) in every statement, the item
-- before the job before usage.
-- ---------------------------------------------------------------------------
drop function public.release_job(uuid, uuid, uuid, text, boolean, integer, bigint, bigint, bigint);

create function public.release_job(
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
  perform 1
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
-- ai_budget_for_job: the worker's check before a paid call.
--
-- The user's own row for the UTC day, read with `user_id = p_user_id`, and no
-- other row (rule 2). Spend is tokens times price, in US dollars, with prices
-- per million tokens. Pending tokens (spent by the job but not written yet)
-- count. `spend >= ceiling` means stop, so a ceiling of 0 stops paid calls
-- even when every price is 0. Only the verdict leaves the function.
--
-- It takes no locks: it is a read, made before a call, and the overshoot
-- that allows is stated in threat 110.
-- ---------------------------------------------------------------------------
create function public.ai_budget_for_job(
  p_user_id        uuid,
  p_pending_input  bigint,
  p_pending_output bigint,
  p_pending_embed  bigint,
  p_price_input    numeric,
  p_price_output   numeric,
  p_price_embed    numeric,
  p_user_ceiling   numeric
)
returns text
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  -- The UTC date, worked out from the clock: current_date follows the
  -- session's time zone, which a caller of the database API can set.
  v_day   date := (pg_catalog.now() at time zone 'utc')::date;
  v_spent numeric;
begin
  if p_user_id is null
     or p_pending_input is null or p_pending_output is null or p_pending_embed is null
     or p_pending_input < 0 or p_pending_output < 0 or p_pending_embed < 0
     or p_price_input is null or p_price_output is null or p_price_embed is null
     or p_price_input < 0 or p_price_output < 0 or p_price_embed < 0
     or p_price_input > 1000 or p_price_output > 1000 or p_price_embed > 1000
     or p_user_ceiling is null or p_user_ceiling < 0 or p_user_ceiling > 1000 then
    raise exception 'ai_budget_for_job: invalid arguments' using errcode = '22023';
  end if;

  select coalesce(sum(u.ai_input_tokens * p_price_input
                    + u.ai_output_tokens * p_price_output
                    + u.embedding_tokens * p_price_embed), 0) / 1000000
    into v_spent
    from public.usage u
   where u.user_id = p_user_id and u.day = v_day;

  v_spent := v_spent + (p_pending_input * p_price_input
                      + p_pending_output * p_price_output
                      + p_pending_embed * p_price_embed) / 1000000;

  return case when v_spent >= p_user_ceiling then 'user' else 'open' end;
end;
$$;

revoke execute on function public.ai_budget_for_job(uuid, bigint, bigint, bigint, numeric, numeric, numeric, numeric)
  from public, anon, authenticated;
grant execute on function public.ai_budget_for_job(uuid, bigint, bigint, bigint, numeric, numeric, numeric, numeric)
  to service_role;

-- ---------------------------------------------------------------------------
-- private.ai_credit_events: when each user's job last met "the account
-- cannot pay", and when a job of theirs last went through fully.
--
-- One row per user, kept by the worker for that user only: `out_at` is set
-- when a job of theirs is answered "the account cannot pay" (USE-37's
-- `account` kind), `ok_at` when a job of theirs went through fully: its
-- describe call answered, and its embed call too when one was made. The AI
-- credit has run out when the latest `out_at` of any row is
-- newer than the latest `ok_at` of any row; that is worked out only in
-- ai_budget_for_me, below, never in worker or service-key code. Rows go with
-- their account. Nobody but the worker's path (record_ai_credit) and
-- ai_budget_for_me reaches the table: it is in `private`, which the database
-- API does not serve, row-level security is on with no policy, and signed-in
-- users and visitors have no privilege on it (rule 1;
-- tests/db/budget.test.ts).
-- ---------------------------------------------------------------------------
create table private.ai_credit_events (
  user_id uuid primary key references auth.users (id) on delete cascade,
  out_at  timestamptz,
  ok_at   timestamptz
);

alter table private.ai_credit_events enable row level security;

revoke all on private.ai_credit_events from public, anon, authenticated;
grant select, insert, update on private.ai_credit_events to service_role;

-- ---------------------------------------------------------------------------
-- record_ai_credit: the worker's one way to write that row, for the job's own
-- user only (rule 2). p_out true sets `out_at`, false sets `ok_at`; the other
-- column keeps its value.
-- ---------------------------------------------------------------------------
create function public.record_ai_credit(p_user_id uuid, p_out boolean)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_user_id is null or p_out is null then
    raise exception 'record_ai_credit: invalid arguments' using errcode = '22023';
  end if;
  insert into private.ai_credit_events as e (user_id, out_at, ok_at)
  values (p_user_id,
          case when p_out then pg_catalog.clock_timestamp() end,
          case when p_out then null else pg_catalog.clock_timestamp() end)
  on conflict (user_id) do update
    set out_at = case when p_out then excluded.out_at else e.out_at end,
        ok_at  = case when p_out then e.ok_at else excluded.ok_at end
    where e.user_id = p_user_id;
end;
$$;

revoke execute on function public.record_ai_credit(uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.record_ai_credit(uuid, boolean)
  to service_role;

-- ---------------------------------------------------------------------------
-- ai_budget_for_me: the signed-in user's own counts today, and whether the
-- AI credit has run out.
--
-- It takes no argument at all, so nothing a caller sends can change what it
-- reveals. The user is auth.uid() and nothing else; with no user it returns
-- no row. It returns the caller's own three token counts for the UTC day,
-- which they can read from their own usage row anyway, and one bit: whether
-- the latest "the account cannot pay" of any user is newer than the latest
-- answered describe call of any user. Only the two latest times are read,
-- and only the bit leaves. The app turns the counts into dollars against the
-- user's ceiling with its own settings (src/lib/budget/status.ts). It runs
-- with its owner's rights only to read that bit.
-- ---------------------------------------------------------------------------
create function public.ai_budget_for_me()
returns table (input_tokens bigint, output_tokens bigint, embedding_tokens bigint, credit_out boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_day date := (pg_catalog.now() at time zone 'utc')::date;
  v_out boolean;
begin
  if v_uid is null then
    return;
  end if;
  select coalesce(max(e.out_at) > coalesce(max(e.ok_at), '-infinity'::timestamptz), false)
    into v_out
    from private.ai_credit_events e;
  return query
    select coalesce(sum(u.ai_input_tokens), 0)::bigint,
           coalesce(sum(u.ai_output_tokens), 0)::bigint,
           coalesce(sum(u.embedding_tokens), 0)::bigint,
           v_out
      from public.usage u
     where u.user_id = v_uid and u.day = v_day;
end;
$$;

-- The service role gets nothing: it has no auth.uid().
revoke execute on function public.ai_budget_for_me()
  from public, anon, authenticated, service_role;
grant execute on function public.ai_budget_for_me()
  to authenticated;
