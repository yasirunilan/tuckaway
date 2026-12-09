-- USE-100: a daily AI ceiling for the whole app.
--
-- Until now each account had its own daily ceiling (USE-38) and nothing
-- limited the total. The whole app now has one too, a Vercel setting
-- (`AI_DAILY_CEILING_APP_USD`, blank $1.00) that the worker passes in, as it
-- passes the per-account one.
--
--   * ai_admit_job: the worker's check just before a paid call. It answers
--     for one job of one user, and sums every account's spend today only to
--     return a verdict (the owner's answer 6 of 9 December 2026: within rule
--     2 as written). Admissions are made one at a time, and admitted jobs
--     still running are the reservations: a job is admitted only while
--     today's spend, with R for every other admitted job still running, stays
--     under the ceiling. The sum and the count are one statement, so they
--     share one snapshot. When the room left is taken, everyone is told, as
--     at the ceiling.
--   * ai_check_app: the same reading of the whole app, made by a run after a
--     round in which a job spent, so the screens learn of the ceiling as soon
--     as the last spend lands.
--   * private.ai_credit_events gains what those two saw, on the row of the
--     job's own user (no new table; threat 111 is the precedent), and when the
--     AI Gateway's own daily budget last refused a call (`quota_at`, the
--     owner's decision of 9 December 2026).
--   * ai_budget_for_me gains three bits: the app's ceiling is reached, its
--     80% line holds imports back (the owner's answer 4), and the gateway's
--     budget refused. Never a total.
--   * record_search_embedding, the one usage writer a signed-in person can
--     call, is bounded so that it cannot be used to reach the app's ceiling
--     and pause reading for everyone (threat 204).

-- ---------------------------------------------------------------------------
-- What admissions saw, per user row.
--
-- `app_level`: 0 under 80% of the app's ceiling, 1 at 80% or more, 2 at the
-- ceiling, as the latest admission or check made for this user's job found
-- it, at `app_checked_at`. `app_held_at`: the latest time one found level 2;
-- it is kept when later checks find less, so the owner's warning (USE-108)
-- can count the days the ceiling was reached. `quota_at`: the latest time a
-- call for this user was refused by the AI Gateway's own daily budget (402
-- `quota_for_entity_exceeded`).
-- ---------------------------------------------------------------------------
alter table private.ai_credit_events
  add column app_level      smallint check (app_level between 0 and 2),
  add column app_checked_at timestamptz,
  add column app_held_at    timestamptz,
  add column quota_at       timestamptz;

alter table private.ai_credit_events
  add constraint ai_credit_events_app_level_dated check ((app_level is null) = (app_checked_at is null));

-- The whole app's spend for a day is summed across accounts.
create index usage_day_idx on public.usage (day);

-- ---------------------------------------------------------------------------
-- private.ai_app_level: what the whole app's spend today, with `p_pending`
-- units more, is against the ceiling: 0, 1 or 2 (see above). Units are
-- dollars × 1,000,000, exact, as in ai_budget_for_job.
-- ---------------------------------------------------------------------------
create function private.ai_app_level(p_units numeric, p_app_ceiling numeric)
returns smallint
language sql
immutable
set search_path = ''
as $$
  select case
           when p_units >= p_app_ceiling * 1000000 then 2
           when p_units >= p_app_ceiling * 800000 then 1
           else 0
         end::smallint;
$$;

revoke execute on function private.ai_app_level(numeric, numeric) from public, anon, authenticated;
grant execute on function private.ai_app_level(numeric, numeric) to service_role;

-- ---------------------------------------------------------------------------
-- private.record_ai_app_level: writes what was seen on the user's own row.
-- ---------------------------------------------------------------------------
create function private.record_ai_app_level(p_user_id uuid, p_level smallint)
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into private.ai_credit_events as e (user_id, app_level, app_checked_at, app_held_at)
  values (p_user_id, p_level, pg_catalog.clock_timestamp(), case when p_level = 2 then pg_catalog.clock_timestamp() end)
  on conflict (user_id) do update
    set app_level = excluded.app_level,
        app_checked_at = excluded.app_checked_at,
        app_held_at = coalesce(excluded.app_held_at, e.app_held_at)
    where e.user_id = p_user_id;
$$;

revoke execute on function private.record_ai_app_level(uuid, smallint) from public, anon, authenticated;
grant execute on function private.record_ai_app_level(uuid, smallint) to service_role;

