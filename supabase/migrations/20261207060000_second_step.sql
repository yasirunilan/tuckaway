-- The authenticator app as a second step at sign-in (USE-49, threats 150 to
-- 158; decided by the owner on 7 December 2026, decisions 76 to 78 and 96).
--
--   * guard.second_factor_given: the rule. An account with a verified
--     authenticator gets nothing until the session has given a code from it
--   * guard.request_allowed: USE-48's rule and this one together
--   * guard.check_request: the Data API's pre-request refuses a session that
--     has given only the email code, after an ended one
--   * a restrictive guard policy on every table signed-in users can reach, and
--     items_files_guard on storage in place of items_files_live_session
--   * public.session_state: the proxy's probe, in place of session_is_live
--   * three triggers on the sign-in service's own tables: the app code must
--     follow the email code within 15 minutes, an account has one
--     authenticator, and removing it through the service needs the account's
--     only live session to have given a code itself in the last 5 minutes
--
-- The rule reads the access token's `aal` claim, the documented interface,
-- and not auth.sessions.aal: a copy of a session's email-code access token
-- stays refused after that session is raised. Rollback: drop the triggers and their
-- functions, the guard policies, session_state, request_allowed and
-- second_factor_given; restore items_files_live_session, session_is_live and
-- the check_request of 20261206230000_session_liveness.sql.

-- ---------------------------------------------------------------------------
-- guard.second_factor_given: true for every request that is not a signed-in
-- user's (anon; service_role, so the worker and capture tokens are
-- unaffected). For a signed-in user: the token says the session has given an
-- app code (`aal2`), or the account has no verified authenticator. A token
-- without the claim counts as `aal1`.
--
-- Owner's rights, because signed-in users cannot read auth.mfa_factors. It
-- takes no argument, so it cannot be pointed at another account.
-- ---------------------------------------------------------------------------
create function guard.second_factor_given()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  claims jsonb := coalesce(auth.jwt(), '{}'::jsonb);
begin
  if coalesce(claims ->> 'role', '') <> 'authenticated' then
    return true;
  end if;
  if coalesce(claims ->> 'aal', 'aal1') in ('aal2', 'aal3') then
    return true;
  end if;
  return not exists (
    select 1 from auth.mfa_factors f
    where f.user_id = auth.uid() and f.status = 'verified');
end;
$$;

revoke all on function guard.second_factor_given() from public, anon, authenticated, service_role;
grant execute on function guard.second_factor_given() to authenticated;

-- ---------------------------------------------------------------------------
-- guard.request_allowed: both rules, for the policies below, which run as the
-- signed-in user.
-- ---------------------------------------------------------------------------
create function guard.request_allowed()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select guard.session_live() and guard.second_factor_given();
$$;

revoke all on function guard.request_allowed() from public, anon, authenticated, service_role;
grant execute on function guard.request_allowed() to authenticated;

-- ---------------------------------------------------------------------------
-- The pre-request: an ended session first, as before, then a session that
-- has given only the email code, with 401 and the code
-- `second_factor_required`, which the app maps to its signed-out answer
-- (src/lib/auth/session-ended.ts). It covers every table, view and function,
-- the owner's-rights ones included, and GraphQL. Replaced in place, so its
-- grants and the role setting that names it stay as they are.
-- ---------------------------------------------------------------------------
create or replace function guard.check_request()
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
  if not guard.second_factor_given() then
    raise sqlstate 'PGRST' using
      message = json_build_object('code', 'second_factor_required', 'message', 'Give the code from your authenticator app first.', 'details', null, 'hint', null)::text,
      detail = json_build_object('status', 401, 'headers', json_build_object())::text;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- A second layer for tables. The pre-request is a role setting, which a
-- restore made with pg_dump does not carry, while policies are part of the
-- schema; a later path that queries as a signed-in user without PostgREST is
-- covered too. One restrictive policy on each table signed-in users can
-- reach, for every command, written with `(select ...)` so it runs once per
-- statement, not once per row. tests/db/catalog.test.ts makes every future
-- table that gives signed-in users a privilege carry one.
-- ---------------------------------------------------------------------------
create policy items_guard on public.items
  as restrictive for all to authenticated
  using ((select guard.request_allowed())) with check ((select guard.request_allowed()));

create policy item_content_guard on public.item_content
  as restrictive for all to authenticated
  using ((select guard.request_allowed())) with check ((select guard.request_allowed()));

create policy item_embeddings_guard on public.item_embeddings
  as restrictive for all to authenticated
  using ((select guard.request_allowed())) with check ((select guard.request_allowed()));

create policy capture_tokens_guard on public.capture_tokens
  as restrictive for all to authenticated
  using ((select guard.request_allowed())) with check ((select guard.request_allowed()));

create policy usage_guard on public.usage
  as restrictive for all to authenticated
  using ((select guard.request_allowed())) with check ((select guard.request_allowed()));

create policy user_settings_guard on public.user_settings
  as restrictive for all to authenticated
  using ((select guard.request_allowed())) with check ((select guard.request_allowed()));

create policy imports_guard on public.imports
  as restrictive for all to authenticated
  using ((select guard.request_allowed())) with check ((select guard.request_allowed()));

