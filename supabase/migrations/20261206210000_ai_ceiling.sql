-- The daily AI ceiling (USE-38).
--
-- The ceiling is money, worked out from the token counters that usage already
-- keeps: describe input, describe output, and embeddings (items and search
-- queries use the same embed model). The prices and the two ceilings are
-- settings of the app, passed in on every worker check; nothing about them is
-- stored. Spend is summed over today's UTC rows only, for the user's own row
-- and over every row of the day.
--
-- One table is created, in `private`: the record that the deployment's
-- ceiling was reached today (see private.deployment_pauses below). Signed-in
-- users keep exactly the privileges on usage they had: they read their own
-- row and write nothing.

-- ---------------------------------------------------------------------------
-- The deployment's total for a day is a sum over every account's row.
-- ---------------------------------------------------------------------------
create index usage_day_idx on public.usage (day);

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
-- private.deployment_pauses: the one fact signed-in users may learn about the
-- deployment's spending, that it reached its daily ceiling today.
--
-- The worker's check writes it (ai_budget_for_job, below) when the
-- deployment's ceiling is reached, and removes it when a later check finds
-- the deployment under its ceiling again (the deployer raised it). One row per
-- UTC day at most. `user_id` is the account whose job met the ceiling: it is
-- never shown to anyone, and goes with that account. Nobody but the worker's
-- check and ai_budget_for_me reaches the table: it is in `private`, which the
-- database API does not serve, row-level security is on with no policy, and
-- signed-in users and visitors have no privilege on it (rule 1;
-- tests/db/budget.test.ts).
--
-- Why a recorded fact and not a sum: a signed-in user who could ask for the
-- deployment's verdict against ceilings and prices of their own choosing
-- could recover other accounts' token counts exactly (QA of USE-38, threat
-- 111). The ceilings and prices live in the app's settings, not here, so the
-- database cannot work the verdict out for a user without being told them.
-- ---------------------------------------------------------------------------
create table private.deployment_pauses (
  day         date primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  recorded_at timestamptz not null default pg_catalog.now()
);

alter table private.deployment_pauses enable row level security;

revoke all on private.deployment_pauses from public, anon, authenticated;
grant select, insert, delete on private.deployment_pauses to service_role;

-- ---------------------------------------------------------------------------
-- private.ai_budget: today's spend against the two ceilings, for the worker.
--
-- Spend is tokens times price, in US dollars, with prices per million
-- tokens. Pending tokens (spent by a job but not written yet) count toward
-- both totals. `spend >= ceiling` means stop, so a ceiling of 0 stops paid
-- calls even when every price is 0.
--
-- It takes no locks: it is a read, made before a call, and the overshoot that
-- allows is stated in threat 110. Only the service role can run it.
-- ---------------------------------------------------------------------------
create function private.ai_budget(
  p_user_id            uuid,
  p_pending_input      bigint,
  p_pending_output     bigint,
  p_pending_embed      bigint,
  p_price_input        numeric,
  p_price_output       numeric,
  p_price_embed        numeric,
  p_user_ceiling       numeric,
  p_deployment_ceiling numeric
)
returns table (verdict text, deployment_reached boolean)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  -- The UTC date, worked out from the clock: current_date follows the
  -- session's time zone, which a caller of the database API can set.
  v_day     date := (pg_catalog.now() at time zone 'utc')::date;
  v_pending numeric;
  v_user    numeric;
  v_all     numeric;
begin
  if p_user_id is null
     or p_pending_input is null or p_pending_output is null or p_pending_embed is null
     or p_pending_input < 0 or p_pending_output < 0 or p_pending_embed < 0
     or p_price_input is null or p_price_output is null or p_price_embed is null
     or p_price_input < 0 or p_price_output < 0 or p_price_embed < 0
     or p_price_input > 1000 or p_price_output > 1000 or p_price_embed > 1000
     or p_user_ceiling is null or p_deployment_ceiling is null
     or p_user_ceiling < 0 or p_deployment_ceiling < 0
     or p_user_ceiling > 1000 or p_deployment_ceiling > 1000 then
    raise exception 'ai_budget: invalid arguments' using errcode = '22023';
  end if;

  v_pending := (p_pending_input * p_price_input
              + p_pending_output * p_price_output
              + p_pending_embed * p_price_embed) / 1000000;

  select coalesce(sum(c.cost) filter (where c.user_id = p_user_id), 0),
         coalesce(sum(c.cost), 0)
    into v_user, v_all
    from (
      select u.user_id,
             (u.ai_input_tokens * p_price_input
            + u.ai_output_tokens * p_price_output
            + u.embedding_tokens * p_price_embed) / 1000000 as cost
        from public.usage u
       where u.day = v_day
    ) c;

  deployment_reached := v_all + v_pending >= p_deployment_ceiling;
  verdict := case
    when v_user + v_pending >= p_user_ceiling then 'user'
    when deployment_reached then 'deployment'
    else 'open'
  end;
  return next;
