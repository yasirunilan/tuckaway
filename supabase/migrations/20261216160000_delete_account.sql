-- A person can delete their own account from Settings (USE-105, decision
-- 139, threats 233 and 234).
--
--   * private.forget_sign_in_records: the account's rows in the two sign-in
--     tables that do not cascade from auth.users
--   * private.delete_account_now: the one deletion, for both paths below
--   * public.delete_own_account: the person's own path, from the app, with
--     a session an email code opened within the last minute
--   * private.delete_account: the owner's path, from the SQL Editor, for a
--     request sent by email (README, "Deleting an account")
--   * public.remove_unclaimed_sign_up: as in 20261216100000_sign_ups.sql, and
--     it now forgets the sign-up's sign-in records too
--
-- No service key is used (CLAUDE.md rule 2 is unchanged; the owner's
-- decision of 16 December 2026). Every app table cascades from auth.users,
-- and so do the sign-in service's own tables but two, checked in the local
-- catalog on 16 December 2026 (tests/db/delete-account.test.ts keeps it
-- true): auth.flow_state, Google sign-ins in progress, and
-- auth.audit_log_entries, which holds the address. The account's files are
-- not reached from here: the USE-89 sweep removes them once they are more
-- than 24 hours old, and from the moment of deletion they cannot be opened,
-- because the account's wrapped content key (public.account_keys) goes with
-- the account.
--
-- Rollback: drop delete_own_account, delete_account, delete_account_now and
-- forget_sign_in_records, and restore remove_unclaimed_sign_up from
-- 20261216100000_sign_ups.sql.

-- ---------------------------------------------------------------------------
-- forget_sign_in_records: what the sign-in service keeps of an account that
-- does not go with its auth.users row
--
-- * auth.flow_state: Google sign-ins in progress; a row may hold the
--   provider's tokens.
-- * auth.audit_log_entries: the service's log of sign-ins, codes sent and
--   changes. An entry names the account as its actor (`actor_id`, with the
--   address in `actor_username`) or, when the service's administration API
--   acted on it (an invitation, a confirmation, a deletion), in `traits`
--   (`user_id`, `user_email`). Entries are matched by the id and by the
--   address, so the ones left by an earlier account of the same address,
--   such as a dashboard deletion's `user_deleted`, go too.
--
-- Owner's rights only: no grant to anyone.
-- ---------------------------------------------------------------------------
create function private.forget_sign_in_records(p_user uuid, p_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_email, '')));
begin
  delete from auth.flow_state f where f.user_id = p_user;
  delete from auth.audit_log_entries a
   where a.payload ->> 'actor_id' = p_user::text
      or a.payload -> 'traits' ->> 'user_id' = p_user::text
      or (v_email <> ''
          and (pg_catalog.lower(a.payload ->> 'actor_username') = v_email
               or pg_catalog.lower(a.payload -> 'traits' ->> 'user_email') = v_email));
end;
$$;

