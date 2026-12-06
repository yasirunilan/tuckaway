-- The daily AI ceiling (USE-38).
--
-- The ceiling is money, worked out from the token counters that usage already
-- keeps: describe input, describe output, and embeddings (items and search
-- queries use the same embed model). The prices and the two ceilings are
-- settings of the app, passed in on every check; nothing about them is
-- stored. Spend is summed over today's UTC rows only, for the user's own row
-- and over every row of the day.
--
-- No table is created. Signed-in users keep exactly the privileges on usage
-- they had: they read their own row and write nothing.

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
-- private.ai_budget: today's spend against the two ceilings.
--
-- Spend is tokens times price, in US dollars, with prices per million
-- tokens. Pending tokens (spent by a job but not written yet) count toward
-- both totals. `spend >= ceiling` means stop, so a ceiling of 0 stops paid
-- calls even when every price is 0.
--
-- It returns the verdict and the user's own spend, never a row, an id or
-- another account's figure. It takes no locks: it is a read, made before a
-- call, and the overshoot that allows is stated in threat 110.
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
returns table (verdict text, user_spent numeric)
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

  verdict := case
    when v_user + v_pending >= p_user_ceiling then 'user'
    when v_all + v_pending >= p_deployment_ceiling then 'deployment'
    else 'open'
  end;
  user_spent := v_user;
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
language sql
stable
security invoker
set search_path = ''
as $$
  select b.verdict
    from private.ai_budget(p_user_id, p_pending_input, p_pending_output, p_pending_embed,
                           p_price_input, p_price_output, p_price_embed,
                           p_user_ceiling, p_deployment_ceiling) b;
$$;

revoke execute on function public.ai_budget_for_job(uuid, bigint, bigint, bigint, numeric, numeric, numeric, numeric, numeric)
  from public, anon, authenticated;
grant execute on function public.ai_budget_for_job(uuid, bigint, bigint, bigint, numeric, numeric, numeric, numeric, numeric)
  to service_role;

-- ---------------------------------------------------------------------------
-- ai_budget_for_me: the signed-in user's own spend today and the verdict.
--
-- It runs with its owner's rights because it must sum rows the caller cannot
-- see. It takes no user: the user is auth.uid() and nothing else, and with no
-- user it returns no row. It returns the caller's own spend and the verdict,
-- never the deployment's total. The ceilings are the caller's to pass, so a
-- caller who tries many can narrow down the deployment's total from the
-- verdict alone (threat 111, awaiting the owner's decision).
-- ---------------------------------------------------------------------------
create function public.ai_budget_for_me(
  p_price_input        numeric,
  p_price_output       numeric,
  p_price_embed        numeric,
  p_user_ceiling       numeric,
  p_deployment_ceiling numeric
)
returns table (verdict text, spent_usd numeric)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return;
  end if;
  return query
    select b.verdict, b.user_spent
      from private.ai_budget(v_uid, 0, 0, 0,
                             p_price_input, p_price_output, p_price_embed,
                             p_user_ceiling, p_deployment_ceiling) b;
end;
$$;

-- The service role gets nothing: it has no auth.uid().
revoke execute on function public.ai_budget_for_me(numeric, numeric, numeric, numeric, numeric)
  from public, anon, authenticated, service_role;
grant execute on function public.ai_budget_for_me(numeric, numeric, numeric, numeric, numeric)
  to authenticated;
