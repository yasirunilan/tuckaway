-- New sign-ups can't use up the day's sign-in emails (USE-104, decision 138,
-- threat 231).
--
-- The mail provider's free plan sends 100 emails a day and 3,000 a month,
-- and the sign-in service sends at most 20 an hour (decision 115). Every
-- sign-in code is one of them. New accounts get only part of that, so the
-- people who already have an account, the owner included, always get their
-- code.
--
--   * sign_in_emails: one row per email the sign-in service sends, counted
--     from its own "sent" columns by a trigger on auth.users. No address, no
--     content: an account id, a time, a kind, and whether the account had
--     ever signed in. Kept 40 days, even after the account is deleted (the
--     owner, 16 December 2026).
--   * sign_up_email_limits: the owner's three numbers, beside
--     account_limits(), changed with one line in the SQL Editor (README).
--   * sign_up_state: gains full_month, full_day and full_hour after closed
--     and full. Still a word, never a number, still the one function a
--     visitor may call. It replaces 20261216170000_capacity.sql's body, so
--     USE-108's latch branch is copied here unchanged: a body without it
--     would reopen sign-ups while the latch is set.
--
-- What is counted, and what is not. The sign-in service stamps
-- recovery_sent_at when it has sent a code (or a reset email),
-- email_change_sent_at for a change of address, and reauthentication_sent_at
-- for a reauthentication code, each after the mail provider accepted the
-- email. confirmation_sent_at is not counted: the sign-up module
-- (src/lib/auth/sign-up.ts) and `pnpm owner:create` make an account with an
-- invitation that is never sent, and that still stamps confirmation_sent_at.
-- Counting it would add a row for a new address and none for one that has
-- an account, so "Send code" itself would move the state differently by
-- address (threat 37). With the sign-in service's own sign-ups off, no
-- confirmation email is sent to anyone but by the owner from the dashboard.
--
-- An email counts as a new account's while the account has never signed
-- in: USE-106's sign-ups before their first code, and accounts made by
-- `pnpm owner:create` that nobody has signed in to yet.

