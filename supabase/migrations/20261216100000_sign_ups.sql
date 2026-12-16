-- A new person can create an account from the sign-in page (USE-106,
-- decisions 135 and 136, threats 226 to 228).
--
--   * account_limits: gains accounts_max, 30 (the owner's answer to USE-98
--     question 20). 0 closes sign-ups at once, with no redeploy.
--   * counted_accounts: the accounts that take a place under accounts_max
--   * sign_up_state: open, full or closed, for the create-account step. The
--     one place later issues add reasons to (USE-104's full_today, USE-108's
--     sign-ups closed by themselves).
--   * sign_up_room and its trigger on auth.users: the backstop, so two
--     sign-ups at the same moment cannot pass accounts_max
--   * sign_up_address_taken: whether the typed address already has an
--     account, so the sign-up module never touches one (see below)
--   * unclaimed_sign_ups and remove_unclaimed_sign_up: the scheduled run
--     removes sign-ups nobody claimed within an hour
--
-- How an account is made. The app's server makes it, in one module that
-- holds the service key (src/lib/auth/sign-up.ts, CLAUDE.md rule 2): an
-- invitation that is never sent, confirmed at once, as `pnpm owner:create`
-- does. The invitation carries a marker in the user metadata,
-- `tuckaway_sign_up`, a random id for that one request. The sign-in
-- service's own "Allow new users to sign up" stays off, so this is the only
-- way an account is made by anyone but the deployer.
--
-- The marker is in user metadata, which the account itself can write once
-- signed in. It is read only while the account has never signed in
-- (last_sign_in_at is null), when no session has ever existed to write it.
-- After the first sign-in, last_sign_in_at decides and the marker means
-- nothing.
--
-- Checked on a private local stack on 16 December 2026, before this was
-- written: the metadata of an invitation is in the row a BEFORE INSERT
-- trigger sees; last_sign_in_at stays null through the invitation and the
-- confirmation and is set by the first code check; an invitation for a
-- confirmed address answers email_exists and changes nothing; and a
-- security-definer function owned by postgres may delete from auth.users,
-- with the sign-in service's own rows going with it. One finding changed
-- the plan: an invitation for an address whose account was invited from the
-- dashboard and never confirmed rewrites that account's invitation
-- (confirmation_token, invited_at, confirmation_sent_at). So the module asks
-- sign_up_address_taken first and sends no invitation for an address that
-- has any account.

-- ---------------------------------------------------------------------------
-- account_limits: the numbers every account is held to, and the cap on
-- accounts
--
-- As in 20261209070000_file_limit.sql, with accounts_max added. Dropped and
-- made again because its result gains a column, which create or replace
-- cannot do. Nothing depends on it in the catalog: the functions that call
-- it name it in their bodies, which Postgres reads when they run.
-- ---------------------------------------------------------------------------
drop function private.account_limits();
create function private.account_limits(out items_max integer, out items_per_day integer, out files_bytes_max bigint, out accounts_max integer)
returns record
language sql
stable
set search_path = ''
as $$
  select 500, 50, 26214400::bigint, 30
$$;
revoke all on function private.account_limits() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- counted_accounts: the accounts that take a place under accounts_max
--
-- Every account, but for sign-ups nobody claimed within an hour: made by
-- the create-account step (the marker), never signed in, and more than an
-- hour old. Those stop counting, and the scheduled run removes them
-- (remove_unclaimed_sign_up). Accounts made by the deployer, the dashboard
-- or the tests carry no marker and always count.
-- ---------------------------------------------------------------------------
create function private.counted_accounts()
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.count(*)
    from auth.users u
   where not (u.raw_user_meta_data ? 'tuckaway_sign_up'
              and u.last_sign_in_at is null
              and u.created_at < pg_catalog.now() - interval '1 hour')
$$;
revoke all on function private.counted_accounts() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- sign_up_state: whether the create-account step may make an account now
--
-- `closed` when accounts_max is 0, `full` when the counted accounts reach
-- it, `open` otherwise. Never a number. Called by the create-account step's
-- server function with the publishable key and no session, so it is granted
-- to anon only. It says what the step says to everyone anyway.
-- ---------------------------------------------------------------------------
create function public.sign_up_state()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_max integer;
begin
  select l.accounts_max into v_max from private.account_limits() l;
  if v_max is null or v_max <= 0 then
    return 'closed';
  end if;
  if private.counted_accounts() >= v_max then
    return 'full';
  end if;
  return 'open';
end
$$;
revoke all on function public.sign_up_state() from public, anon, authenticated, service_role;
grant execute on function public.sign_up_state() to anon;

