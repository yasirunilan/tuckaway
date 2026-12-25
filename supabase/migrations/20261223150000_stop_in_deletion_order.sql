-- Stopping an account takes its locks in an account deletion's order from
-- the deletion's first step, so a stop completes on its first run (USE-262,
-- threat 92, decision 234).
--
--   * private.stop_account: as in 20261223130000_plain_address.sql, with two
--     additions: the deletion's step 0 (the account's missing request_counts
--     rows made in kind order, then all of them locked; the rows it made are
--     removed again at its end, so a stop leaves the counts as they were),
--     and the account's auth.users row `for update`, the lock the deletion's
--     delete takes at step 8, after the setting is turned on and before the
--     ban. A stop then meets every other call as a deletion does: one that
--     holds the account's rows first is waited for, and one that comes later
--     waits for the stop or fails at once.
--   * private.refresh_takes_account_first: as in
--     20261222140000_delete_account_forgets_last.sql, with its first
--     condition changed, so that a session's renewal never meets a stop or a
--     deletion in a deadlock. The trigger itself is unchanged.
--
-- Each keeps its arguments, answers, rights, pinned search path and grants,
-- and each is marked USE-262. No table, column, policy or grant is added.
--
-- Rollback: restore private.stop_account from
-- 20261223130000_plain_address.sql, and private.refresh_takes_account_first
-- from 20261222140000_delete_account_forgets_last.sql.

-- ---------------------------------------------------------------------------
-- stop_account: as in 20261223130000_plain_address.sql, in the order an
-- account's deletion takes the same rows from its first step (USE-195,
-- USE-262, threat 92, decisions 199 and 234):
--
--   1. the address check and the lookup (USE-301);
--   2. the account's request counts: the missing rows made, one per kind,
--      in kind order, with the deletion's own statement, then all of them
--      locked, as the deletion's step 0 does;
--   3. the tokens, in id order, then the settings row;
--   4. the tokens revoked, then "Don't analyze new items" turned on, whose
--      trigger takes the account's advisory lock, its items and its jobs;
--   5. the account's auth.users row, `for update`, as the deletion's delete
--      takes it: after the setting's trigger, before the ban;
--   6. the ban, then the sessions, as the deletion's cascade takes them;
--   7. the request-count rows it made at 2 removed, and no other.
--
-- At its end it removes only the rows it made, so a sign-up nobody claimed
-- still has no request counts after a stop; the deletion's order with the
-- sign-up sweep relies on that (see the header of
-- 20261223100000_delete_account_identities_first.sql).
--
-- A deletion that comes first makes its count rows first: the stop then
-- waits there holding nothing, and fails its foreign key (23503) once the
-- deletion has committed. No exception is caught.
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
  v_email text;
  v_users uuid[];
  v_user  uuid;
  v_made  text[];
begin
  -- USE-301: an address that isn't plain is refused before any lookup.
  v_email := private.plain_address(p_email);
  if v_email is null then
    raise exception 'That address is not plain. Nothing was changed.' using errcode = '22023';
  end if;
  select pg_catalog.array_agg(u.id) into v_users
    from auth.users u
   where pg_catalog.lower(u.email) = v_email;
  if v_users is null then
    raise exception 'No account has that address.' using errcode = 'P0002';
  end if;
  if pg_catalog.cardinality(v_users) > 1 then
    raise exception 'More than one account has that address.' using errcode = 'P0003';
  end if;
  v_user := v_users[1];

  -- USE-262: the deletion's step 0 (threat 92): the missing request counts made, then all of them locked.
  with made as (
    insert into private.request_counts (user_id, kind, minute_start, minute_count, day, day_count)
    select v_user, k.kind, pg_catalog.now(), 0, (pg_catalog.now() at time zone 'utc')::date, 0
      from pg_catalog.unnest(array['capture', 'export', 'image', 'item', 'review', 'search']) as k(kind)
     order by k.kind
    on conflict (user_id, kind) do nothing
    returning kind
  )
  select coalesce(pg_catalog.array_agg(m.kind), '{}') into v_made from made m;
  perform 1 from private.request_counts r where r.user_id = v_user order by r.kind for update;

  -- USE-195: the deletion's order (threat 92): the tokens, then the settings row, then auth.users.
  perform 1 from public.capture_tokens t where t.user_id = v_user order by t.id for update;
  perform 1 from public.user_settings s where s.user_id = v_user for update;

  update public.capture_tokens t set revoked_at = pg_catalog.now() where t.user_id = v_user and t.revoked_at is null;
  get diagnostics tokens_revoked = row_count;

  insert into public.user_settings (user_id, skip_ai_by_default) values (v_user, true)
  on conflict (user_id) do update set skip_ai_by_default = true;

  -- USE-262: the account's row, as the deletion's delete takes it: after the setting, before the ban.
  perform 1 from auth.users u where u.id = v_user for update;

  update auth.users set banned_until = pg_catalog.now() + interval '100 years' where id = v_user;

  delete from auth.sessions s where s.user_id = v_user;
  get diagnostics sessions_ended = row_count;

  -- USE-262: the request counts it made removed, so a stop leaves the counts as they were.
  delete from private.request_counts r where r.user_id = v_user and r.kind = any (v_made);
end;
$$;

revoke all on function private.stop_account(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- refresh_takes_account_first: as in
-- 20261222140000_delete_account_forgets_last.sql, which says why a session's
-- renewal takes the account's row first, with a key share and without
-- waiting. It now does so at every write that sets a refresh token's
-- `revoked`, and the trigger, on `revoked`, stays as it was.
-- ---------------------------------------------------------------------------
create or replace function private.refresh_takes_account_first()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  -- USE-262: every write that sets revoked takes the account's row first.
  if not coalesce(new.revoked, false) then
    return new;
  end if;
  perform 1 from auth.users u where u.id = new.user_id::uuid for key share nowait;
  return new;
end;
$$;

revoke all on function private.refresh_takes_account_first() from public, anon, authenticated, service_role;
grant execute on function private.refresh_takes_account_first() to supabase_auth_admin;
