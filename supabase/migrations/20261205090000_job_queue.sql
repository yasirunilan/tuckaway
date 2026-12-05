-- Job queue: claiming, finishing and failing jobs.
--
-- Three functions own every state change of a job. Only the service role may
-- call them (see docs/ARCHITECTURE.md, section 2):
--   * claim_jobs hands out work and a fresh lock token per claim
--   * complete_enrich_job and fail_job write only when the caller still holds
--     that token, so a worker that lost its lock cannot write anything
--   * each one matches the job on (id, user_id), never on id alone

-- Nothing has set these columns before this migration. The two statements
-- below only make sure the new checks can be added to a database that was
-- edited by hand.
update public.jobs
   set status = 'queued', locked_at = null
 where status = 'running';
update public.jobs
   set last_error = 'internal'
 where last_error is not null and last_error !~ '^[a-z_]{1,40}$';

alter table public.jobs add column lock_token uuid;

alter table public.jobs add constraint jobs_running_is_locked check (
  status <> 'running' or (locked_at is not null and lock_token is not null)
);

-- Only fixed error codes fit. Item content or a provider's error message
-- cannot be stored here by mistake.
alter table public.jobs add constraint jobs_last_error_is_code check (
  last_error ~ '^[a-z_]{1,40}$'
);

create index jobs_running_idx on public.jobs (locked_at) where status = 'running';

