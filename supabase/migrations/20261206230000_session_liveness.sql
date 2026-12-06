-- Sign out everywhere: an ended session is refused at once (USE-48).
--
--   * guard.session_live: the one rule. A signed-in request's session must
--     still exist
--   * guard.check_request: PostgREST runs it before every Data API request
--   * items_files_live_session: the same rule for storage, which does not run
--     the pre-request
--   * public.session_is_live: the proxy's probe
--
-- The sign-in service checks nothing on an access token it has issued: the
-- Data API and Storage accept one until it expires (jwt_expiry, 1 hour) even
-- after its session was ended by "Sign out", "Sign out everywhere" or an
-- account deletion. Each of those deletes the auth.sessions row, so the rule
-- asks for that row by the token's own session id (threats 13, 89 and 121).
--
-- The per-request check is the architect's recommendation, awaiting the
-- owner's decision (USE-48, question 1). Rollback:
--   alter role authenticator reset pgrst.db_pre_request;
--   notify pgrst, 'reload config';
-- then drop the policy, the functions and the schema.

-- ---------------------------------------------------------------------------
-- A schema holding only the request guard. Usage goes to the three API
-- roles, so nothing in `private` is opened up.
-- ---------------------------------------------------------------------------
create schema guard;
revoke all on schema guard from public;
grant usage on schema guard to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- guard.session_live: true for every request that is not a signed-in user's
-- (anon; service_role, so the worker and capture tokens are unaffected). For
-- a signed-in user, the token's session must still exist, belong to that
-- user, and not be past its not_after.
--
-- Owner's rights, because signed-in users cannot read auth.sessions. It
-- takes no argument, so it cannot be pointed at another user's session, and
-- it reads one row by primary key. It never throws on a session id that is
-- not a uuid: plpgsql answers before the cast, where a SQL `case` would not
-- be sure to (the planner may evaluate the subquery's cast first).
-- ---------------------------------------------------------------------------
create function guard.session_live()
returns boolean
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
    return true;
  end if;
  if session_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  return exists (
    select 1 from auth.sessions s
    where s.id = session_id::uuid
      and s.user_id = auth.uid()
      and (s.not_after is null or s.not_after > now()));
end;
$$;

revoke all on function guard.session_live() from public, anon, authenticated, service_role;
-- For the storage policy and the probe, which run as the signed-in user.
grant execute on function guard.session_live() to authenticated;

-- ---------------------------------------------------------------------------
-- guard.check_request: run by PostgREST before every Data API request, as the
-- request's role: tables, views and every function, including the owner's-
-- rights ones (retry_item, delete_item, check_import, record_search_embedding)
-- that row-level security never sees. An ended session gets 401 with the
-- code `session_ended`, which the app maps to its signed-out answer
-- (src/lib/auth/session-ended.ts).
-- ---------------------------------------------------------------------------
create function guard.check_request()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not guard.session_live() then
    -- PostgREST reads both as JSON, every field present (PGRST121 otherwise).
    raise sqlstate 'PGRST' using
      message = json_build_object('code', 'session_ended', 'message', 'This session has ended. Sign in again.', 'details', null, 'hint', null)::text,
      detail = json_build_object('status', 401, 'headers', json_build_object())::text;
  end if;
end;
$$;

revoke all on function guard.check_request() from public, anon, authenticated, service_role;
grant execute on function guard.check_request() to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'guard.check_request';
notify pgrst, 'reload config';

-- ---------------------------------------------------------------------------
-- Storage does not run the pre-request. One restrictive policy covers every
-- command on top of the folder policies; `(select ...)` makes it run once per
-- statement, not once per row.
-- ---------------------------------------------------------------------------
create policy items_files_live_session on storage.objects
  as restrictive
  for all
  to authenticated
  using ((select guard.session_live()))
  with check ((select guard.session_live()));

-- ---------------------------------------------------------------------------
-- public.session_is_live: the proxy's probe. Caller's rights. It answers from
-- the rule itself, so the app still turns an ended session away if the
-- pre-request setting is ever missing on a host (threat 124).
-- ---------------------------------------------------------------------------
create function public.session_is_live()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select guard.session_live();
$$;

revoke all on function public.session_is_live() from public, anon, authenticated, service_role;
grant execute on function public.session_is_live() to authenticated;