-- ---------------------------------------------------------------------------
-- jobs.admitted_lock: the lock token of the claim that ai_admit_job admitted.
--
-- A job reserves R from the moment it is admitted until its claim ends: while
-- it is `running` and this equals its `lock_token`. A job claimed and not yet
-- admitted reserves nothing, so two jobs claimed together no longer hold each
-- other back (QA's finding on PR #116). A new claim gives the job a new lock
-- token, so an old admission never counts again; nothing has to clear it.
-- Users have no privilege on jobs (tests/db/catalog.test.ts).
-- ---------------------------------------------------------------------------
alter table public.jobs add column admitted_lock uuid;

-- ---------------------------------------------------------------------------
-- ai_admit_job: whether the worker may make a paid call for this job now.
--
-- Admissions take one transaction lock, so they are made one at a time: each
-- sees every admission before it. Answers, in this order:
--   `stale`          the job is not this claim's (lock lost, or ids that do
--                    not belong together). Nothing is written.
--   `user`           the job's own user is at `p_user_ceiling` (the worker
--                    sends 80% of it for an imported image), as
--                    ai_budget_for_job answers.
--   `app`            the whole app's spend today is at its ceiling.
--   `app_busy`       under it, but not with every other admitted job still
--                    running counted at `p_reserve`, the most one job can
--                    spend: the room left is taken. It is told as the ceiling
--                    reached (level 2), so every user sees the pause.
--   `app_background` a background job (priority 1: an imported image or an
--                    embed-only job), and spend with the reservations is at
--                    80% of the ceiling.
--   `open`           admitted: the job now reserves R until its claim ends.
--
-- Why this bounds the total: a job makes no paid call before it is admitted,
-- and an admitted job holds `running` until the statement that writes its
-- spend to `usage` ends it. Each admission counted every earlier admitted job
-- still running at R, and the spend of every one that ended. So the day's
-- spend stays under ceiling + R. The spend and the count are read in one
-- statement, one snapshot, so a job that ends while they are read is either
-- still counted at R or its spend is in the sum, never neither. A dead
-- worker's admitted job counts until its lock is reclaimed.
--
-- Rule 2: every read and write about a user names `p_user_id`, the job's own
-- user. The sum over all accounts leaves only as the verdict.
-- ---------------------------------------------------------------------------
create function public.ai_admit_job(
  p_user_id        uuid,
  p_job_id         uuid,
  p_lock_token     uuid,
  p_pending_input  bigint,
  p_pending_output bigint,
  p_pending_embed  bigint,
  p_price_input    numeric,
  p_price_output   numeric,
  p_price_embed    numeric,
  p_user_ceiling   numeric,
  p_app_ceiling    numeric,
  p_reserve        numeric
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  -- The UTC date, from the clock: current_date follows the session's time zone.
  v_day      date := (pg_catalog.now() at time zone 'utc')::date;
  v_priority smallint;
  v_pending  numeric;
  v_user     numeric;
  v_app      numeric;
  v_others   bigint;
  v_spent    smallint;
  v_level    smallint;
begin
  if p_user_id is null or p_job_id is null or p_lock_token is null
     or p_pending_input is null or p_pending_output is null or p_pending_embed is null
     or p_pending_input < 0 or p_pending_output < 0 or p_pending_embed < 0
     or p_price_input is null or p_price_output is null or p_price_embed is null
     or p_price_input < 0 or p_price_output < 0 or p_price_embed < 0
     or p_price_input > 1000 or p_price_output > 1000 or p_price_embed > 1000
     or p_user_ceiling is null or p_user_ceiling < 0 or p_user_ceiling > 1000
     or p_app_ceiling is null or p_app_ceiling < 0 or p_app_ceiling > 1000
     or p_reserve is null or p_reserve < 0 or p_reserve > 1000 then
    raise exception 'ai_admit_job: invalid arguments' using errcode = '22023';
  end if;

  -- One admission at a time. Held to the end of the call's transaction, a
  -- few milliseconds; the statement below takes its snapshot after it.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tuckaway.ai_admit_job'));

  v_pending := p_pending_input * p_price_input
             + p_pending_output * p_price_output
             + p_pending_embed * p_price_embed;

  -- One statement: the job, its user's spend, the whole app's spend and the
  -- other admitted jobs still running, all from one snapshot.
  select j.priority,
         coalesce((select sum(u.ai_input_tokens * p_price_input
                            + u.ai_output_tokens * p_price_output
                            + u.embedding_tokens * p_price_embed)
                     from public.usage u
                    where u.user_id = p_user_id and u.day = v_day), 0),
         coalesce((select sum(u.ai_input_tokens * p_price_input
                            + u.ai_output_tokens * p_price_output
                            + u.embedding_tokens * p_price_embed)
                     from public.usage u
                    where u.day = v_day), 0),
         (select count(*)
            from public.jobs o
           where o.status = 'running' and o.admitted_lock = o.lock_token and o.id <> p_job_id)
    into v_priority, v_user, v_app, v_others
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id
     and j.status = 'running' and j.lock_token = p_lock_token;

  if not found then
    return 'stale';
  end if;

  if v_user + v_pending >= p_user_ceiling * 1000000 then
    return 'user';
  end if;

  v_app := v_app + v_pending;
  -- What the spend alone reaches, and what it reaches with the reservations.
  v_spent := private.ai_app_level(v_app, p_app_ceiling);
  v_level := private.ai_app_level(v_app + p_reserve * 1000000 * v_others, p_app_ceiling);
  perform private.record_ai_app_level(p_user_id, v_level);

  if v_level = 2 then
    return case when v_spent = 2 then 'app' else 'app_busy' end;
  end if;
  if v_priority = 1 and v_level >= 1 then
    return 'app_background';
  end if;

  update public.jobs j
     set admitted_lock = p_lock_token
   where j.id = p_job_id and j.user_id = p_user_id and j.lock_token = p_lock_token;
  return 'open';
end;
$$;

revoke execute on function public.ai_admit_job(uuid, uuid, uuid, bigint, bigint, bigint, numeric, numeric, numeric, numeric, numeric, numeric)
  from public, anon, authenticated;
grant execute on function public.ai_admit_job(uuid, uuid, uuid, bigint, bigint, bigint, numeric, numeric, numeric, numeric, numeric, numeric)
  to service_role;

-- ---------------------------------------------------------------------------
-- ai_check_app: the whole app's level today, written on the row of the user
-- whose job just spent, and returned: `open`, `app_background` or `app`. It
-- counts admitted jobs still running at `p_reserve`, as an admission does, so
-- the level it writes is the one the next admission would find. No job, so
-- no lock: the run calls it after the spend is written. For a user deleted
-- meanwhile the write fails, as record_ai_credit's does, and the run says so
-- in its log.
-- ---------------------------------------------------------------------------
create function public.ai_check_app(
  p_user_id      uuid,
  p_price_input  numeric,
  p_price_output numeric,
  p_price_embed  numeric,
  p_app_ceiling  numeric,
  p_reserve      numeric
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_day   date := (pg_catalog.now() at time zone 'utc')::date;
  v_app    numeric;
  v_others bigint;
  v_level  smallint;
begin
  if p_user_id is null
     or p_price_input is null or p_price_output is null or p_price_embed is null
     or p_price_input < 0 or p_price_output < 0 or p_price_embed < 0
     or p_price_input > 1000 or p_price_output > 1000 or p_price_embed > 1000
     or p_app_ceiling is null or p_app_ceiling < 0 or p_app_ceiling > 1000
     or p_reserve is null or p_reserve < 0 or p_reserve > 1000 then
    raise exception 'ai_check_app: invalid arguments' using errcode = '22023';
  end if;
  -- One statement, one snapshot, as in ai_admit_job.
  select coalesce((select sum(u.ai_input_tokens * p_price_input
                            + u.ai_output_tokens * p_price_output
                            + u.embedding_tokens * p_price_embed)
                     from public.usage u
                    where u.day = v_day), 0),
         (select count(*)
            from public.jobs o
           where o.status = 'running' and o.admitted_lock = o.lock_token)
    into v_app, v_others;

  v_level := private.ai_app_level(v_app + p_reserve * 1000000 * v_others, p_app_ceiling);
  perform private.record_ai_app_level(p_user_id, v_level);
  return case v_level when 2 then 'app' when 1 then 'app_background' else 'open' end;
end;
$$;

revoke execute on function public.ai_check_app(uuid, numeric, numeric, numeric, numeric, numeric)
  from public, anon, authenticated;
grant execute on function public.ai_check_app(uuid, numeric, numeric, numeric, numeric, numeric)
  to service_role;

-- ---------------------------------------------------------------------------
-- record_ai_quota: a call for this user was refused by the AI Gateway's own
-- daily budget. For the job's own user only (rule 2), like record_ai_credit.
-- ---------------------------------------------------------------------------
create function public.record_ai_quota(p_user_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_user_id is null then
    raise exception 'record_ai_quota: invalid arguments' using errcode = '22023';
  end if;
  insert into private.ai_credit_events as e (user_id, quota_at)
  values (p_user_id, pg_catalog.clock_timestamp())
  on conflict (user_id) do update
    set quota_at = excluded.quota_at
    where e.user_id = p_user_id;
end;
$$;

revoke execute on function public.record_ai_quota(uuid) from public, anon, authenticated;
grant execute on function public.record_ai_quota(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- ai_budget_for_me, with three more bits. Still no argument, still the
-- caller's own three counts and nothing of anyone else's but bits:
--   `app_paused`        the latest admission or check of today, for any
--                       user, found the app at its ceiling;
--   `app_held_imports`  it found the app at 80% or more;
--   `app_quota`         the AI Gateway's daily budget refused a call today,
--                       later than any job last went through fully.
-- A raised ceiling clears the first two at the next admission, and every
-- one of them ends with the UTC day. The return type changes, so the
-- function is dropped and created again, with its grants.
-- ---------------------------------------------------------------------------
drop function public.ai_budget_for_me();

create function public.ai_budget_for_me()
returns table (
  input_tokens     bigint,
  output_tokens    bigint,
  embedding_tokens bigint,
  credit_out       boolean,
  app_paused       boolean,
  app_held_imports boolean,
  app_quota        boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_day   date := (pg_catalog.now() at time zone 'utc')::date;
  v_start timestamptz := (pg_catalog.now() at time zone 'utc')::date::timestamp at time zone 'utc';
  v_out   boolean;
  v_quota boolean;
  v_level smallint;
begin
  if v_uid is null then
    return;
  end if;
  select coalesce(max(e.out_at) > coalesce(max(e.ok_at), '-infinity'::timestamptz), false),
         coalesce(max(e.quota_at) >= v_start and max(e.quota_at) > coalesce(max(e.ok_at), '-infinity'::timestamptz), false)
    into v_out, v_quota
    from private.ai_credit_events e;
  select e.app_level
    into v_level
    from private.ai_credit_events e
   where e.app_checked_at >= v_start
   order by e.app_checked_at desc
   limit 1;
  return query
    select coalesce(sum(u.ai_input_tokens), 0)::bigint,
           coalesce(sum(u.ai_output_tokens), 0)::bigint,
           coalesce(sum(u.embedding_tokens), 0)::bigint,
           v_out,
           coalesce(v_level = 2, false),
           coalesce(v_level >= 1, false),
           v_quota
      from public.usage u
     where u.user_id = v_uid and u.day = v_day;
end;
$$;

-- The service role gets nothing: it has no auth.uid().
revoke execute on function public.ai_budget_for_me()
  from public, anon, authenticated, service_role;
grant execute on function public.ai_budget_for_me()
  to authenticated;

-- ---------------------------------------------------------------------------
-- record_search_embedding, bounded (threat 204). A query is at most 200
-- characters, well under 1,000 tokens; the app never sends more. More than
-- 1,000 tokens in one call, or a call after 1,000 today, is refused and adds
-- nothing. One account can then add at most about $0.02 a day at the default
-- embed price. Everything else is as before: no user argument, the caller's
-- own row for the UTC day, only adding.
-- ---------------------------------------------------------------------------
create or replace function public.record_search_embedding(p_tokens integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_max_tokens constant integer := 1000;
  c_max_calls  constant integer := 1000;
  v_uid    uuid := auth.uid();
  v_tokens integer := greatest(coalesce(p_tokens, 0), 0);
  v_rows   integer;
begin
  if v_uid is null then
    return;
  end if;
  if v_tokens > c_max_tokens then
    raise exception 'record_search_embedding: too many tokens' using errcode = '22023';
  end if;

  insert into public.usage as u (user_id, day, search_embeddings, embedding_tokens)
  values (v_uid, (pg_catalog.now() at time zone 'utc')::date, 1, v_tokens)
  on conflict (user_id, day) do update
    set search_embeddings = u.search_embeddings + 1,
        embedding_tokens = u.embedding_tokens + excluded.embedding_tokens
    where u.search_embeddings < c_max_calls;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    raise exception 'record_search_embedding: daily limit reached' using errcode = '54000';
  end if;
end;
$$;

revoke execute on function public.record_search_embedding(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.record_search_embedding(integer)
  to authenticated;
