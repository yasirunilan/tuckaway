-- An account's deletion clears the sign-in log and Google sign-ins in
-- progress after the account, not before (USE-237, threat 233, decision 206),
-- and a session's renewal takes the account's row first, without waiting, so
-- the two never deadlock (threat 92).
--
--   * private.delete_account_now: as in
--     20261219100000_delete_account_counts_first.sql, with the address read
--     from the deleted row, and forget_sign_in_records moved to right after
--     `delete from auth.users`. Its argument, answer, owner's rights and
--     (absent) grants are unchanged, and so is the rest of its body.
--   * private.refresh_takes_account_first: a trigger function on the sign-in
--     service's auth.refresh_tokens. When a refresh token goes from not
--     revoked to revoked, it takes a key-share lock on the account's
--     auth.users row with `nowait`. Caller's rights, a pinned search path,
--     and only the service's role may run it, as for USE-49's triggers.
--   * The trigger refresh_takes_account_first, before an update of revoked
--     on auth.refresh_tokens.
--
-- No table, column or policy changes, and no grant to the app's roles.
--
-- The deletion cleared auth.flow_state and auth.audit_log_entries, then
-- deleted auth.users. A sign-in service transaction that it waited for
-- there, because it held the account's row or a row the cascade deletes (a
-- code check, a refresh, a Google sign-in), committed its log rows, which
-- hold the address, after the clearing, and a Google sign-in its flow-state
-- row, with Google's tokens; they stayed. Clearing first could also
-- deadlock with a Google sign-in's last step, which makes its session (a
-- key-share lock on auth.users) and then deletes its flow-state row.
--
-- Rollback:
--   drop trigger refresh_takes_account_first on auth.refresh_tokens;
--   drop function private.refresh_takes_account_first();
-- then restore delete_account_now from
-- 20261219100000_delete_account_counts_first.sql.

