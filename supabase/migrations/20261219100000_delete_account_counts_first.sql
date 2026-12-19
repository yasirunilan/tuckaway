-- An account's deletion takes the account's request counts first (USE-168,
-- threat 92, decision 171).
--
--   * private.delete_account_now: as in 20261216160000_delete_account.sql,
--     with one lock before the others: the account's request_counts rows, in
--     kind order. Its argument, answer, owner's rights and (absent) grants are
--     unchanged, and so is the rest of its body.
--
-- QA saw about 6 deadlocks in 240 deletions raced against picture requests
-- (USE-166). A call that writes its account's request_counts row twice
-- (take_image_units with both counts, take_image_request) makes Postgres
-- check the row's foreign key again at the second write, because the row is
-- by then the transaction's own: a key-share lock on auth.users. The
-- deletion had deleted auth.users, and its cascade waited for that row.
-- verify_capture_token could meet it the same way: it counts the capture,
-- then writes the token's last_used_at, which the deletion took first.
--
-- Rollback: restore delete_account_now from 20261216160000_delete_account.sql.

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
--   8. auth.users, last. A call that adds the account's first row of a
--      table (usage, queue_served, ai_credit_events, account_keys,
--      item_deletions, request_counts) holds a key-share lock on it, which
--      the deletion waits for; one that comes after the deletion waits for
--      it, then fails its foreign key or finds nothing. record_ai_credit,
--      record_ai_quota, ai_check_app and job_account_key take one row of
--      their own and wait for nothing the deletion holds.
--
-- Two cycles are left, and Postgres breaks each by aborting one side. An
-- account's first-ever setting change, made on another device during the
-- deletion, holds its new settings row's key-share lock while it waits for
-- (3). And an account's first counted capture, made with a capture token
-- during the deletion: verify_capture_token makes the account's capture row,
-- whose key-share lock on auth.users (8) waits for, then waits for its
-- token, which (1) holds; (0) cannot take a row that is not there yet. The
-- app's server function tries the deletion once more (threat 92).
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
