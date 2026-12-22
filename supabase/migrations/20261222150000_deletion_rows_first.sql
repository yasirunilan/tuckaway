-- An account's deletion makes its missing request-count rows and settings
-- row before it locks them, and stopping an account takes its locks in the
-- deletion's order (USE-181, USE-195, threat 92, decision 199).
--
--   * private.delete_account_now: as in
--     20261222140000_delete_account_forgets_last.sql, with steps 0 to 2 in
--     one block. At step 0 it inserts the account's missing request_counts
--     rows, one for each kind, in kind order, then locks them as before; at
--     step 2 it inserts the settings row if it is missing, then locks it as
--     before. An account gone by then, because another deletion of it
--     committed first, fails a foreign key there, and the answer is
--     `not_found`, as it was. Its argument, answer, owner's rights and
--     (absent) grants are unchanged, and so is the rest of its body.
--   * private.stop_account: as in 20261209080000_request_limits.sql, with its
--     locks in the deletion's order: the account's tokens, in id order, then
--     its settings row; then the tokens revoked and the setting turned on;
--     then the ban, and last the sessions. Its arguments, answers, caller's
--     rights and (absent) grants are unchanged.
--
-- Three calls took a lock that names the account before a lower one, and
-- met a deletion in a cycle. An account's first counted capture with a token
-- (verify_capture_token) made its capture row, whose foreign key takes a
-- key-share lock on auth.users, then waited for its token; QA saw 256
-- deadlocks in 300 such races. An account's first-ever setting change made
-- its settings row, then its trigger waited for the account's advisory lock
-- (decision 139). And stop_account banned the account, a lock on
-- auth.users, then waited for its tokens; QA saw 48 deadlocks in 50 races.
--
-- Rollback: restore delete_account_now from
-- 20261222140000_delete_account_forgets_last.sql, and stop_account from
-- 20261209080000_request_limits.sql.

