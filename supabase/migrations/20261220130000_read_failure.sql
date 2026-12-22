-- Why an item couldn't be read is kept on the item, and Try again is queued
-- only when another try could work (USE-207, decisions 184 to 186, threats
-- 267 to 269).
--
--   * private.read_failure: sorts a job's fixed failure code, with its attempt
--     count, into one of six values, or none
--   * items.read_failure: the value of the item's final failure, or none,
--     with two checks: one of the six values, and only on a failed item
--   * fail_job: writes the value with the item's final failure
--   * retry_item: answers not_retryable for the five final values, from the
--     item under its lock, and clears the value when it queues
--   * the backfill: each item that failed before this change gets the value
--     of its newest reading's code
--
-- The value is not content (rule 8): it is one of six words chosen by
-- Tuckaway's code, like `status`, and holds nothing the person saved and
-- nothing a site sent. No status number, header, page text or address is
-- stored (threat 30). The owner reads it through the existing select grant
-- and row policy on items; no insert or update grant names it, so only these
-- two functions write it (threat 268).
--
-- What fail_job and retry_item take and answer doesn't change. The app before
-- USE-207 keeps working on this database: it doesn't read the column, and the
-- codes its fetcher stores, `http_status` included, are sorted the same way
-- older ones are. The app of USE-207 reads the column, so the owner pushes
-- this first, from the pull request's branch, then merges (README, the
-- USE-207 upgrade note).
--
-- Lock order is unchanged: fail_job takes the item, then the job; retry_item
-- takes the account's lock (shared), then the item, then the usage row.
--
-- Rollback: deploy the app before USE-207, which neither reads nor needs the
-- column; the database can stay.

