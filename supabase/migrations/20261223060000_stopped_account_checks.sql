-- A stopped account is refused at every request and every capture, whatever
-- session or capture token it comes with (USE-265, decision 226; threat
-- 207). One function says whether an account is stopped,
-- private.account_stopped, and every check asks it:
--
--   * guard.session_status: the state of a request's session, `stopped`,
--     `ended` or `live`. The request guard (guard.check_request), the rule
--     the guard policies and storage ask (guard.session_live, through
--     guard.request_allowed) and the app's session check
--     (public.session_state) all answer from it. A stopped account gets 401
--     `account_stopped` first, before `session_ended` and
--     `second_factor_required`
--   * verify_capture_token finds no owner for a stopped account's token and
--     counts nothing; create_capture_token refuses it a new one (TA003)
--   * review_sign_in answers `stopped` from it
--   * restart_account asks it too, and starts a stopped account afresh: in
--     one transaction and in stop_account's order, it revokes every capture
--     token the account has, lifts the ban and ends every session. On an
--     account that isn't stopped it does what it did before
--
-- Today a stop is the sign-in service's ban, which stop_account sets. Each
-- check is a plain read of the account's row by primary key, with no lock and
-- no write.
--
-- Every function replaced here keeps its signature, so its grants, the
-- pre-request setting that names guard.check_request and the policies that
-- ask guard.request_allowed stay as they are. It adds no table, column,
-- policy or trigger, and changes no data. Merge first, then push (README,
-- upgrade note "USE-265"). Either order is safe: this app with the database
-- before it works as before, and the app before it with this database still
-- refuses a stopped account everywhere, but shows an error in place of the
-- stopped words.
--
-- Rollback: restore guard.session_live from
-- 20261206230000_session_liveness.sql; guard.check_request and
-- public.session_state from 20261207060000_second_step.sql;
-- create_capture_token from 20261205130000_capture_tokens.sql;
-- verify_capture_token and restart_account from
-- 20261209080000_request_limits.sql; and review_sign_in from
-- 20261220120000_review_account.sql. Then
--   drop function guard.session_status(), private.account_stopped(uuid);

-- ---------------------------------------------------------------------------
-- account_stopped: whether the owner has stopped this account
--
-- The one answer every check below asks. Today it is the sign-in service's
-- own test of a ban: `banned_until` set and still ahead, as stop_account sets
-- it. Another way of marking a stop would change only this body.
--
-- Owner's rights, because no API role can read auth.users. It reads one row
-- by primary key, and locks and writes nothing. Only the service role may run
-- it, for verify_capture_token and create_capture_token, which run with its
-- rights; the guard's functions and review_sign_in run with their owner's.
-- ---------------------------------------------------------------------------
create function private.account_stopped(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from auth.users u
     where u.id = p_user_id and u.banned_until > pg_catalog.now());
$$;

revoke all on function private.account_stopped(uuid) from public, anon, authenticated, service_role;
grant execute on function private.account_stopped(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- guard.session_status: the state of this request's session
--
--   live     every request that is not a signed-in user's (visitors; the
--            service role, so the worker, capture tokens and the backups are
--            unaffected), and a signed-in user's live session;
--   stopped  a signed-in token whose account is stopped, whatever its
--            session. First, so the person is told why their session ends,
--            also when the owner's stop has already ended it;
--   ended    a signed-in token whose session id is malformed, missing,
--            another user's, or past its not_after (USE-48's rule, moved here
--            unchanged).
--
-- The only copy of the session test: session_live, check_request and
-- session_state below answer from it. Owner's rights, because signed-in users
-- can read neither auth.users nor auth.sessions. It takes no argument, so it
-- cannot be pointed at another account. Signed-in users may run it, for
-- session_state, which runs with theirs. It never throws on a session id that
-- is not a uuid: plpgsql answers before the cast.
-- ---------------------------------------------------------------------------
create function guard.session_status()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  claims jsonb := coalesce(auth.jwt(), '{}'::jsonb);
  session_id text := coalesce(claims ->> 'session_id', '');
begin
  if coalesce(claims ->> 'role', '') <> 'authenticated' then
    return 'live';
  end if;
  if private.account_stopped(auth.uid()) then
    return 'stopped';
  end if;
  if session_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return 'ended';
  end if;
  if exists (
    select 1 from auth.sessions s
    where s.id = session_id::uuid
      and s.user_id = auth.uid()
      and (s.not_after is null or s.not_after > now())) then
    return 'live';
  end if;
  return 'ended';
end;
$$;

revoke all on function guard.session_status() from public, anon, authenticated, service_role;
-- For session_state, which runs with the caller's rights.
grant execute on function guard.session_status() to authenticated;