create policy item_deletions_guard on public.item_deletions
  as restrictive for all to authenticated
  using ((select guard.request_allowed())) with check ((select guard.request_allowed()));

-- ---------------------------------------------------------------------------
-- Storage does not run the pre-request. USE-48's policy is replaced by one
-- that asks both rules.
-- ---------------------------------------------------------------------------
drop policy items_files_live_session on storage.objects;

create policy items_files_guard on storage.objects
  as restrictive
  for all
  to authenticated
  using ((select guard.request_allowed()))
  with check ((select guard.request_allowed()));

-- ---------------------------------------------------------------------------
-- public.session_state: the proxy's probe. Caller's rights. It answers from
-- the rules themselves, so the app still turns away an ended session and an
-- email-code session if the pre-request setting is ever missing on a host
-- (threats 124 and 150). With the setting there, the pre-request answers
-- first, with its code.
-- ---------------------------------------------------------------------------
create function public.session_state()
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select case
    when not guard.session_live() then 'ended'
    when not guard.second_factor_given() then 'second_factor_required'
    else 'live'
  end;
$$;

revoke all on function public.session_state() from public, anon, authenticated, service_role;
grant execute on function public.session_state() to authenticated;

drop function public.session_is_live();

-- ---------------------------------------------------------------------------
-- The sign-in service's own tables. The service asks only for a session to
-- verify a code and for an `aal2` session to remove a verified authenticator;
-- these make it keep the rules the app keeps, for every way in. A refusal
-- raises inside the service's transaction: the caller gets a server error and
-- nothing changes. The app checks first, so only a direct caller meets one.
--
-- Caller's rights, so current_user is the role that wrote; the search path is
-- pinned; only the service's database role may run them, and it already has
-- usage on `private` (20261206150000_no_passwords_no_phones.sql).
-- ---------------------------------------------------------------------------

-- A session raised from the email code to the app code more than 15 minutes
-- after it was made. So the app code must follow the email code within 15
-- minutes, and turning the second step on needs a sign-in in the last 15
-- minutes (decision 77, threats 151 and 152). A session whose time is not
-- known counts as too old. Lowering a session, and raising one that already
-- gave an app code, are left alone.
create function private.second_step_in_time() returns trigger
  language plpgsql set search_path = '' as $$
begin
  if coalesce(old.aal::text, 'aal1') = 'aal1' and new.aal::text in ('aal2', 'aal3')
     and coalesce(old.created_at, '-infinity'::timestamptz) < now() - interval '15 minutes' then
    raise exception 'second_step_too_late';
  end if;
  return new;
end $$;
revoke all on function private.second_step_in_time() from public, anon, authenticated, service_role;
grant execute on function private.second_step_in_time() to supabase_auth_admin;

create trigger second_step_in_time
  before update of aal on auth.sessions
  for each row execute function private.second_step_in_time();

-- A second authenticator becoming verified while the account has one
-- (decision 78, threat 154). Changes nothing of another account's.
create function private.one_authenticator() returns trigger
  language plpgsql set search_path = '' as $$
begin
  if new.status::text = 'verified' and old.status::text <> 'verified' and exists (
       select 1 from auth.mfa_factors f
       where f.user_id = new.user_id and f.status = 'verified' and f.id <> new.id) then
    raise exception 'one_authenticator';
  end if;
  return new;
end $$;
revoke all on function private.one_authenticator() from public, anon, authenticated, service_role;
grant execute on function private.one_authenticator() to supabase_auth_admin;

create trigger one_authenticator
  before update of status on auth.mfa_factors
  for each row execute function private.one_authenticator();

-- A verified authenticator removed through the sign-in service, unless the
-- account has exactly one live session and that session gave an app code
-- itself in the last 5 minutes (decision 96, which amends decision 78; threat
-- 154). The service lets only a live session of the account remove a factor,
-- so that one session is the caller: a stolen session cannot use a code the
-- owner gave on another device. Turning it off in the app signs the other
-- sessions out first. The service's secret-key "delete factor" call meets the
-- rule too, so the README's recovery uses the dashboard's SQL Editor, which
-- runs as another role. The account's own deletion cascades here after its
-- row is gone, and is let through. Unverified ones are never held back: the
-- service removes those itself.
create function private.removal_needs_code() returns trigger
  language plpgsql set search_path = '' as $$
begin
  if old.status::text = 'verified'
     and current_user = 'supabase_auth_admin'
     and exists (select 1 from auth.users u where u.id = old.user_id)
     and not (
       (select count(*) from auth.sessions s
         where s.user_id = old.user_id and (s.not_after is null or s.not_after > now())) = 1
       and exists (
         select 1 from auth.sessions s
         join auth.mfa_amr_claims c on c.session_id = s.id
         where s.user_id = old.user_id
           and (s.not_after is null or s.not_after > now())
           and c.authentication_method = 'totp'
           and c.updated_at > now() - interval '5 minutes')) then
    raise exception 'removal_needs_code';
  end if;
  return old;
end $$;
revoke all on function private.removal_needs_code() from public, anon, authenticated, service_role;
grant execute on function private.removal_needs_code() to supabase_auth_admin;

create trigger removal_needs_code
  before delete on auth.mfa_factors
  for each row execute function private.removal_needs_code();
