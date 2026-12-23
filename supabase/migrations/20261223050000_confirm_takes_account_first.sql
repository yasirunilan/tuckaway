-- Confirming an authenticator app's code takes the account's auth.users row
-- first, without waiting, so it never meets the account's deletion in a
-- deadlock (USE-228, threat 92, decision 204).
--
--   * private.confirm_takes_account_first: a trigger function on the sign-in
--     service's auth.mfa_challenges. When a challenge's verified_at is set,
--     it takes a key-share lock on the account's auth.users row with
--     `nowait`. Caller's rights, a pinned search path, and only the service's
--     role may run it, as for USE-49's triggers.
--   * The trigger confirm_takes_account_first, before an update of
--     verified_at on auth.mfa_challenges.
--
-- No table, column or policy changes. private.delete_account_now and
-- private.review_account_no_factor stay exactly as they are.
--
-- Rollback:
--   drop trigger confirm_takes_account_first on auth.mfa_challenges;
--   drop function private.confirm_takes_account_first();

-- ---------------------------------------------------------------------------
-- confirm_takes_account_first: a code's confirmation takes the account first
--
-- The sign-in service (v2.199.0, the version the local stack runs) confirms
-- an app code in one transaction, in this order (internal/api/mfa.go:692–738):
--
--   1. an audit row (694), a new row that no deletion waits for;
--   2. the challenge's verified_at (701; models/challenge.go:85–89);
--   3. for a new app only, the factor's status, set to verified (705;
--      models/factor.go:427–430), where one_authenticator and
--      review_account_no_factor run;
--   4. the session's app-code claim (726 → api/token.go:391;
--      models/amr.go:28–36), an insert whose foreign key names the session;
--   5. the session, `for update skip locked`, its refresh token and its level
--      (api/token.go:395–450);
--   6. the account's other email-code sessions, deleted
--      (models/sessions.go:359);
--   7. the account's unconfirmed factors, deleted (models/factor.go:375).
--
-- The code at sign-in is the same transaction without step 3.
--
-- A deletion of the account deletes auth.users, and its cascade then deletes
-- the rows that name the account, table by table, in the order of the
-- foreign keys' trigger names. Postgres names each trigger after its own
-- object id and compares the names as text, so the order can differ between
-- databases: on the local stack it is the identities, the sessions, the
-- factors, then everything else. Only after all of those does it delete the
-- rows they cascade to in turn, such as the sessions' refresh tokens and
-- claims and the factors' challenges. Nothing below depends on the order.
-- Every deletion does this: the app's (private.delete_account_now), the
-- owner's in the SQL Editor, and the Supabase dashboard's and the
-- account-administration API's, which delete auth.users first
-- (api/admin.go:647).
--
-- Before this trigger the two could wait for each other: the confirmation
-- held the challenge or the factor while the deletion held auth.users, and
-- the deletion's cascade then waited for that challenge or factor, while the
-- confirmation waited for a row the deletion had removed (the factor, its
-- session through the claim's foreign key, or auth.users itself in
-- review_account_no_factor). Postgres aborted one side.
--
-- The challenge is the confirmation's first write to a row a deletion also
-- takes, so the lock is taken there. A lock on the factor would come too
-- late: by then the confirmation holds the challenge. When this runs:
--
--   * The confirmation is first. It holds the key share, so the deletion's
--     `delete from auth.users` waits for it; from then on the confirmation
--     needs only rows the deletion hasn't touched. It finishes, then the
--     deletion goes on.
--   * The deletion has already deleted auth.users. The lock can't be had,
--     so the statement fails at once with 55P03; the service rolls back,
--     which frees the challenge, and the deletion goes on.
--   * The deletion's cascade has already deleted the challenge. The
--     confirmation waits for the challenge's row before this runs, holding
--     only its new audit row. The deletion finishes, the confirmation's
--     update finds no row, and the confirmation fails: the account is gone.
--
-- Why `nowait`: Postgres locks a row before it runs a before-update trigger
-- for it, so a lock that waited would wait for the deletion while holding the
-- challenge, which the deletion's cascade then waits for.
--
-- Only a lock that conflicts with a key share makes it fail at once: the
-- row's deletion, a `for update` on it, or a change of its id or its phone,
-- the only columns of auth.users with a unique index that isn't partial. So:
-- the account's own deletion; mark_review_account on that same account
-- (USE-110), which refuses an account with a factor anyway; and the service's
-- lock for one session per account (models/sessions.go:331–336), which is
-- off here. remove_unclaimed_sign_up locks only an account that has never
-- signed in, which has no factor, and a phone number is refused anyway.
-- Ordinary writes to the row, sign-ins and every new row's foreign key take
-- weaker locks and never make it fail, so nobody can make another person's
-- confirmation fail. The service answers a refusal with 500, and trying again
-- works.
--
-- review_account_no_factor (USE-110) is unchanged: a new app's confirmation
-- already holds this lock when it asks for it at step 3, so it never waits
-- there. It still waits for a mark being made at that moment, because the
-- mark holds the row `for update` and a confirmation that meets that fails
-- here at once (threat 262).
--
-- This rests on v2.199.0's order: a service that wrote the factor, the claim
-- or the sessions before the challenge, or confirmed a code without setting
-- verified_at, would bring a cycle back. tests/db/delete-account.test.ts runs
-- the real service against a deletion, so a local version with another order
-- fails there.
-- ---------------------------------------------------------------------------
create function private.confirm_takes_account_first()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user uuid;
begin
  if old.verified_at is not null or new.verified_at is null then
    return new;
  end if;
  select f.user_id into v_user from auth.mfa_factors f where f.id = new.factor_id;
  perform 1 from auth.users u where u.id = v_user for key share nowait;
  return new;
end;
$$;

revoke all on function private.confirm_takes_account_first() from public, anon, authenticated, service_role;
grant execute on function private.confirm_takes_account_first() to supabase_auth_admin;

create trigger confirm_takes_account_first
  before update of verified_at on auth.mfa_challenges
  for each row execute function private.confirm_takes_account_first();