-- ---------------------------------------------------------------------------
-- sign_in_emails: one row per sign-in email sent
--
-- Rule 1: user_id is not null and row-level security is on, with no policy
-- and no privilege for any API role or the service role, so nothing outside
-- the database reads or writes it. There is no foreign key on purpose:
-- deleting an account must not give its emails back to the share
-- (decision 138).
-- ---------------------------------------------------------------------------
create table private.sign_in_emails (
  user_id     uuid        not null,
  sent_at     timestamptz not null default now(),
  kind        text        not null check (kind in ('code', 'email_change', 'reauthentication')),
  new_account boolean     not null
);
create index sign_in_emails_sent_at_idx on private.sign_in_emails (sent_at);
alter table private.sign_in_emails enable row level security;
revoke all on table private.sign_in_emails from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- sign_up_email_limits: the share of sign-in emails new accounts may use
--
-- per_hour: new-account emails in any 60 minutes (a rolling window, so 10
-- of the sign-in service's 20 an hour are always left for existing users).
-- per_day: new-account emails in a UTC day, out of the mail provider's 100.
-- month_stop: every sign-in email in a UTC month, out of its 3,000; past
-- it, new sign-ups stop so the rest of the month is left for existing users.
-- A value that is null or below 1 counts as reached (sign_up_state).
--
-- The owner changes them with one line in the SQL Editor (README, "Opening
-- and closing sign-ups"):
--   create or replace function private.sign_up_email_limits(out per_hour integer, out per_day integer, out month_stop integer) returns record language sql stable set search_path = '' as $$ select 10, 50, 2400 $$;
-- ---------------------------------------------------------------------------
create function private.sign_up_email_limits(out per_hour integer, out per_day integer, out month_stop integer)
returns record
language sql
stable
set search_path = ''
as $$
  select 10, 50, 2400
$$;
revoke all on function private.sign_up_email_limits() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- count_sign_in_email: the trigger function that records one email
--
-- Runs inside the sign-in service's own write, after the email has gone, so
-- it counts every code however it was asked for: the sign-in page, the
-- create-account step, "Send a new code", or a direct call to the sign-in
-- service. It must never fail that write: the code would not be saved, and
-- the person would hold a code that does not work. So everything it does is
-- in a block that swallows any error; losing one count is the lesser harm.
--
-- It also removes rows older than 40 days, at most 100 at a time, skipping
-- any row another transaction holds, so it never waits on a lock.
--
-- Owned by postgres with its owner's rights, as sign_up_claim is. No role
-- is granted EXECUTE: Postgres checks that when the trigger is made, not
-- when it fires.
-- ---------------------------------------------------------------------------
create function private.count_sign_in_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    insert into private.sign_in_emails (user_id, sent_at, kind, new_account)
    values (
      new.id,
      pg_catalog.now(),
      case
        when new.recovery_sent_at is not null and new.recovery_sent_at is distinct from old.recovery_sent_at then 'code'
        when new.email_change_sent_at is not null and new.email_change_sent_at is distinct from old.email_change_sent_at then 'email_change'
        else 'reauthentication'
      end,
      old.last_sign_in_at is null
    );

    delete from private.sign_in_emails
     where ctid in (select e.ctid
                      from private.sign_in_emails e
                     where e.sent_at < pg_catalog.now() - interval '40 days'
                     limit 100
                       for update skip locked);
  exception when others then
    null;
  end;
  return null;
end
$$;
revoke all on function private.count_sign_in_email() from public, anon, authenticated, service_role;

create trigger count_sign_in_email
  after update of recovery_sent_at, email_change_sent_at, reauthentication_sent_at on auth.users
  for each row
  when (   (new.recovery_sent_at         is not null and new.recovery_sent_at         is distinct from old.recovery_sent_at)
        or (new.email_change_sent_at     is not null and new.email_change_sent_at     is distinct from old.email_change_sent_at)
        or (new.reauthentication_sent_at is not null and new.reauthentication_sent_at is distinct from old.reauthentication_sent_at))
  execute function private.count_sign_in_email();

-- ---------------------------------------------------------------------------
-- sign_up_state: whether the create-account step may make an account now
--
-- The first answer that applies wins:
--   1. closed      accounts_max is 0 (the owner's switch), then USE-108's
--                  capacity latch (20261216170000_capacity.sql)
--   2. full        the counted accounts reach accounts_max
--   3. full_month  every sign-in email this UTC month reaches month_stop
--   4. full_day    new-account emails this UTC day reach per_day
--   5. full_hour   new-account emails in the last 60 minutes reach per_hour
--   6. open
-- closed and full stay first, so a first sign-in refused by sign_up_claim
-- still reads as full or closed at the code step (src/lib/auth/no-room.ts).
-- Among the email limits, the one that lasts longest wins, so the time the
-- step shows is never too early.
--
-- Never a number, and nothing about any address. Called by the
-- create-account step's server function with the publishable key and no
-- session, so it is granted to anon only.
-- ---------------------------------------------------------------------------
create or replace function public.sign_up_state()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_max        integer;
  v_per_hour   integer;
  v_per_day    integer;
  v_month_stop integer;
  v_month_start constant timestamptz := pg_catalog.date_trunc('month', pg_catalog.now() at time zone 'utc') at time zone 'utc';
  v_day_start   constant timestamptz := pg_catalog.date_trunc('day', pg_catalog.now() at time zone 'utc') at time zone 'utc';
  v_hour_start  constant timestamptz := pg_catalog.now() - interval '60 minutes';
  v_month      bigint;
  v_day        bigint;
  v_hour       bigint;
begin
  -- 1 and 2: the owner's switch, the capacity latch and the cap on accounts
  -- (USE-106, USE-108).
  select l.accounts_max into v_max from private.account_limits() l;
  if v_max is null or v_max <= 0 then
    return 'closed';
  end if;
  -- USE-108: closed by the latch, with the same word as the owner's cap of 0.
  if private.signups_closed_by_capacity() then
    return 'closed';
  end if;
  if private.counted_accounts() >= v_max then
    return 'full';
  end if;

  -- 3 to 5: the share of sign-in emails (USE-104).
  select l.per_hour, l.per_day, l.month_stop into v_per_hour, v_per_day, v_month_stop
    from private.sign_up_email_limits() l;
  select pg_catalog.count(*) filter (where e.sent_at >= v_month_start),
         pg_catalog.count(*) filter (where e.new_account and e.sent_at >= v_day_start),
         pg_catalog.count(*) filter (where e.new_account and e.sent_at > v_hour_start)
    into v_month, v_day, v_hour
    from private.sign_in_emails e
   where e.sent_at >= least(v_month_start, v_hour_start);
  if v_month_stop is null or v_month_stop < 1 or v_month >= v_month_stop then
    return 'full_month';
  end if;
  if v_per_day is null or v_per_day < 1 or v_day >= v_per_day then
    return 'full_day';
  end if;
  if v_per_hour is null or v_per_hour < 1 or v_hour >= v_per_hour then
    return 'full_hour';
  end if;

  return 'open';
end
$$;
revoke all on function public.sign_up_state() from public, anon, authenticated, service_role;
grant execute on function public.sign_up_state() to anon;