revoke all on function private.forget_sign_in_records(uuid, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- delete_account_now: delete one account and everything in it, in one
-- transaction
--
-- The lock order (threat 92) follows every writer of the account's rows, so
-- the deletion waits for a writer that got there first and never holds a
-- row such a writer holds while it waits on another. Checked against each
-- function's body on 16 December 2026:
--
--   1. The account's capture tokens, in id order. capture_with_token takes
--      its token's row first and the account's advisory lock (2) only when
--      it inserts the item.
--   2. The account's settings row. Changing a setting writes it, then its
--      trigger takes the advisory lock (3) exclusive.
--   3. The account's advisory lock (private.skip_ai_lock_key), exclusive.
--      Every save, new import batch, retry and analyze takes it shared,
--      first (USE-54). So no item is added while the deletion runs: a save
--      that began first commits before it, and one that comes later waits
--      and then fails its foreign key.
--   4. The admission lock of ai_admit_job, which writes the account's
--      ai_credit_events row before its job. Held for the deletion's few
--      milliseconds, so an admission in progress finishes first and the
--      next one waits; admissions of every account pause for that long.
--   5. The items, in id order. complete_enrich_job, fail_job, release_job,
--      finish_embed_job, finish_image_cleanup, retry_item and delete_item
--      each take the item first.
--   6. The jobs, in id order, then the image clean-up rows, in item order:
--      the second row each of those takes. claim_jobs and
--      claim_image_cleanups wait for no row (SKIP LOCKED), so a claim that
--      holds one of these jobs is waited for; its queue_served row is then
--      written while the account still exists, and a later claim skips the
--      locked jobs and never serves the account.
--   7. The usage rows, in day order: the third row a worker end takes.
--   8. auth.users, last. A call that adds the account's first row of a
--      table (usage, queue_served, ai_credit_events, account_keys,
--      item_deletions) holds a key-share lock on it, which the deletion waits
--      for; one that comes after the deletion waits for it, then fails its
--      foreign key or finds nothing. record_ai_credit, record_ai_quota,
--      ai_check_app and job_account_key take one row of their own and wait
--      for nothing the deletion holds.
--
-- One cycle is left, and Postgres breaks it by aborting one side: an
-- account's first-ever setting change, made on another device during the
-- deletion, holds its new settings row's key-share lock while it waits for
-- (3). The app's server function tries the deletion once more (threat 92).
--
-- Answers `deleted`, or `not_found` when there is no such account.
-- Owner's rights only: no grant to anyone. Its two callers decide which
-- account; neither lets a signed-in person name one.
-- ---------------------------------------------------------------------------
create function private.delete_account_now(p_user uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
begin
  if p_user is null then
    return 'not_found';
  end if;

  perform 1 from public.capture_tokens t where t.user_id = p_user order by t.id for update;
  perform 1 from public.user_settings s where s.user_id = p_user for update;
  perform pg_catalog.pg_advisory_xact_lock(private.skip_ai_lock_key(p_user));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tuckaway.ai_admit_job'));
  perform 1 from public.items i where i.user_id = p_user order by i.id for update;
  perform 1 from public.jobs j where j.user_id = p_user order by j.id for update;
  perform 1 from public.image_cleanups c where c.user_id = p_user order by c.item_id for update;
  perform 1 from public.usage u where u.user_id = p_user order by u.day for update;

  select u.email into v_email from auth.users u where u.id = p_user;
  perform private.forget_sign_in_records(p_user, v_email);

  -- Everything else goes with the account, in this transaction: items with
  -- their content, vectors, jobs and clean-up rows; capture tokens, usage,
  -- queue_served, settings, imports, tombstones, the wrapped content key,
  -- credit events and request counts; and the sign-in service's identities,
  -- sessions with their refresh tokens, authenticators, one-time codes and
  -- OAuth and WebAuthn rows. Every session ends with it, so every device is
  -- refused at its next request (threats 89 and 121).
  delete from auth.users u where u.id = p_user;
  if not found then
    return 'not_found';
  end if;
  return 'deleted';
end;
$$;

revoke all on function private.delete_account_now(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- delete_own_account: the signed-in person deletes their own account
--
-- It takes no argument: the account is always the session's (threat 234).
-- It acts only for
--   * a session the request guard lets through: live, and, on an account
--     with an authenticator app, one that has given the app's code. The
--     Data API's pre-request refuses the others before this runs; the check
--     here holds without it;
--   * a session opened by an email code within the last minute: the access
--     token's `amr` claim holds an email code (`otp`) given in the last 60
--     seconds, and the session's own row in auth.sessions was made in the
--     last 60 seconds. The app's server function opens such a session with
--     the code the person has just typed, seconds before it calls. The
--     session a browser keeps from signing in is a minute old soon after,
--     so it cannot delete through the Data API without a new code (QA's
--     finding on USE-105). The claim is signed with the token; the row is
--     the service's own record of when the session began, which a refresh
--     does not move. A Google sign-in (`oauth`) does not count (the owner's
--     decision of 16 December 2026), nor does an older code, and a claim
--     in any other shape is `too_old`, never an error.
--
-- Answers `deleted`, `too_old` or `not_found`.
-- ---------------------------------------------------------------------------
create function public.delete_own_account()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_claims jsonb := coalesce(auth.jwt(), '{}'::jsonb);
  v_amr jsonb := v_claims -> 'amr';
  v_session text := coalesce(v_claims ->> 'session_id', '');
begin
  if v_user is null or not guard.request_allowed() then
    raise exception 'delete_own_account: not allowed' using errcode = '42501';
  end if;
  if pg_catalog.jsonb_typeof(v_amr) is distinct from 'array' or not exists (
       select 1 from pg_catalog.jsonb_array_elements(v_amr) a
        where pg_catalog.jsonb_typeof(a) = 'object'
          and a ->> 'method' = 'otp'
          and pg_catalog.jsonb_typeof(a -> 'timestamp') = 'number'
          and (a ->> 'timestamp')::numeric >= extract(epoch from pg_catalog.now()) - 60) then
    return 'too_old';
  end if;
  -- Its own statement, so the uuid cast never runs on a session id of another shape.
  if v_session !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return 'too_old';
  end if;
  if not exists (
       select 1 from auth.sessions s
        where s.id = v_session::uuid
          and s.user_id = v_user
          and s.created_at >= pg_catalog.now() - interval '60 seconds') then
    return 'too_old';
  end if;
  return private.delete_account_now(v_user);
end;
$$;

revoke all on function public.delete_own_account() from public, anon, authenticated, service_role;
grant execute on function public.delete_own_account() to authenticated;

-- ---------------------------------------------------------------------------
-- delete_account: the owner deletes one account by its address, from the
-- SQL Editor, for a request sent by email (README, "Deleting an account";
-- USE-118's rule: the request came from the account's own address and was
-- confirmed by a reply to it).
--
-- Caller's rights, like stop_account: only the database owner can run it.
-- Exactly one account: an unknown address answers `not_found` and an
-- address more than one account has answers `ambiguous`, and neither
-- changes anything.
-- ---------------------------------------------------------------------------
create function private.delete_account(p_email text)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_users uuid[];
begin
  select pg_catalog.array_agg(u.id) into v_users
    from auth.users u
   where pg_catalog.lower(u.email) = pg_catalog.lower(pg_catalog.btrim(coalesce(p_email, '')));
  if v_users is null then
    return 'not_found';
  end if;
  if pg_catalog.cardinality(v_users) > 1 then
    return 'ambiguous';
  end if;
  return private.delete_account_now(v_users[1]);
end;
$$;

revoke all on function private.delete_account(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- remove_unclaimed_sign_up: as in 20261216100000_sign_ups.sql, and the
-- sign-up's sign-in records go with it: the invitation and confirmation the
-- service logged hold the address (the coordinator's note on USE-105).
-- Replaced in place, so its grants stay; they are repeated so this file
-- reads alone.
-- ---------------------------------------------------------------------------
create or replace function public.remove_unclaimed_sign_up(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_email text;
begin
  if p_user_id is null then
    raise exception 'remove_unclaimed_sign_up: invalid arguments' using errcode = '22023';
  end if;
  select u.id, u.email into v_id, v_email
    from auth.users u
   where u.id = p_user_id
     and u.raw_user_meta_data ? 'tuckaway_sign_up'
     and u.last_sign_in_at is null
     and (u.created_at < pg_catalog.now() - interval '24 hours'
          or (u.created_at < pg_catalog.now() - interval '1 hour'
              and (u.recovery_sent_at is null or u.recovery_sent_at < pg_catalog.now() - interval '10 minutes')))
   for update;
  if v_id is null then
    return false;
  end if;
  if exists (select 1 from public.items i where i.user_id = v_id) then
    return false;
  end if;
  perform private.forget_sign_in_records(v_id, v_email);
  delete from auth.users where id = v_id;
  return found;
end
$$;
revoke all on function public.remove_unclaimed_sign_up(uuid) from public, anon, authenticated, service_role;
grant execute on function public.remove_unclaimed_sign_up(uuid) to service_role;
