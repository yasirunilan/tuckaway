-- The scheduled removal of a sign-up nobody claimed takes the sign-up's
-- identities after its account, without waiting, and keeps the sign-up that
-- run if one is held, so it no longer meets a Google sign-in's return in a
-- deadlock (USE-245, threat 92, decision 213).
--
--   * public.remove_unclaimed_sign_up: as in
--     20261216160000_delete_account.sql, with one block added after its
--     checks and directly before it forgets the sign-up's sign-in records:
--     the account's auth.identities rows, in id order, `for update nowait`.
--     If one is held, it answers false and has changed nothing. Its
--     argument, answer, owner's rights and grants are unchanged, and so is
--     the rest of its body.
--
-- The sign-in service (v2.199.0, the version the local stack runs) answers a
-- Google sign-in's return for an account already linked in one transaction
-- (internal/api/external.go:406–419): it updates the account's identity at
-- 411 and keeps it locked, then updates the account's row at 414 and 417.
-- The removal took the account's row first, `for update`, and its delete's
-- cascade then needed the identity. A removal that took the account's row
-- between 411 and 414 met the return in a cycle, and Postgres aborted one
-- side. An unclaimed sign-up can have a Google identity, which a Google
-- attempt turned away for want of room can leave.
--
-- Taking the identities first, in the deletion's order (USE-243), would
-- deadlock with the deletion instead. The deletion's first statement makes
-- the account's request counts, whose foreign key holds a key-share lock on
-- the account's row until it commits; the removal would then hold the
-- identities while its `for update` on the account waited for that lock,
-- and the deletion would reach its own lock on the identities and wait for
-- the removal. Keeping the account first, the two meet there, before either
-- holds an identity: whichever comes second waits, then finds the account
-- gone (the architect's plan 888076dc on USE-243, sections 4 and 10).
--
-- Not waiting turns the cycle with a return into a skip. Whoever holds an
-- identity, a Google return or an address change, is claiming the sign-up,
-- so it is kept this run, and the next run decides again by the same rules;
-- the worker already reads false as kept. A return that reaches 411 after
-- the removal holds the identities waits, then finds no row once the
-- removal commits, as with a deletion.
--
-- The function runs with its owner's rights, so the lock needs SELECT and
-- UPDATE on auth.identities for postgres, which the hosted project granted
-- when checked on 21 December 2026 (comment 74f5adf4 on USE-243); the
-- README's note checks them again before the push.
--
-- Rollback: restore remove_unclaimed_sign_up from
-- 20261216160000_delete_account.sql.

-- ---------------------------------------------------------------------------
-- remove_unclaimed_sign_up: as in 20261216160000_delete_account.sql, with
-- the sign-up's identities taken without waiting before anything changes.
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
  -- USE-245: then the account's identities, without waiting (threat 92).
  -- Whoever holds one, a Google return or an address change, is claiming
  -- this sign-up, so it is kept this run; the next run decides again.
  -- Nothing has changed before this block, so a sign-up kept here keeps its
  -- sign-in records too.
  begin
    perform 1 from auth.identities i where i.user_id = v_id order by i.id for update nowait;
  exception when lock_not_available then
    return false;
  end;
  perform private.forget_sign_in_records(v_id, v_email);
  delete from auth.users where id = v_id;
  return found;
end
$$;
revoke all on function public.remove_unclaimed_sign_up(uuid) from public, anon, authenticated, service_role;
grant execute on function public.remove_unclaimed_sign_up(uuid) to service_role;