-- ---------------------------------------------------------------------------
-- sign_up_room: the backstop under sign_up_state
--
-- Two sign-ups can both read `open` with one place left. This trigger runs
-- inside the sign-in service's insert of the account, takes one advisory
-- lock in a key space of its own (not the item, file, skip or claim keys),
-- and counts again: the second insert waits for the first to commit, sees
-- it, and is refused with TA001. The sign-in service answers that with a
-- 500, "Database error saving new user", which the server function reads as
-- "ask sign_up_state again".
--
-- A row with no marker is let through at once: `pnpm owner:create`, the
-- dashboard and the tests make accounts this does not limit.
-- ---------------------------------------------------------------------------
create function private.sign_up_room()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max integer;
begin
  if not coalesce(new.raw_user_meta_data ? 'tuckaway_sign_up', false) then
    return new;
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('tuckaway.sign_up_room', 0));
  select l.accounts_max into v_max from private.account_limits() l;
  if v_max is null or v_max <= 0 or private.counted_accounts() >= v_max then
    raise exception 'no room for a new account' using errcode = 'TA001';
  end if;
  return new;
end
$$;
revoke all on function private.sign_up_room() from public, anon, authenticated, service_role;
grant execute on function private.sign_up_room() to supabase_auth_admin;

create trigger sign_up_room
  before insert on auth.users
  for each row execute function private.sign_up_room();

-- ---------------------------------------------------------------------------
-- sign_up_address_taken: whether an account already uses this address
--
-- For the sign-up module only (service role), about the one address a
-- visitor typed, before it sends an invitation. True for any account,
-- confirmed or not, stopped or not, so the module changes none of them.
-- The address is compared as the sign-in service stores it: trimmed and in
-- lower case. The answer never leaves the server: the step replies the same
-- for every address (threat 37).
-- ---------------------------------------------------------------------------
create function public.sign_up_address_taken(p_email text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_email is null or pg_catalog.length(p_email) not between 3 and 254 then
    raise exception 'sign_up_address_taken: invalid arguments' using errcode = '22023';
  end if;
  return exists (
    select 1 from auth.users u
     where pg_catalog.lower(u.email) = pg_catalog.lower(pg_catalog.btrim(p_email))
  );
end
$$;
revoke all on function public.sign_up_address_taken(text) from public, anon, authenticated, service_role;
grant execute on function public.sign_up_address_taken(text) to service_role;

-- ---------------------------------------------------------------------------
-- unclaimed_sign_ups: the sign-ups nobody claimed within an hour
--
-- Ids only, oldest first, the rows counted_accounts leaves out. For the
-- scheduled run (src/lib/worker/sign-ups.ts), which removes them one at a
-- time with remove_unclaimed_sign_up.
-- ---------------------------------------------------------------------------
create function public.unclaimed_sign_ups(p_limit integer)
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_limit is null or p_limit < 1 or p_limit > 50 then
    raise exception 'unclaimed_sign_ups: invalid arguments' using errcode = '22023';
  end if;
  return query
    select u.id
      from auth.users u
     where u.raw_user_meta_data ? 'tuckaway_sign_up'
       and u.last_sign_in_at is null
       and u.created_at < pg_catalog.now() - interval '1 hour'
     order by u.created_at, u.id
     limit p_limit;
end
$$;
revoke all on function public.unclaimed_sign_ups(integer) from public, anon, authenticated, service_role;
grant execute on function public.unclaimed_sign_ups(integer) to service_role;

-- ---------------------------------------------------------------------------
-- remove_unclaimed_sign_up: delete one sign-up nobody claimed
--
-- Locks the one account row, then checks again under that lock everything
-- unclaimed_sign_ups checked, and that the account has no items. A code
-- check that lands at the same moment waits on the row lock: if it commits
-- first, last_sign_in_at is set and nothing is deleted. The sign-in
-- service's own rows (identities, sessions, factors) and every app table go
-- with the account (on delete cascade). True when it deleted the account.
-- ---------------------------------------------------------------------------
create function public.remove_unclaimed_sign_up(p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_user_id is null then
    raise exception 'remove_unclaimed_sign_up: invalid arguments' using errcode = '22023';
  end if;
  select u.id into v_id
    from auth.users u
   where u.id = p_user_id
     and u.raw_user_meta_data ? 'tuckaway_sign_up'
     and u.last_sign_in_at is null
     and u.created_at < pg_catalog.now() - interval '1 hour'
   for update;
  if v_id is null then
    return false;
  end if;
  if exists (select 1 from public.items i where i.user_id = v_id) then
    return false;
  end if;
  delete from auth.users where id = v_id;
  return found;
end
$$;
revoke all on function public.remove_unclaimed_sign_up(uuid) from public, anon, authenticated, service_role;
grant execute on function public.remove_unclaimed_sign_up(uuid) to service_role;
