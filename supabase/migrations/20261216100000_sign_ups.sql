-- A new person can create an account from the sign-in page (USE-106,
-- decisions 135 and 136, threats 226 to 228).
--
--   * account_limits: gains accounts_max, 30 (the owner's answer to USE-98
--     question 20). 0 closes sign-ups at once, with no redeploy.
--   * counted_accounts: the accounts that take a place under accounts_max.
--     A sign-up nobody has claimed yet (never signed in) takes none.
--   * sign_up_state: open, full or closed, for the create-account step. The
--     one place later issues add reasons to (USE-104's full_today, USE-108's
--     sign-ups closed by themselves).
--   * sign_up_claim and its trigger on auth.users: the cap itself, checked
--     at a sign-up's first sign-in, so two first sign-ins at the same moment
--     cannot pass accounts_max
--   * sign_up_address_taken: whether the typed address already has an
--     account, so the sign-up module never touches one (see below)
--   * unclaimed_sign_ups and remove_unclaimed_sign_up: the scheduled run
--     removes sign-ups nobody claimed within an hour, once their newest code
--     has expired, and every one nobody claimed within 24 hours, whatever
--     its codes
--
-- Why the cap is checked at the first sign-in and not when the account is
-- made (QA and the architect, 16 December 2026). If making an account took
-- a place, the state would change with whether the address already had an
-- account, and anyone could read it: with one place left, a sign-up for an
-- unknown address turned the state to `full` and one for a known address
-- left it `open` (threat 37). So no request changes the count, whatever
-- the address, and the place is taken when whoever holds the inbox enters
-- the code. The price, accepted by the owner on 16 December 2026 (USE-106,
-- comment a29b761d): when the last place goes between someone's "Send
-- code" and their code, they are turned away at the code step. Their code
-- is not used up, so it works for its 10 minutes if a place opens.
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
-- Every account but a sign-up nobody has claimed: made by the create-account
-- step (the marker) and never signed in, whatever its age. A sign-up takes
-- its place at its first sign-in (sign_up_claim, below), so the count never
-- changes with a request to create an account, and nothing it answers can
-- depend on the address typed. Accounts made by the deployer, the dashboard
-- or the tests carry no marker and always count, signed in or not.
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
   where not (coalesce(u.raw_user_meta_data ? 'tuckaway_sign_up', false)
              and u.last_sign_in_at is null)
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
-- sign_up_claim: the cap, at a sign-up's first sign-in
--
-- Runs inside the sign-in service's update of the account when a right code
-- is entered for a sign-up that has never signed in (the marker, and
-- last_sign_in_at going from null to a time). The sign-in service has
-- locked the account's row by then. This takes one advisory lock in a key
-- space of its own (not the item, file, skip or claim keys), so first
-- sign-ins of different sign-ups wait for each other, then counts: the
-- account being claimed is not counted yet, so with no place left it is
-- refused with TA001. The sign-in service answers that with a 500,
-- "Database error granting user", and rolls everything back: no session,
-- last_sign_in_at still null, and the code not used up, so it works if a
-- place opens while it is valid. The app reads that 500 as "ask
-- sign_up_state" (verifyCode).
--
-- Every first sign-in goes through it, however late, so the cap holds for a
-- claim after an hour too. An account with no marker (`pnpm owner:create`,
-- the dashboard, the tests) is never refused here, and an account that has
-- signed in before is not either: the trigger's `when` lets only a first
-- sign-in of a sign-up through.
--
-- Locks: the sign-in service's row lock, then this advisory lock. A removal
-- takes only the row lock, and `owner:create` neither, so there is no cycle.
--
-- No role is granted EXECUTE on it, the sign-in service's included: Postgres
-- checks that privilege when a trigger is created, not when it fires, so a
-- grant would gate nothing. The revokes are tidiness, not a guard; a trigger
-- function cannot be called on its own anyway.
-- ---------------------------------------------------------------------------
create function private.sign_up_claim()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_max integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('tuckaway.sign_up_claim', 0));
  select l.accounts_max into v_max from private.account_limits() l;
  if v_max is null or v_max <= 0 or private.counted_accounts() >= v_max then
    raise exception 'no room for a new account' using errcode = 'TA001';
  end if;
  return new;
end
$$;
revoke all on function private.sign_up_claim() from public, anon, authenticated, service_role;

create trigger sign_up_claim
  before update of last_sign_in_at on auth.users
  for each row
  when (old.last_sign_in_at is null
        and new.last_sign_in_at is not null
        and coalesce(old.raw_user_meta_data ? 'tuckaway_sign_up', false))
  execute function private.sign_up_claim();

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
-- unclaimed_sign_ups: the sign-ups nobody claimed
--
-- Ids only, oldest first: sign-ups never signed in, and either more than an
-- hour old with no code that could still be used, or more than 24 hours old
-- whatever their codes. The sign-in service stamps recovery_sent_at with
-- each code it sends, and a code lives 10 minutes (supabase/config.toml,
-- otp_expiry; src/lib/auth/config.test.ts holds the two together), so a
-- sign-up whose holder pressed "Send a new code" in the last 10 minutes is
-- kept until that code expires. Anyone can ask for a code for any address,
-- so without the 24 hours a stranger asking every 9 minutes would keep a
-- typed address held for ever; past it, a code that is still live goes with
-- the account. The hours no longer free a place (an unclaimed sign-up takes
-- none); they only limit how long a typed address is held. For the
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
       and (u.created_at < pg_catalog.now() - interval '24 hours'
            or (u.created_at < pg_catalog.now() - interval '1 hour'
                and (u.recovery_sent_at is null or u.recovery_sent_at < pg_catalog.now() - interval '10 minutes')))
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
-- unclaimed_sign_ups checked, and that the account has no items. A first
-- sign-in in progress holds the row lock, so the removal waits for it: if it
-- commits, last_sign_in_at is set, the row no longer matches, and nothing is
-- deleted. Without `for update` the delete would wait on the same lock and
-- then delete the account just claimed. (Within its first 24 hours, a code
-- that can still be used keeps the account out of reach anyway, by
-- recovery_sent_at; after them, and if that clock and the sign-in service's
-- ever disagree, the lock is what holds.) The sign-in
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
  delete from auth.users where id = v_id;
  return found;
end
$$;
revoke all on function public.remove_unclaimed_sign_up(uuid) from public, anon, authenticated, service_role;
grant execute on function public.remove_unclaimed_sign_up(uuid) to service_role;