end;
$$;

revoke execute on function private.ai_budget(uuid, bigint, bigint, bigint, numeric, numeric, numeric, numeric, numeric)
  from public, anon, authenticated;
grant execute on function private.ai_budget(uuid, bigint, bigint, bigint, numeric, numeric, numeric, numeric, numeric)
  to service_role;

-- ---------------------------------------------------------------------------
-- ai_budget_for_job: the worker's check before a paid call.
--
-- The service role bypasses row-level security, so this is where rule 2 needs
-- care. The user's own spend is read with `user_id = p_user_id`; the
-- deployment's total is a sum over every account's row of the day. Only the
-- verdict leaves the function: no row, id or figure of any account.
-- Awaiting the owner's decision: whether this fits rule 2 as written (see
-- docs/ARCHITECTURE.md section 6).
--
-- It also keeps today's row in private.deployment_pauses true: written when
-- the deployment's ceiling is reached, removed when it is not. Earlier days'
-- rows are removed on the way.
-- ---------------------------------------------------------------------------
create function public.ai_budget_for_job(
  p_user_id            uuid,
  p_pending_input      bigint,
  p_pending_output     bigint,
  p_pending_embed      bigint,
  p_price_input        numeric,
  p_price_output       numeric,
  p_price_embed        numeric,
  p_user_ceiling       numeric,
  p_deployment_ceiling numeric
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_day     date := (pg_catalog.now() at time zone 'utc')::date;
  v_verdict text;
  v_reached boolean;
begin
  select b.verdict, b.deployment_reached into v_verdict, v_reached
    from private.ai_budget(p_user_id, p_pending_input, p_pending_output, p_pending_embed,
                           p_price_input, p_price_output, p_price_embed,
                           p_user_ceiling, p_deployment_ceiling) b;

  if v_reached then
    delete from private.deployment_pauses p where p.day < v_day;
    insert into private.deployment_pauses (day, user_id)
    values (v_day, p_user_id)
    on conflict (day) do nothing;
  else
    delete from private.deployment_pauses p where p.day <= v_day;
  end if;

  return v_verdict;
end;
$$;

revoke execute on function public.ai_budget_for_job(uuid, bigint, bigint, bigint, numeric, numeric, numeric, numeric, numeric)
  from public, anon, authenticated;
grant execute on function public.ai_budget_for_job(uuid, bigint, bigint, bigint, numeric, numeric, numeric, numeric, numeric)
  to service_role;

-- ---------------------------------------------------------------------------
-- ai_budget_for_me: the signed-in user's own counts today, and whether the
-- deployment is paused.
--
-- It takes no argument at all, so nothing a caller sends can change what it
-- reveals (threat 111). The user is auth.uid() and nothing else; with no user
-- it returns no row. It returns the caller's own three token counts for the
-- UTC day, which they can read from their own usage row anyway, and one bit
-- about the deployment: whether the worker recorded today that its ceiling is
-- reached. The app turns the counts into dollars against the user's ceiling
-- with its own settings (src/lib/budget/status.ts). It runs with its owner's
-- rights only to read that bit.
-- ---------------------------------------------------------------------------
create function public.ai_budget_for_me()
returns table (input_tokens bigint, output_tokens bigint, embedding_tokens bigint, deployment_paused boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_day date := (pg_catalog.now() at time zone 'utc')::date;
begin
  if v_uid is null then
    return;
  end if;
  return query
    select coalesce(sum(u.ai_input_tokens), 0)::bigint,
           coalesce(sum(u.ai_output_tokens), 0)::bigint,
           coalesce(sum(u.embedding_tokens), 0)::bigint,
           exists (select 1 from private.deployment_pauses p where p.day = v_day)
      from public.usage u
     where u.user_id = v_uid and u.day = v_day;
end;
$$;

-- The service role gets nothing: it has no auth.uid().
revoke execute on function public.ai_budget_for_me()
  from public, anon, authenticated, service_role;
grant execute on function public.ai_budget_for_me()
  to authenticated;