-- ---------------------------------------------------------------------------
-- guard.session_live: USE-48's rule, now true only for `live`, so a stopped
-- account fails it too. guard.request_allowed asks it, and through that
-- every *_guard policy, items_files_guard on storage and every owner's-rights
-- function that asks the rules itself (create_account_key,
-- delete_own_account). Replaced in place: same signature, rights and grants.
-- ---------------------------------------------------------------------------
create or replace function guard.session_live()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select guard.session_status() = 'live';
$$;

-- ---------------------------------------------------------------------------
-- guard.check_request: the Data API's pre-request. A stopped account first,
-- with 401 and the code `account_stopped`; then an ended session and a
-- session that has given only the email code, as before. The app reads all
-- three as signed out (src/lib/auth/session-ended.ts), and signs a stopped
-- account's browser out with the words the sign-in page shows a stopped
-- account, which are this message too: the app never shows a Data API
-- message. Replaced in place, so its grants and the role setting that names
-- it stay as they are.
-- ---------------------------------------------------------------------------
create or replace function guard.check_request()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_status text := guard.session_status();
begin
  if v_status = 'stopped' then
    -- PostgREST reads both as JSON, every field present (PGRST121 otherwise).
    raise sqlstate 'PGRST' using
      message = json_build_object('code', 'account_stopped', 'message', 'This account can''t sign in. If you think this is a mistake, ask whoever runs this Tuckaway.', 'details', null, 'hint', null)::text,
      detail = json_build_object('status', 401, 'headers', json_build_object())::text;
  end if;
  if v_status = 'ended' then
    raise sqlstate 'PGRST' using
      message = json_build_object('code', 'session_ended', 'message', 'This session has ended. Sign in again.', 'details', null, 'hint', null)::text,
      detail = json_build_object('status', 401, 'headers', json_build_object())::text;
  end if;
  if not guard.second_factor_given() then
    raise sqlstate 'PGRST' using
      message = json_build_object('code', 'second_factor_required', 'message', 'Give the code from your authenticator app first.', 'details', null, 'hint', null)::text,
      detail = json_build_object('status', 401, 'headers', json_build_object())::text;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- public.session_state: the proxy's probe, answered from the rules
-- themselves, so the app still turns a stopped account away if the
-- pre-request setting is ever missing on a host (threat 124): `stopped`,
-- then `ended`, then `second_factor_required`, then `live`. Caller's rights,
-- as before; with the setting there, the pre-request answers first, with its
-- code. Replaced in place: same signature and grant.
-- ---------------------------------------------------------------------------
create or replace function public.session_state()
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select case guard.session_status()
    when 'stopped' then 'stopped'
    when 'ended' then 'ended'
    else case when guard.second_factor_given() then 'live' else 'second_factor_required' end
  end;
$$;

-- ---------------------------------------------------------------------------
-- verify_capture_token: as in 20261209080000_request_limits.sql, with one
-- more condition on its lookup. A stopped account's token gets the answer an
-- unknown token gets, no owner and no wait, and nothing is counted. Every
-- capture with a token asks this first, and the other token functions are
-- reached only through the context it opens
-- (src/lib/capture/token-context.ts), so they stay as they are. Replaced in
-- place: same signature, caller's rights and grant, for the service role
-- only.
-- ---------------------------------------------------------------------------
create or replace function public.verify_capture_token(
  p_token_hash text,
  p_per_minute integer,
  p_per_day integer,
  out user_id uuid,
  out retry_after_seconds integer
)
returns record
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_token_id uuid;
  v_user_id  uuid;
begin
  select t.id, t.user_id into v_token_id, v_user_id
    from public.capture_tokens t
   where t.token_hash = p_token_hash and t.revoked_at is null
     and not private.account_stopped(t.user_id);
  if not found then
    return;
  end if;

  retry_after_seconds := private.count_request(v_user_id, 'capture', p_per_minute, p_per_day);
  user_id := v_user_id;
  if retry_after_seconds = 0 then
    perform private.touch_capture_token(v_token_id, v_user_id);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- create_capture_token: as in 20261205130000_capture_tokens.sql, and a