-- ---------------------------------------------------------------------------
-- claim_jobs: take up to p_limit due jobs, within the global and per-user caps
-- ---------------------------------------------------------------------------
create function public.claim_jobs(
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
  -- hung. Out of attempts: the job and its item fail.
  with dead as (
    update public.jobs j
       set status = 'failed', locked_at = null, lock_token = null, last_error = 'timed_out'
     where j.status = 'running' and j.locked_at < v_cutoff and j.attempts >= j.max_attempts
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
   where j.status = 'running' and j.locked_at < v_cutoff;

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
  chosen as (
    -- Ordering by position first serves users round-robin: everyone's oldest
    -- job comes before anyone's second.
    select r.id
      from ranked r
      left join running u on u.user_id = r.user_id
     where r.position <= p_per_user_max - coalesce(u.n, 0)
     order by r.position, r.run_after, r.id
     limit v_room
  ),
  locked as (
    select j.id
      from public.jobs j
     where j.id in (select c.id from chosen c) and j.status = 'queued'
       for update skip locked
  )
  -- Attempts are counted here, at claim time, so a job that crashes its
  -- worker still runs out of attempts.
  update public.jobs j
     set status = 'running',
         locked_at = pg_catalog.clock_timestamp(),
         lock_token = pg_catalog.gen_random_uuid(),
         attempts = j.attempts + 1
    from locked l
   where j.id = l.id
  returning j.id, j.user_id, j.item_id, j.kind, j.attempts, j.max_attempts, j.lock_token;
end;
$$;

-- ---------------------------------------------------------------------------
-- Shared by the two functions below: add token counts to today's usage row.
-- ---------------------------------------------------------------------------
create function private.add_ai_usage(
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
  select p_user_id, current_date,
         greatest(coalesce(p_ai_input_tokens, 0), 0),
         greatest(coalesce(p_ai_output_tokens, 0), 0),
         greatest(coalesce(p_embedding_tokens, 0), 0)
   where greatest(coalesce(p_ai_input_tokens, 0), coalesce(p_ai_output_tokens, 0), coalesce(p_embedding_tokens, 0)) > 0
  on conflict (user_id, day) do update
    set ai_input_tokens  = public.usage.ai_input_tokens  + excluded.ai_input_tokens,
        ai_output_tokens = public.usage.ai_output_tokens + excluded.ai_output_tokens,
        embedding_tokens = public.usage.embedding_tokens + excluded.embedding_tokens;
$$;

-- ---------------------------------------------------------------------------
-- complete_enrich_job: store the result and finish the job, all or nothing
--
-- There is no item parameter on purpose. The item always comes from the job
-- row, so a caller cannot attach content to any other item.
-- ---------------------------------------------------------------------------
create function public.complete_enrich_job(
  p_job_id           uuid,
  p_user_id          uuid,
  p_lock_token       uuid,
  p_store_content    boolean,
  p_title            text,
  p_summary          text,
  p_item_type        text,
  p_tags             text[],
  p_extracted_text   text,
  p_model            text,
  p_embedding        double precision[],
  p_embedding_model  text,
  p_ai_input_tokens  bigint,
  p_ai_output_tokens bigint,
  p_embedding_tokens bigint
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_job public.jobs%rowtype;
begin
  select * into v_job
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id
     for update;

  if not found
     or v_job.status <> 'running'
     or v_job.kind <> 'enrich'
     or v_job.lock_token is distinct from p_lock_token then
    return false;
  end if;

  if coalesce(p_store_content, false) then
    insert into public.item_content (item_id, user_id, title, summary, item_type, tags, extracted_text, model)
    values (v_job.item_id, v_job.user_id, p_title, p_summary, p_item_type, coalesce(p_tags, '{}'), p_extracted_text, p_model)
    on conflict (item_id) do update
      set title = excluded.title,
          summary = excluded.summary,
          item_type = excluded.item_type,
          tags = excluded.tags,
          extracted_text = excluded.extracted_text,
          model = excluded.model
      where public.item_content.user_id = excluded.user_id;
  end if;

  if p_embedding is not null then
    insert into public.item_embeddings (item_id, user_id, model, dimensions, embedding)
    values (v_job.item_id, v_job.user_id, p_embedding_model, pg_catalog.cardinality(p_embedding), p_embedding::extensions.vector)
    on conflict (item_id, model) do update
      set dimensions = excluded.dimensions,
          embedding = excluded.embedding
      where public.item_embeddings.user_id = excluded.user_id;
  end if;

  update public.items i
     set status = 'ready'
   where i.id = v_job.item_id and i.user_id = v_job.user_id;

  perform private.add_ai_usage(v_job.user_id, p_ai_input_tokens, p_ai_output_tokens, p_embedding_tokens);

  update public.jobs j
     set status = 'done', locked_at = null, lock_token = null, last_error = null
   where j.id = v_job.id and j.user_id = v_job.user_id;

  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- fail_job: back off and retry, or give up and mark the item failed
-- ---------------------------------------------------------------------------
create function public.fail_job(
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
  v_job  public.jobs%rowtype;
  v_wait interval;
begin
  select * into v_job
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id
     for update;

  if not found
     or v_job.status <> 'running'
     or v_job.lock_token is distinct from p_lock_token then
    return 'stale';
  end if;

  -- Tokens spent in a failed attempt are still spend.
  perform private.add_ai_usage(v_job.user_id, p_ai_input_tokens, p_ai_output_tokens, p_embedding_tokens);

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

-- ---------------------------------------------------------------------------
-- Privileges
--
-- The explicit revoke from public is required. The schema's default
-- privileges cannot remove the built-in right of every role to execute a new
-- function; they can only add to it.
-- ---------------------------------------------------------------------------
revoke execute on function public.claim_jobs(integer, integer, integer, integer, text[])
  from public, anon, authenticated;
revoke execute on function public.complete_enrich_job(uuid, uuid, uuid, boolean, text, text, text, text[], text, text, double precision[], text, bigint, bigint, bigint)
  from public, anon, authenticated;
revoke execute on function public.fail_job(uuid, uuid, uuid, text, boolean, bigint, bigint, bigint)
  from public, anon, authenticated;
revoke execute on function private.add_ai_usage(uuid, bigint, bigint, bigint)
  from public, anon, authenticated;

grant execute on function public.claim_jobs(integer, integer, integer, integer, text[])
  to service_role;
grant execute on function public.complete_enrich_job(uuid, uuid, uuid, boolean, text, text, text, text[], text, text, double precision[], text, bigint, bigint, bigint)
  to service_role;
grant execute on function public.fail_job(uuid, uuid, uuid, text, boolean, bigint, bigint, bigint)
  to service_role;
grant execute on function private.add_ai_usage(uuid, bigint, bigint, bigint)
  to service_role;
