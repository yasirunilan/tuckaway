-- Removing a confirmed authenticator app takes the account's auth.users row
-- first, without waiting, so it never meets the account's deletion in a
-- deadlock (USE-236, threat 92, decision 211).
--
--   * private.removal_takes_account_first: a trigger function on the sign-in
--     service's auth.mfa_factors. Before a confirmed factor's row is deleted,
--     it takes a key-share lock on the account's auth.users row with
--     `nowait`. Caller's rights, a pinned search path, and only the service's
--     role may run it, as for USE-49's and USE-228's triggers.
--   * The trigger removal_takes_account_first, before a delete on
--     auth.mfa_factors.
--
-- No table, column or policy changes. removal_needs_code (USE-49) and every
-- function the app calls stay exactly as they are.
--
-- Rollback:
--   drop trigger removal_takes_account_first on auth.mfa_factors;
--   drop function private.removal_takes_account_first();

-- ---------------------------------------------------------------------------
-- removal_takes_account_first: a removal takes the account first
--
-- The sign-in service (v2.199.0, the version the local stack runs) removes an
-- app in one transaction (internal/api/mfa.go:1056–1130, UnenrollFactor):
--
--   1. for a confirmed factor, the account's recovery-code sets
--      `for update` (1084; models/recovery_code.go:94–104), which no account
--      has here, so it locks nothing;
--   2. the factor's delete (1100), whose cascade deletes its challenges;
--   3. a factor_unenrolled log row (1103), a new row that no deletion waits
--      for;
--   4. DowngradeSessionsToAAL1 (1110; models/factor.go:449–463): each
--      session's app-code claim deleted, then the sessions with this factor
--      set back to aal1 (models/sessions.go:355–357).
--
-- The account-administration API's factor delete (api/admin.go:661–687) and
-- the README's lost-app SQL ("If you lose your authenticator app", step 2)
-- have the same order: the factors, then the sessions.
--
-- A deletion of the account deletes auth.users, and its cascade then deletes
-- the rows that name the account, table by table, in an order that can
-- differ between databases (20261223050000_confirm_takes_account_first.sql
-- says why): on the local stack the identities, the sessions, the factors,
-- then everything else. Only after all of those does it delete the rows
-- they cascade to in turn, such as the sessions' claims and the factors'
-- challenges. So the cascade can remove the sessions before it reaches the
-- factor, as it does on the local stack, and then the two could wait for
-- each other before this trigger: the removal held the factor while the
-- deletion held auth.users and the sessions, the deletion's cascade waited
-- for the factor, and the removal's update of the sessions, which the
-- deletion had removed, waited for the deletion. Postgres aborted one side.
--
-- The factor's delete is the removal's first lock on a row a deletion also
-- takes, and Postgres runs a before-delete trigger once the row is locked,
-- before the removal touches any session. So the lock is taken here:
--
--   * The removal is first. It holds the key share, so the deletion's
--     `delete from auth.users` waits for it; from then on the removal needs
--     only rows the deletion hasn't touched. It commits, then the deletion
--     goes on.
--   * The deletion has deleted auth.users and its cascade hasn't reached the
--     factor. The lock can't be had, so the delete fails at once with 55P03;
--     the service rolls back (500), which frees the factor, and the deletion
--     goes on.
--   * The deletion's cascade has already deleted the factor. The removal
--     waits at the factor's row before any trigger runs, holding nothing the
--     deletion needs. The deletion commits, the delete finds no row, so no
--     trigger runs, and the service, which doesn't check the count, writes
--     its log row, finds no session and answers 200: the app went with the
--     account.
--
-- Why `nowait`: a lock that waited would wait for the deletion while holding
-- the factor, which the deletion's cascade then waits for.
--
-- In the deletion's own cascade the account's row is already deleted by the
-- same transaction, so the select finds nothing and locks nothing, as
-- removal_needs_code's own check of the row relies on.
--
-- Only a confirmed factor. Every setup first deletes every account's
-- unconfirmed factors that have no challenge and are older than the
-- service's factor expiry (models/factor.go:500–512, from api/mfa.go:100–103),
-- in one statement. With the lock on those rows, a setup whose sweep met an
-- account under deletion would fail, so one person's deletion would fail
-- another person's setup. An unconfirmed factor can't close the cycle: only a
-- confirmation sets a session's factor_id, so its removal touches no session.
-- The same goes for the unconfirmed factors a confirmation deletes, where
-- USE-228's trigger already holds the key share.
--
-- Only a lock that conflicts with a key share makes it fail at once: the
-- row's deletion, a `for update` on it, or a change of its id or its phone.
-- So: the account's own deletion; mark_review_account (USE-110), which
-- refuses an account with a factor anyway; remove_unclaimed_sign_up, which
-- locks only an account that has never signed in and so has no factor; and
-- the service's lock for one session per account, which is off here.
-- Ordinary writes take weaker locks, so nobody can make another person's
-- removal fail. The owner's SQL in the README is covered too: during that
-- account's deletion it fails at once, and the README says what to do.
--
-- removal_needs_code (USE-49, threat 154) is unchanged and runs first, by
-- name order: neither waits, and a refused removal never takes the lock.
--
-- This rests on v2.199.0's order: a service that touched a session or a
-- claim before the factor would bring a cycle back. It also rests on
-- recovery codes being off, as they are by the service's default
-- (GOTRUE_MFA_RECOVERY_CODES_ENROLL_ENABLED, false), which neither
-- supabase/config.toml nor `pnpm hosted:auth` sets: with them on, step 1
-- locks the account's recovery-code set before the factor, and the
-- deletion's cascade deletes that set too, so a removal waiting at a factor
-- the deletion has taken could hold a row the deletion needs.
-- tests/db/delete-account.test.ts runs the real service against a deletion
-- and checks where it holds, so a local version with another order fails
-- there.
-- ---------------------------------------------------------------------------
create function private.removal_takes_account_first()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.status::text <> 'verified' then
    return old;
  end if;
  perform 1 from auth.users u where u.id = old.user_id for key share nowait;
  return old;
end;
$$;

revoke all on function private.removal_takes_account_first() from public, anon, authenticated, service_role;
grant execute on function private.removal_takes_account_first() to supabase_auth_admin;

create trigger removal_takes_account_first
  before delete on auth.mfa_factors
  for each row execute function private.removal_takes_account_first();