-- ---------------------------------------------------------------------------
-- delete_account_now: delete one account and everything in it, in one
-- transaction
--
-- One lock order (threat 92, decision 199). Every call that takes more than
-- one of these locks takes first the earliest it will ever take, so the
-- deletion waits for a call that got there first and never holds a lock
-- such a call holds while it waits on another. Foreign keys and triggers
-- count: a new row that names the account takes a key-share lock on its
-- auth.users row (8) as its statement ends, and a trigger's locks come where
-- it runs. Checked against each function's body on 16 December 2026, step 0
-- on 19 December 2026, and the rows made at steps 0 and 2 and stop_account
-- on 22 December 2026:
--
--   0. The account's request_counts rows, in kind order (USE-168). A kind's
--      row that is missing, the deletion makes first, for every kind, then
--      locks them all (USE-181). So a call that would make one meets the
--      deletion on it: one that got there first is waited for while the
--      deletion holds nothing it needs, and one that comes later waits while
--      it holds nothing, then fails its foreign key. Every writer takes its
--      row as the first lock of a call of its own: take_request and
--      verify_capture_token through count_request, take_image_units and
--      take_image_request through count_request_units and count_image_sent,
--      count_file_read, and review_sign_in; the request guard before a Data
--      API call takes no row lock. A row the deletion makes takes its own
--      key share on auth.users from here on. Only a lock for update or a
--      change of a key conflicts with that, and each call that takes one
--      takes it before any lower lock (another deletion of the account,
--      mark_review_account, the sign-in service changing the address), or is
--      the dashboard's deletion, left below.
--   1. The account's capture tokens, in id order. capture_with_token takes
--      its token's row first and the account's advisory lock (3) only when
--      it inserts the item. stop_account takes them first as well (USE-195).
--   2. The account's settings row, made first if it is missing (USE-181),
--      then locked: a first-ever setting change, or a stop of an account
--      that has none, meets the deletion on it. Changing a setting writes
--      the row, then its trigger takes the advisory lock (3) exclusive;
--      stop_account takes the row after the tokens. The row the deletion
--      makes says "analyze", so its trigger returns at once.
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
--      ai_credit_events, account_keys, item_deletions) holds a key-share
--      lock on it, which the deletion waits for; one that comes after the
--      deletion waits for it, then fails its foreign key or finds nothing.
--      record_ai_credit, record_ai_quota, ai_check_app and job_account_key
--      take one row of their own and wait for nothing the deletion holds.
--      stop_account bans the account here, after the tokens and the
--      settings row, then ends its sessions, as the cascade does (USE-195).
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
-- What is left (threat 92): a deletion in the Supabase dashboard or with the
-- account-administration API takes auth.users first, so it can still meet a
-- picture request, a token capture, a setting change, stop_account or a
-- worker run of that account in a cycle, and Postgres aborts one side. Two
-- cycles with the sign-in service, found from its code and not reproduced:
-- an account's first verification of a new authenticator app, whose factor
-- row the service holds while review_account_no_factor (USE-110) waits for a
-- key-share lock on auth.users and (8)'s cascade waits for the factor (USE-228);
-- Google sign-in's return for an account that exists, which writes the
-- account's identity, then waits for auth.users, while (8)'s cascade waits
-- for the identity (USE-243). The app's server function tries the deletion
-- once more after a deadlock. A session's renewal takes the account's row
-- first, without waiting (refresh_takes_account_first, in
-- 20261222140000_delete_account_forgets_last.sql), so it meets no deletion
-- in a cycle.
--
-- What the deletion cannot clear (threat 233): a sign-in service request
-- that read the account before the deletion committed and writes only
-- after it, such as a sign-out, an authenticator app's removal or a Google
-- sign-in's return, from another device in those milliseconds. The
-- service's database library does not check that an update or delete found
-- a row, so such a request finishes once the account has gone and keeps
-- its log row, and a Google sign-in its flow-state row.
--
-- Answers `deleted`, or `not_found` when there is no such account, also when
-- another deletion of it commits while this one waits at steps 0 to 2.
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

  begin
    -- USE-181: the missing request counts made, then all of them locked (0 in the comment above).
    insert into private.request_counts (user_id, kind, minute_start, minute_count, day, day_count)
    select p_user, k.kind, pg_catalog.now(), 0, (pg_catalog.now() at time zone 'utc')::date, 0
      from pg_catalog.unnest(array['capture', 'export', 'image', 'item', 'review', 'search']) as k(kind)
     order by k.kind
    on conflict (user_id, kind) do nothing;
    -- USE-168: the request counts first (0 in the comment above).
    perform 1 from private.request_counts r where r.user_id = p_user order by r.kind for update;
    perform 1 from public.capture_tokens t where t.user_id = p_user order by t.id for update;
    -- USE-181: the settings row made if it is missing, then locked (2 in the comment above).
    insert into public.user_settings (user_id, skip_ai_by_default) values (p_user, false)
    on conflict (user_id) do nothing;
    perform 1 from public.user_settings s where s.user_id = p_user for update;
  exception when foreign_key_violation then
    -- Another deletion of the account committed while this one waited.
    return 'not_found';
  end;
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
-- stop_account: stop one account at once, from the SQL Editor
--
-- In one transaction:
--   * revokes its capture tokens;
--   * turns on its "Don't analyze new items", which also stops its items still
--     waiting to be read (USE-54), so no more AI is spent for it;
--   * bans it from signing in for 100 years, the sign-in service's own form
--     of a ban (`ban_duration`). Not 'infinity': the sign-in service reads
--     the column into a time and cannot read that value;
--   * deletes its sessions, so the request guard refuses its next request at
--     once and the proxy signs each browser out (USE-48). Each session's
--     refresh tokens go with it.
-- Nothing is deleted: the account's items, files and settings stay.
--
-- In the order an account's deletion takes the same rows (USE-195, threat
-- 92, decision 199): the tokens, in id order, then the settings row, each
-- locked before anything is written; the setting's trigger then takes the
-- account's advisory lock, its items and its jobs; the ban, which locks
-- auth.users, comes after those, and the sessions last, as the deletion's
-- cascade takes them. The ban used to come first: a deletion that held the
-- tokens then waited for auth.users while the stop waited for the tokens, a
-- deadlock QA saw in 48 of 50 races. An account with no settings row meets
-- the deletion on the row the deletion makes (delete_account_now, step 2).
--
-- Caller's rights, and no API role or the service role may call it: only the
-- database owner, in the SQL Editor (README, "Stopping an account").
-- Returns how many sessions were ended and tokens revoked.
-- ---------------------------------------------------------------------------
create or replace function private.stop_account(
  p_email text,
  out sessions_ended integer,
  out tokens_revoked integer
)
returns record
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

  -- USE-195: the deletion's order (threat 92): the tokens, then the settings row, then auth.users.
  perform 1 from public.capture_tokens t where t.user_id = v_user order by t.id for update;
  perform 1 from public.user_settings s where s.user_id = v_user for update;

  update public.capture_tokens t set revoked_at = pg_catalog.now() where t.user_id = v_user and t.revoked_at is null;
  get diagnostics tokens_revoked = row_count;

  insert into public.user_settings (user_id, skip_ai_by_default) values (v_user, true)
  on conflict (user_id) do update set skip_ai_by_default = true;

  update auth.users set banned_until = pg_catalog.now() + interval '100 years' where id = v_user;

  delete from auth.sessions s where s.user_id = v_user;
  get diagnostics sessions_ended = row_count;
end;
$$;

revoke all on function private.stop_account(text) from public, anon, authenticated, service_role;
