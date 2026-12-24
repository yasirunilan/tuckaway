-- The owner's functions that take an account's address refuse an address
-- that isn't plain, before they look up any account (USE-301, threat 292,
-- decision 232).
--
--   * private.plain_address: the one check, by the README's rule
--     ("Requests about an account"). It returns the address trimmed and in
--     lower case when it is plain, and null when it isn't.
--   * private.delete_account: as in 20261216160000_delete_account.sql, with
--     the check first. An address that isn't plain answers `not_plain` and
--     changes nothing; the lookup then uses the value the check returned.
--   * private.stop_account: as in 20261222150000_deletion_rows_first.sql,
--     and private.restart_account: as in
--     20261223060000_stopped_account_checks.sql, each with the check first.
--     An address that isn't plain raises 22023 and changes nothing, as an
--     unknown address raises P0002; the lookup then uses the value the
--     check returned.
--
-- Each answer is the same whether or not an account has that address, so a
-- refusal never says whether one exists. The three keep their arguments,
-- answers, caller's rights and (absent) grants; only their first statements
-- and their lookups change, and each is marked USE-301. Null or empty text
-- isn't plain either: it now answers `not_plain` or raises 22023, where it
-- answered `not_found` or raised P0002.
--
-- Unchanged: delete_account_now, which deletes by id; forget_sign_in_records,
-- which takes the stored address and never this check, so an account whose
-- real address isn't plain can still be deleted by its id; the locks and
-- their order (threat 92); and mark_review_account, which takes the
-- deployment's own review address.
--
-- No table, column, policy or grant is added. The new function is revoked
-- from every API role and the service role, like the three that call it.

-- ---------------------------------------------------------------------------
-- plain_address: before a single @, letters a to z in either case, digits,
-- dots, hyphens, underscores and plus signs; after it, letters, digits, dots
-- and hyphens. Spaces at either end are taken off first (btrim takes only
-- spaces).
-- ---------------------------------------------------------------------------
create function private.plain_address(p_email text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
           when pg_catalog.btrim(p_email) ~ '^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$'
           then pg_catalog.lower(pg_catalog.btrim(p_email))
         end
$$;

revoke all on function private.plain_address(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- delete_account: the owner deletes one account by its address, from the
-- SQL Editor, for a request sent by email (README, "Deleting an account";
-- USE-118's rule: the request came from the account's own address and was
-- confirmed by a reply to it).
--
-- Caller's rights, like stop_account: only the database owner can run it.
-- An address that isn't plain answers `not_plain`, before any lookup.
-- Exactly one account: an unknown address answers `not_found` and an
-- address more than one account has answers `ambiguous`. None of the three
-- changes anything.
-- ---------------------------------------------------------------------------
create or replace function private.delete_account(p_email text)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_email text;
  v_users uuid[];
begin
  -- USE-301: an address that isn't plain is refused before any lookup.
  v_email := private.plain_address(p_email);
  if v_email is null then
    return 'not_plain';
  end if;
  select pg_catalog.array_agg(u.id) into v_users
    from auth.users u
   where pg_catalog.lower(u.email) = v_email;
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
-- stop_account: as in 20261222150000_deletion_rows_first.sql, which has the
-- order of its locks (USE-195, threat 92, decision 199), with the check
-- first. An address that isn't plain raises 22023 and changes nothing.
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

-- ---------------------------------------------------------------------------
-- restart_account: as in 20261223060000_stopped_account_checks.sql, which
-- starts a stopped account afresh in stop_account's order (USE-265, USE-195,
-- threat 92), with the check first. An address that isn't plain raises 22023
-- and changes nothing.
--
-- Caller's rights, and no API role or the service role may call it: only the
-- database owner, in the SQL Editor (README, "Stopping an account"). Returns
-- nothing.
-- ---------------------------------------------------------------------------
create or replace function private.restart_account(p_email text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_email text;
  v_users uuid[];
  v_user  uuid;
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

  if not private.account_stopped(v_user) then
    update auth.users set banned_until = null where id = v_user;
    return;
  end if;

  -- stop_account's order (USE-195, threat 92): the tokens, then auth.users, then the sessions.
  perform 1 from public.capture_tokens t where t.user_id = v_user order by t.id for update;
  update public.capture_tokens t set revoked_at = pg_catalog.now() where t.user_id = v_user and t.revoked_at is null;

  update auth.users set banned_until = null where id = v_user;

  delete from auth.sessions s where s.user_id = v_user;
end;
$$;

revoke all on function private.restart_account(text) from public, anon, authenticated, service_role;