-- ---------------------------------------------------------------------------
-- delete_account_now: delete one account and everything in it, in one
-- transaction
--
-- The lock order (threat 92) follows every writer of the account's rows, so
-- the deletion waits for a writer that got there first and never holds a
-- row such a writer holds while it waits on another. Checked against each
-- function's body on 16 December 2026, and step 0 on 19 December 2026:
--
--   0. The account's request_counts rows, in kind order (USE-168). Every
--      writer takes its row as the first lock of a call of its own:
--      take_request and verify_capture_token through count_request,
--      take_image_units and take_image_request through count_request_units
--      and count_image_sent, and count_file_read; the request guard before a
--      Data API call takes no row lock. So the deletion waits for a writer
--      while it holds nothing, and a writer that waits for the deletion holds
--      nothing it takes later; the one exception, a capture that makes the
--      account's row, is a cycle left below. Before, these rows came last,
--      in the cascade: a second write of the row in one call checks its
--      foreign key again (a key-share lock on auth.users, which (8) held),
--      and verify_capture_token writes the token, which (1) held, after its
--      count.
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
--   8. auth.users, the last of the account's rows. A call that adds the
--      account's first row of a table (usage, queue_served,
--      ai_credit_events, account_keys, item_deletions, request_counts) holds
--      a key-share lock on it, which the deletion waits for; one that comes
--      after the deletion waits for it, then fails its foreign key or finds
--      nothing. record_ai_credit, record_ai_quota, ai_check_app and
--      job_account_key take one row of their own and wait for nothing the
--      deletion holds.
--   9. Then, after auth.users and everything its cascade deletes, the two
--      sign-in tables that do not cascade from it: auth.flow_state and
--      auth.audit_log_entries, by the account's id and the address its
--      deleted row had (forget_sign_in_records; USE-237). A sign-in service
--      transaction that (8) waited for, because it held the account's row
--      or a row the cascade deletes (a code check, a refresh, a Google
--      sign-in), has committed by then, and its rows go too; cleared before
--      (8), they stayed. This can't deadlock: the service only ever adds
--      log rows, and writes an account's flow-state row only once it holds
--      the account's row or one of its identities or sessions, which (8)
--      holds. Clearing before (8) could deadlock: a Google sign-in's last
--      step makes its session, a key-share lock on auth.users, then deletes
--      its flow-state row, which the clearing held.
--
-- Two cycles are left, and Postgres breaks each by aborting one side. An
-- account's first-ever setting change, made on another device during the
-- deletion, holds its new settings row's key-share lock while it waits for
-- (3). And an account's first counted capture, made with a capture token
-- during the deletion: verify_capture_token makes the account's capture row,
-- whose key-share lock on auth.users (8) waits for, then waits for its
-- token, which (1) holds; (0) cannot take a row that is not there yet. The
-- app's server function tries the deletion once more (threat 92). A
-- session's renewal takes the account's row first, without waiting
-- (refresh_takes_account_first, below), so it meets no deletion in a cycle.
--
-- What the deletion cannot clear (threat 233): a sign-in service request
-- that read the account before the deletion committed and writes only
-- after it, such as a sign-out, an authenticator app's removal or a Google
-- sign-in's return, from another device in those milliseconds. The
-- service's database library does not check that an update or delete found
-- a row, so such a request finishes once the account has gone and keeps
-- its log row, and a Google sign-in its flow-state row.
--
-- Answers `deleted`, or `not_found` when there is no such account.
-- Owner's rights only: no grant to anyone. Its two callers decide which
-- account; neither lets a signed-in person name one.
-- ---------------------------------------------------------------------------
create or replace function private.delete_account_now(p_user uuid)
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

  -- USE-168: the request counts first (0 in the comment above).
  perform 1 from private.request_counts r where r.user_id = p_user order by r.kind for update;
  perform 1 from public.capture_tokens t where t.user_id = p_user order by t.id for update;
  perform 1 from public.user_settings s where s.user_id = p_user for update;
  perform pg_catalog.pg_advisory_xact_lock(private.skip_ai_lock_key(p_user));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('tuckaway.ai_admit_job'));
  perform 1 from public.items i where i.user_id = p_user order by i.id for update;
  perform 1 from public.jobs j where j.user_id = p_user order by j.id for update;
  perform 1 from public.image_cleanups c where c.user_id = p_user order by c.item_id for update;
  perform 1 from public.usage u where u.user_id = p_user order by u.day for update;

  -- Everything else goes with the account, in this transaction: items with
  -- their content, vectors, jobs and clean-up rows; capture tokens, usage,
  -- queue_served, settings, imports, tombstones, the wrapped content key,
  -- credit events and request counts; and the sign-in service's identities,
  -- sessions with their refresh tokens, authenticators, one-time codes and
  -- OAuth and WebAuthn rows. Every session ends with it, so every device is
  -- refused at its next request (threats 89 and 121).
  delete from auth.users u where u.id = p_user returning u.email into v_email;
  if not found then
    return 'not_found';
  end if;
  -- USE-237: the sign-in records after the account (9 in the comment above).
  perform private.forget_sign_in_records(p_user, v_email);
  return 'deleted';
end;
$$;

