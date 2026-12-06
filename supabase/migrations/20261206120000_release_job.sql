-- release_job: put a claimed job back in the queue for a reason that is not
-- the item's fault (USE-37).
--
-- fail_job counts every failure against the job's attempts and picks its own
-- wait. Two answers from an AI provider need something else:
--   * a wrong setting (key, model name, permission, account) says nothing
--     about the item: every call with that setting fails, whatever the item.
--     The job goes back with the attempt its claim counted, so a mistake in
--     the settings never fails anything the owner saved;
--   * a busy provider can say how long to wait. That failure is an attempt
--     like any other, so a provider that stays busy still ends in "failed",
--     but the job is not due again before the wait it asked for.
--
-- A fourth function that changes a job, with the rules of the other three:
-- it writes only while the caller holds the job's lock token, matches the job
-- on (id, user_id) in every statement, locks the item before the job, and
-- only the service role may call it.

create function public.release_job(
  p_job_id             uuid,
  p_user_id            uuid,
  p_lock_token         uuid,
  p_error_code         text,
  p_give_back_attempt  boolean,
  p_not_before_seconds integer,
  p_ai_input_tokens    bigint,
  p_ai_output_tokens   bigint,
  p_embedding_tokens   bigint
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
begin
  if p_give_back_attempt is null then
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
    -- The claim counted an attempt; this gives it back. The job never fails
    -- here, however often it is released.
    update public.jobs j
       set status = 'queued', attempts = greatest(j.attempts - 1, 0),
           run_after = pg_catalog.now() + v_hold,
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

-- The explicit revoke from public is required: every role may execute a new
-- function unless it is taken away.
revoke execute on function public.release_job(uuid, uuid, uuid, text, boolean, integer, bigint, bigint, bigint)
  from public, anon, authenticated;
grant execute on function public.release_job(uuid, uuid, uuid, text, boolean, integer, bigint, bigint, bigint)
  to service_role;