-- ---------------------------------------------------------------------------
-- read_failure: one sorting, for fail_job and the backfill
--
-- From the fixed codes of the page fetcher (src/lib/fetcher/types.ts) and the
-- worker (src/lib/worker/errors.ts). Any other code gives null: a failure on
-- Tuckaway's own side (the AI provider, a job's time limit, storage), or an
-- older `timeout`, which could have been the page's own time limit. The item
-- then keeps today's words and Try again. tests/db/read-failure.test.ts sorts
-- every code the app has, and fails the type check when one is added without
-- a place here.
--
--   refused      the site said no: 401, 403, 407, 451, or a status the
--                fetcher neither reads nor follows (`http_other`); more
--                than five redirects or a loop; a broken redirect; a TLS
--                fault
--   gone         the site said nothing is there: 404, 410
--   unsupported  a link's answer is not a web page or plain text, or uses a
--                compression the fetcher can't undo; an image Tuckaway
--                doesn't read, with too many pixels, or too large
--   not_allowed  an address Tuckaway never opens: a private or local
--                network (by name, by number or by what the name resolves
--                to), an unusual port, another scheme, credentials, or an
--                address that isn't valid
--   missing      nothing to read: a link without an address, an image whose
--                file is gone or won't open, an empty note
--   unreachable  after the automatic tries: no full answer in time, the name
--                didn't resolve, the connection failed, or the site was busy
--                (408, 425, 429, 5xx)
--
-- An older `http_status` stood for every status (decision 186). One that
-- failed before its job's last attempt wasn't 408, 425, 429 or 5xx, which
-- are put back in the queue, so it is one the rules above make final:
-- `refused`, whose words are true of a missing page too. One that failed on
-- the last attempt can't be told apart, and gets `unreachable`, with Try
-- again. The app before USE-207 still stores it, so fail_job sorts it this
-- way too.
-- ---------------------------------------------------------------------------
create function private.read_failure(p_code text, p_attempts integer, p_max_attempts integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_code = 'http_status' then
      case when p_attempts < p_max_attempts then 'refused' else 'unreachable' end
    when p_code in ('http_refused', 'http_other', 'too_many_redirects', 'bad_redirect', 'tls_failed') then 'refused'
    when p_code = 'http_not_found' then 'gone'
    when p_code in ('unsupported_content_type', 'unsupported_encoding',
                    'not_an_image', 'too_many_pixels', 'file_too_large') then 'unsupported'
    when p_code in ('blocked_address', 'invalid_url', 'scheme_not_allowed',
                    'credentials_not_allowed', 'port_not_allowed') then 'not_allowed'
    when p_code in ('missing_url', 'empty_note', 'missing_file', 'file_missing',
                    'file_outside_folder', 'unreadable') then 'missing'
    when p_code in ('http_unavailable', 'page_timeout', 'dns_failed', 'connection_failed') then 'unreachable'
  end
$$;

revoke execute on function private.read_failure(text, integer, integer) from public, anon, authenticated;
-- fail_job runs with its caller's rights, and the worker calls it with the
-- service role.
grant execute on function private.read_failure(text, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- items.read_failure
--
-- No grant or policy changes: the existing `grant select on public.items to
-- authenticated` and the own-rows policy let the owner read it, and no column
-- grant for insert or update names it.
-- ---------------------------------------------------------------------------
alter table public.items
  add column read_failure text,
  add constraint items_read_failure_known
    check (read_failure in ('refused', 'gone', 'unsupported', 'not_allowed', 'missing', 'unreachable')),
  add constraint items_read_failure_only_failed
    check (read_failure is null or status = 'failed');

-- ---------------------------------------------------------------------------
-- fail_job: from 20261208060000_embed_missing_vectors.sql, the newest, with
-- the item's final failure also writing why it couldn't be read.
--
-- The retry path and the "don't analyze" path leave the value alone: the
-- item is waiting, or ready, and has none.
-- ---------------------------------------------------------------------------
create or replace function public.fail_job(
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
  v_item_id uuid;
  v_skip_ai boolean;
  v_job     public.jobs%rowtype;
  v_wait    interval;
begin
  select j.item_id into v_item_id
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id;
  if not found then
    return 'stale';
  end if;

  -- Item before job, as in complete_enrich_job. The lock makes the owner's
  -- sweep wait, so the value read here is the value at commit.
  select i.skip_ai into v_skip_ai
    from public.items i
   where i.id = v_item_id and i.user_id = p_user_id
     for update;

  select * into v_job
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id
     for update;

  if not found
     or v_job.status <> 'running'
     or v_job.kind <> 'enrich'
     or v_job.lock_token is distinct from p_lock_token then
    return 'stale';
  end if;

  -- Tokens spent in a failed attempt are still spend.
  perform private.add_ai_usage(v_job.user_id, p_ai_input_tokens, p_ai_output_tokens, p_embedding_tokens);

  if v_skip_ai then
    update public.jobs j
       set status = 'done', locked_at = null, lock_token = null, last_error = 'not_analyzed'
     where j.id = v_job.id and j.user_id = v_job.user_id;
    update public.items i
       set status = 'ready'
     where i.id = v_job.item_id and i.user_id = v_job.user_id;
    return 'not_analyzed';
  end if;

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

  -- Why it couldn't be read, sorted from the same fixed code the job keeps,
  -- with the attempt it failed on (USE-207). A code with no place in the
  -- sorting leaves none.
  update public.items i
     set status = 'failed',
         read_failure = private.read_failure(p_error_code, v_job.attempts, v_job.max_attempts)
   where i.id = v_job.item_id and i.user_id = v_job.user_id;

  return 'failed';
end;
$$;

-- create or replace keeps the grants; they are stated again so this file
-- reads complete.
revoke execute on function public.fail_job(uuid, uuid, uuid, text, boolean, bigint, bigint, bigint)
  from public, anon, authenticated;
grant execute on function public.fail_job(uuid, uuid, uuid, text, boolean, bigint, bigint, bigint)
  to service_role;

-- ---------------------------------------------------------------------------
-- retry_item: from 20261207010000_skip_ai_covers_waiting.sql, the newest,
-- deciding by the item's own value instead of its newest job's code.
--
-- The same seven fixed words:
--   queued           a new job was queued and the item is pending again,
--                    with no value
--   already_pending  the item is waiting already; nothing was written
--   ready            the item is ready; nothing was written
--   not_retryable    "don't analyze", or a final value: refused, gone,
--                    unsupported, not_allowed or missing. Nothing is written
--                    or counted, and the value stays
--   setting_on       "Don't analyze new items" is on: nothing is sent to an
--                    AI provider while it is (the owner's decision of
--                    6 December 2026). Nothing is written or counted.
--   limit            the item's or the account's retry limit is reached
--   not_found        no such item for the caller (or no caller)
--
-- `not_retryable` comes before `setting_on`, so the page never suggests that
-- turning the setting off would help an item that cannot be read. Another
-- account's item is `not_found` first, so the answer never reveals that
-- account's setting or value.
--
-- The value is read with the item, under its lock, so a final failure that
-- fail_job commits while this waits is seen. The eleven codes the old list
-- held all sort to a final value, so nothing refused before is queued now
-- (decision 185).
--
-- Lock order: the account's lock (shared), then the item, then the caller's
-- usage row.
-- ---------------------------------------------------------------------------
create or replace function public.retry_item(p_item_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_retries_per_item  constant integer := 3;   -- in any 24 hours
  c_account_per_day   constant integer := 50;
  c_attempts          constant integer := 3;
  v_uid     uuid := auth.uid();
  v_status  text;
  v_skip_ai boolean;
  v_failure text;
  v_retries integer;
  v_counted integer;
  -- "Today" is the UTC date, worked out from the clock. current_date would
  -- follow the session's time zone, which a caller of the database API can
  -- set, and so reach a fresh row of the day before or after.
  v_day     date := (pg_catalog.now() at time zone 'utc')::date;
begin
  if v_uid is null or p_item_id is null then
    return 'not_found';
  end if;

  -- Before the item: a retry either commits before the owner's sweep, which
  -- then stops the item again, or runs after it and reads the setting on.
  perform pg_catalog.pg_advisory_xact_lock_shared(private.skip_ai_lock_key(v_uid));

  -- Another account's item does not pass the filter, so it is never locked
  -- or read, and gives the same answer as an id that never existed.
  select i.status, i.skip_ai, i.read_failure into v_status, v_skip_ai, v_failure
    from public.items i
   where i.id = p_item_id and i.user_id = v_uid
     for update;
  if not found then
    return 'not_found';
  end if;

  if v_status = 'pending' then
    return 'already_pending';
  elsif v_status = 'ready' then
    return 'ready';
  end if;

  if v_skip_ai then
    return 'not_retryable';
  end if;

  -- A failure another try can't change: the site said no or that nothing is
  -- there, it isn't something Tuckaway reads, Tuckaway never opens the
  -- address, or there is nothing to read (USE-207). Before the setting, so a
  -- final value answers not_retryable whatever the setting says.
  if v_failure in ('refused', 'gone', 'unsupported', 'not_allowed', 'missing') then
    return 'not_retryable';
  end if;

  if exists (select 1 from public.user_settings s where s.user_id = v_uid and s.skip_ai_by_default) then
    return 'setting_on';
  end if;

  -- Retries are the item's enrich jobs after its first one, the job its save
  -- queued. The first is left out by its place in the order (created_at,
  -- then id), never by its settings, so an item saved long ago and one saved
  -- a minute ago get the same 3 retries in any 24 hours.
  select count(*) into v_retries
    from public.jobs j
   where j.item_id = p_item_id and j.user_id = v_uid and j.kind = 'enrich'
     and j.created_at > pg_catalog.now() - interval '24 hours'
     and (j.created_at, j.id) > (
           select f.created_at, f.id
             from public.jobs f
            where f.item_id = p_item_id and f.user_id = v_uid and f.kind = 'enrich'
            order by f.created_at, f.id
            limit 1);
  if v_retries >= c_retries_per_item then
    return 'limit';
  end if;

  -- One statement, so two retries at once cannot both take the last slot.
  insert into public.usage (user_id, day, retries)
  values (v_uid, v_day, 1)
  on conflict (user_id, day) do update
    set retries = public.usage.retries + 1
    where public.usage.retries < c_account_per_day;
  get diagnostics v_counted = row_count;
  if v_counted = 0 then
    return 'limit';
  end if;

  -- The conflict clause only keeps this from raising if an open job exists
  -- against the rules; a failed item has none.
  insert into public.jobs (user_id, item_id, kind, max_attempts)
  values (v_uid, p_item_id, 'enrich', c_attempts)
  on conflict (item_id, kind) where status in ('queued', 'running') do nothing;

  -- Waiting again, so no longer failed for any reason: the next reading's
  -- own failure, if any, writes its value (items_read_failure_only_failed).
  update public.items i
     set status = 'pending', read_failure = null
   where i.id = p_item_id and i.user_id = v_uid;

  return 'queued';
end;
$$;

-- create or replace keeps the grants; they are stated again so this file
-- reads complete.
revoke execute on function public.retry_item(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.retry_item(uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- The backfill: items that failed before USE-207 (decision 186)
--
-- Each failed item gets the value of the code its newest reading stored,
-- sorted as fail_job sorts it, with that job's attempts: an older
-- `http_status` is `refused` before its job's last attempt and `unreachable`
-- on it. A code that sorts to none, the older `timeout` among them, leaves
-- none: the item keeps today's words and Try again. Waiting and ready items are not
-- touched, nor is an item that has a value already, so running it twice
-- changes nothing. Between the markers so tests/db/read-failure.test.ts runs
-- this same text.
-- ---------------------------------------------------------------------------
-- read_failure backfill: begin
update public.items i
   set read_failure = private.read_failure(n.last_error, n.attempts, n.max_attempts)
  from (select distinct on (j.item_id) j.item_id, j.user_id, j.last_error, j.attempts, j.max_attempts
          from public.jobs j
         where j.kind = 'enrich'
         order by j.item_id, j.created_at desc, j.id desc) n
 where i.status = 'failed' and i.read_failure is null
   and i.id = n.item_id and i.user_id = n.user_id
   and private.read_failure(n.last_error, n.attempts, n.max_attempts) is not null;
-- read_failure backfill: end