revoke all on function private.delete_account_now(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- refresh_takes_account_first: a session's renewal takes the account first
--
-- The sign-in service (v2.199.0, the version the local stack runs) renews a
-- session that uses its older refresh tokens, as this project's do, in this
-- order (internal/tokens/service.go, and models/):
--
--   1. Outside any transaction, an unlocked lookup of the token, then of its
--      account and its session (213).
--   2. In one transaction (280–281): the token, `for update skip locked`
--      (models/user.go:846), then the session, `for update skip locked`
--      (models/sessions.go:288). A row that is locked is skipped: the lookup
--      finds nothing, the transaction rolls back, and the service tries again
--      after 10–30 ms (282–290, 649) for up to 5 s, then answers 409 (667).
--      Once the token is gone, step 1 answers refresh_token_not_found (216),
--      or session_not_found (234) if the deletion commits between its reads
--      of the account and the session.
--   3. An audit row (412), then the swap (417; models/refresh_token.go:67–84):
--      another audit row (71), the old token's revoked (76), the new token
--      (201), whose foreign keys name the session and the old token, both
--      held already, and `update auth.users set last_sign_in_at, updated_at`
--      (205), the first and only statement of the renewal that can wait.
--   4. The session's refresh details (629), then commit.
--
-- A deletion of the account deletes auth.users, then its cascade deletes the
-- account's sessions, and after them their refresh tokens. Without this
-- trigger the two could wait for each other: the renewal held its session at
-- step 3 while it waited for auth.users, which the deletion had deleted, and
-- the deletion's cascade waited for that session. Postgres aborted one side
-- (QA, 22 December 2026: 9 times in 200 races with this file's deletion).
--
-- The old token's revoke is the renewal's first write, so the lock is taken
-- there. When this runs:
--
--   * The renewal is first. It holds the key share, so the deletion's
--     `delete from auth.users` waits for it. From then on the renewal needs
--     only rows it holds already, and the account's row, which it updates
--     without waiting: it holds a lock on the row already, and the update
--     changes no key, so no other key share blocks it. It commits; the
--     deletion goes on, its cascade deletes the new token with the session,
--     and forget_sign_in_records clears the renewal's log rows.
--   * The deletion has deleted auth.users, but its cascade hasn't reached the
--     renewal's session or token, which the renewal took at step 2. The lock
--     can't be had, so the statement fails at once with 55P03; the service
--     rolls back, which frees them, and the deletion goes on. The service
--     answers 500, which the sign-in library takes as passing and tries
--     again; by then the session is gone.
--   * The deletion's cascade holds the session or the token already. Step 2
--     skips them, and the service tries again until the deletion commits,
--     then answers as step 1 does, or 409 if 5 s pass first. This never
--     runs.
--
-- Why `nowait`: Postgres locks the token's row before it runs a
-- before-update trigger for it, and the renewal holds its session already,
-- so a lock that waited would wait for the deletion while holding both, and
-- the deletion's cascade would then wait for them.
--
-- Only a lock that conflicts with a key share makes it fail at once: the
-- row's deletion, a `for update` on it, or a change of its id or its phone.
-- So: the account's own deletion, however it is made; mark_review_account on
-- that same account (USE-110), where a review device renewing at that moment
-- gets a 500 and tries again; and the service's lock for one session per
-- account, which is off here. It takes only the account the token names,
-- never another. The service also sets revoked when it revokes a reused
-- token's family and when an authenticator app's confirmation renews its
-- session (api/token.go:437), each for one account; and its clean-up
-- (models/cleanup.go:54) revokes the tokens of several accounts in one
-- statement, but only for sessions with a time limit, which this project
-- doesn't set (timebox and inactivity_timeout, paid settings, are off in
-- supabase/config.toml). If the clean-up ever met an account being deleted,
-- its statement would fail at once and run again later.
--
-- The service's newer counter tokens write only the session and never
-- auth.users, so they never wait for the account's row, and this never fires
-- for them.
--
-- This rests on v2.199.0's order: a service that updated the account before
-- the old token would bring the cycle back. tests/db/delete-account.test.ts
-- holds an account's row and sends the real service's renewal for it, which
-- must be refused at once (R5), so a local version with another order fails
-- there every run. Its race of renewals against deletions also counts the
-- database's deadlocks, whichever side Postgres aborts.
-- ---------------------------------------------------------------------------
create function private.refresh_takes_account_first()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if coalesce(old.revoked, false) or not coalesce(new.revoked, false) then
    return new;
  end if;
  perform 1 from auth.users u where u.id = new.user_id::uuid for key share nowait;
  return new;
end;
$$;

revoke all on function private.refresh_takes_account_first() from public, anon, authenticated, service_role;
grant execute on function private.refresh_takes_account_first() to supabase_auth_admin;

create trigger refresh_takes_account_first
  before update of revoked on auth.refresh_tokens
  for each row execute function private.refresh_takes_account_first();