-- stopped account gets no new token: TA003, and no row. The app asks for a
-- token only for a session the database calls live (createToken), so this is
-- the database's own backstop. Replaced in place: same signature, caller's
-- rights and grant, for the service role only.
-- ---------------------------------------------------------------------------
create or replace function public.create_capture_token(
  p_user_id    uuid,
  p_token_hash text,
  p_label      text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_live integer;
  v_id   uuid;
begin
  if p_user_id is null or p_token_hash is null or p_label is null then
    raise exception 'create_capture_token: invalid arguments' using errcode = '22023';
  end if;

  -- One create at a time per user, so the count below is exact.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('tuckaway.capture_tokens.' || p_user_id::text, 0)
  );

  if private.account_stopped(p_user_id) then
    raise exception 'A stopped account can''t have new capture tokens.' using errcode = 'TA003';
  end if;

  select count(*) into v_live
    from public.capture_tokens t
   where t.user_id = p_user_id and t.revoked_at is null;
  if v_live >= 10 then
    return null;
  end if;

  insert into public.capture_tokens (user_id, token_hash, label)
  values (p_user_id, p_token_hash, p_label)
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- review_sign_in: as in 20261220120000_review_account.sql, with its
-- `stopped` answer from private.account_stopped, the same answer every other
-- check gives, in the same place: before the minute's count and the store.
-- Replaced in place: same signature, owner's rights and grant, for the
-- service role only.
-- ---------------------------------------------------------------------------
create or replace function public.review_sign_in(p_email text, out outcome text, out user_id uuid)
returns record
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid;
  v_email   text;
  v_minute  integer;
  v_day     integer;
  v_store   integer;
  v_refill  integer;
  v_used    numeric;
begin
  outcome := 'not_review';
  user_id := null;

  select r.user_id, pg_catalog.lower(u.email)
    into v_user, v_email
    from private.review_account r
    join auth.users u on u.id = r.user_id;
  if v_user is null or p_email is null or v_email is distinct from pg_catalog.lower(pg_catalog.btrim(p_email)) then
    return;
  end if;

  if private.account_stopped(v_user) then
    outcome := 'stopped';
    return;
  end if;

  select l.per_minute, l.per_day, l.store, l.refill_seconds into v_minute, v_day, v_store, v_refill from private.review_limits() l;
  if private.count_request(v_user, 'review', v_minute, v_day) > 0 then
    outcome := 'over_limit';
    return;
  end if;

  -- How much of the store is used now: what was used, less one for every
  -- 8640 seconds since, and never less than none, so it never holds more
  -- than 30.
  select greatest(0, r.sign_ins - greatest(0, extract(epoch from pg_catalog.now() - r.sign_ins_at)) / v_refill)
    into v_used
    from private.review_account r
   where r.user_id = v_user
     for update;
  if not found then
    -- Unmarked since the first read: not_review, with this call left in the minute's count.
    return;
  end if;
  if v_used + 1 > v_store then
    outcome := 'over_limit';
    return;
  end if;
  update private.review_account r set sign_ins = v_used + 1, sign_ins_at = pg_catalog.now() where r.user_id = v_user;

  outcome := 'ok';
  user_id := v_user;
end;
$$;

-- ---------------------------------------------------------------------------
-- restart_account: let a stopped account sign in again, from the SQL Editor
--
-- A restart starts the account afresh (decision 226). When the account is
-- stopped, it revokes every capture token the account has, lifts the ban and
-- ends every session, in one transaction. The account then signs in again
-- with a new code and makes new tokens, and nothing it had before the
-- restart works again. "Don't analyze new items" stays on until its owner
-- turns it off in Settings.
--
-- In stop_account's order, which is an account's deletion's (USE-195,
-- threat 92, decision 199): the tokens, in id order, locked before anything
-- is written; then the ban lifted, which locks auth.users; then the
-- sessions, as the deletion's cascade takes them.
--
-- On an account that isn't stopped it does what it did before: it clears the
-- ban column, and ends and revokes nothing.
--
-- Caller's rights, and no API role or the service role may call it: only the
-- database owner, in the SQL Editor (README, "Stopping an account"). Returns
-- nothing. Its argument, answer, caller's rights and (absent) grants are
-- unchanged.
-- ---------------------------------------------------------------------------
create or replace function private.restart_account(p_email text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_users uuid[];
  v_user  uuid;
begin
  select pg_catalog.array_agg(u.id) into v_users
    from auth.users u
   where pg_catalog.lower(u.email) = pg_catalog.lower(pg_catalog.btrim(p_email));
  if v_users is null then
    raise exception 'No account has that address.' using errcode = 'P0002';
  end if;
  if pg_catalog.cardinality(v_users) > 1 then
    raise exception 'More than one account has that address.' using errcode = 'P0003';
  end if;
  v_user := v_users[1];

  if not private.account_stopped(v_user) then
    update auth.users set banned_until = null where id = v_user;
    return;
  end if;

  -- stop_account's order (USE-195, threat 92): the tokens, then auth.users, then the sessions.
  perform 1 from public.capture_tokens t where t.user_id = v_user order by t.id for update;
  update public.capture_tokens t set revoked_at = pg_catalog.now() where t.user_id = v_user and t.revoked_at is null;

  update auth.users set banned_until = null where id = v_user;

  delete from auth.sessions s where s.user_id = v_user;
end;
$$;

revoke all on function private.restart_account(text) from public, anon, authenticated, service_role;
