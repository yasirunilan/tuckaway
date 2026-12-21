-- USE-110: Google Play's reviewers sign in to one account, the review
-- account, with a fixed 24-digit review code in place of an emailed one
-- (threat 196, threats 260 to 263). The deployment's two settings give the
-- account's address and the code. This is the database's half:
--
--   * private.review_account marks the one account the review sign-in may
--     open. The owner marks it in the SQL Editor (mark_review_account). The
--     review sign-in acts only when the setting's address is the marked
--     account's, so a wrong setting opens nothing (threat 261);
--   * review_sign_in, for the service role only, is the review sign-in
--     module's one database call (src/lib/auth/review-sign-in.ts): whether
--     the address is the marked account's, whether the owner stopped it, and
--     the count of review sign-ins, 2 a minute from a store of 30 that
--     refills by one every 2 hours 24 minutes (decision 176), all before the
--     module asks the sign-in service for anything (threat 263);
--   * the database refuses the marked account an authenticator app (a
--     trigger on auth.mfa_factors), capture tokens (a trigger on
--     public.capture_tokens, TA002) and its own deletion (delete_own_account
--     answers 'review_account'), whatever the app shows (threat 262);
--   * my_review_account tells a session whether it is the review account, for
--     the lines the screens show in place of those controls;
--   * end_review_sessions signs out everything signed in to the account,
--     after its code changes.
--
-- The kind 'review' joins request_counts. Only review_sign_in counts it:
-- take_request, which any session can call with a kind of its choosing,
-- refuses it, so a session can't use up the reviewers' sign-ins.
--
-- Nothing changes for any other account. The app before this never calls
-- these functions, and this version calls them only while the review code's
-- setting is set, so the merge and the push work in either order.
--
-- Rollback:
--   drop trigger review_account_no_token on public.capture_tokens;
--   drop trigger review_account_no_factor on auth.mfa_factors;
--   drop function private.review_account_no_token(), private.review_account_no_factor(),
--     public.my_review_account(), public.review_sign_in(text), private.review_limits(),
--     private.end_review_sessions(), private.unmark_review_account(), private.mark_review_account(text);
--   drop table private.review_account;
--   then restore delete_own_account from 20261216160000_delete_account.sql,
--   take_request from 20261209080000_request_limits.sql and count_request_units
--   from 20261217110000_data_budget.sql, delete from private.request_counts
--   where kind = 'review', and put back the kind check without 'review'.

-- ---------------------------------------------------------------------------
-- review_account: the one marked account
--
-- At most one row: one_row can only be true, and it is unique. The account's
-- deletion removes the row. No role but the database owner may read or write
-- it, and the private schema is not served.
--
-- sign_ins and sign_ins_at are the store of review sign-ins (decision 176):
-- how many of its 30 were used as of sign_ins_at. One comes back every 8640
-- seconds, so the used part is worked out when it is read (review_sign_in).
-- A new mark starts full. The owner refills it with
-- `update private.review_account set sign_ins = 0;`.
-- ---------------------------------------------------------------------------
create table private.review_account (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  one_row     boolean not null default true unique check (one_row),
  marked_at   timestamptz not null default pg_catalog.now(),
  sign_ins    numeric not null default 0 check (sign_ins between 0 and 30),
  sign_ins_at timestamptz not null default pg_catalog.now()
);
alter table private.review_account enable row level security;
revoke all on private.review_account from public, anon, authenticated, service_role;

alter table private.request_counts
  drop constraint request_counts_kind_check,
  add constraint request_counts_kind_check check (kind in ('search', 'export', 'item', 'capture', 'image', 'review'));

-- ---------------------------------------------------------------------------
-- count_request_units: as in 20261217110000_data_budget.sql, with the kind
-- 'review'
-- ---------------------------------------------------------------------------
create or replace function private.count_request_units(p_user_id uuid, p_kind text, p_per_minute integer, p_per_day integer, p_units integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now          timestamptz := pg_catalog.now();
  v_today        date := (pg_catalog.now() at time zone 'utc')::date;
  v_cycle        date;
  v_minute_start timestamptz;
  v_minute_count integer;
  v_day          date;
  v_day_count    integer;
  v_wait         integer := 0;
begin
  if p_user_id is null then
    raise exception 'count_request needs an account' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('search', 'export', 'item', 'capture', 'image', 'review') then
    raise exception 'unknown request kind' using errcode = '22023';
  end if;
  if p_per_minute is null or p_per_minute < 1 or p_per_minute > 9999999
     or p_per_day is null or p_per_day < 1 or p_per_day > 9999999 then
    raise exception 'request limits must be from 1 to 9999999' using errcode = '22023';
  end if;
  if p_units is null or p_units < 1 or p_units > 40 then
    raise exception 'units must be from 1 to 40' using errcode = '22023';
  end if;

  if p_kind = 'image' then
    v_cycle := coalesce(private.capacity_count_start(v_today), private.capacity_cycle_start(v_today, 1::smallint));
  end if;

  insert into private.request_counts as c (user_id, kind, minute_start, minute_count, day, day_count, month_start, month_units, month_read_bytes)
  values (p_user_id, p_kind, v_now, p_units, v_today, p_units, v_cycle,
          case when v_cycle is null then null else 0 end,
          case when v_cycle is null then null else 0 end)
  on conflict (user_id, kind) do update set
    minute_start = case when v_now >= c.minute_start + interval '1 minute' then v_now else c.minute_start end,
    minute_count = case when v_now >= c.minute_start + interval '1 minute' then p_units else least(c.minute_count, 2147483600) + p_units end,
    day          = greatest(c.day, v_today),
    day_count    = case when c.day < v_today then p_units else least(c.day_count, 2147483600) + p_units end
  returning c.minute_start, c.minute_count, c.day, c.day_count
       into v_minute_start, v_minute_count, v_day, v_day_count;

  if v_minute_count > p_per_minute then
    v_wait := greatest(v_wait, pg_catalog.ceil(extract(epoch from (v_minute_start + interval '1 minute' - v_now)))::integer);
  end if;
  if v_day_count > p_per_day then
    v_wait := greatest(v_wait, pg_catalog.ceil(extract(epoch from (((v_day + 1)::timestamp at time zone 'utc') - v_now)))::integer);
  end if;
  if v_minute_count > p_per_minute or v_day_count > p_per_day then
    return greatest(v_wait, 1);
  end if;
  return 0;
end;
$$;

revoke all on function private.count_request_units(uuid, text, integer, integer, integer) from public, anon, authenticated, service_role;
-- verify_capture_token runs with the service role's rights and reaches this through count_request.
grant execute on function private.count_request_units(uuid, text, integer, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- take_request: as in 20261209080000_request_limits.sql, refusing the kind
-- 'review'
--
-- A session chooses the kind it counts, so without this one could fill the
-- review account's count of review sign-ins, its own or, as the review
-- account, the reviewers'. Refused like a kind that does not exist, before
-- anything is counted.
-- ---------------------------------------------------------------------------
create or replace function public.take_request(
  p_kind text,
  p_per_minute integer,
  p_per_day integer,
  out allowed boolean,
  out retry_after_seconds integer
)
returns record
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'take_request needs a signed-in account' using errcode = '42501';
  end if;
  if p_kind = 'review' then
    raise exception 'unknown request kind' using errcode = '22023';
  end if;
  retry_after_seconds := private.count_request(v_user, p_kind, p_per_minute, p_per_day);
  allowed := retry_after_seconds = 0;
end;
$$;

revoke all on function public.take_request(text, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.take_request(text, integer, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- mark_review_account: make one account the review account (owner only)
--
-- Run in the SQL Editor with the account's address, as stop_account is. It
-- refuses, with a fixed message, while another account is marked, and for
-- an account that has any authenticator factor (verified or not) or a live
-- capture token: the review account may have none (threat 262). Marking the
-- marked account again changes nothing. Answers the account's id.
--
-- It holds the account's auth.users row while it checks. A factor or a token
-- added at the same moment takes a key-share lock on that row first (the two
-- triggers below, and its own foreign key), so it either finishes before the
-- checks, which then see it, or waits for the mark, which it then meets.
-- ---------------------------------------------------------------------------
create function private.mark_review_account(p_email text)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_users  uuid[];
  v_user   uuid;
  v_marked uuid;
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

  perform 1 from auth.users u where u.id = v_user for update;

  select r.user_id into v_marked from private.review_account r;
  if v_marked = v_user then
    return v_user;
  end if;
  if v_marked is not null then
    raise exception 'Another account is the review account. Run select private.unmark_review_account(); first.';
  end if;
  if exists (select 1 from auth.mfa_factors f where f.user_id = v_user) then
    raise exception 'That account has an authenticator app. The review account can''t have one: remove it first.';
  end if;
  if exists (select 1 from public.capture_tokens t where t.user_id = v_user and t.revoked_at is null) then
    raise exception 'That account has a capture token that isn''t revoked. The review account can''t have one: revoke it first.';
  end if;

  insert into private.review_account (user_id) values (v_user);
  return v_user;
end;
$$;

revoke all on function private.mark_review_account(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- unmark_review_account: no account is the review account any more (owner only)
--
-- With the settings still set, the review code then opens nothing at once:
-- review_sign_in answers not_review. The account itself stays as it is.
-- ---------------------------------------------------------------------------
create function private.unmark_review_account()
returns void
language sql
security invoker
set search_path = ''
as $$
  delete from private.review_account r where r.one_row;
$$;

revoke all on function private.unmark_review_account() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- end_review_sessions: sign out everything signed in to the review account
-- (owner only)
--
-- For after the code changes: sessions made with the old code last until they
-- are ended (threat 260). It deletes the account's sessions, as stop_account
-- does, and nothing else: it bans nothing and leaves "Don't analyze new
-- items" alone. Answers how many it ended.
-- ---------------------------------------------------------------------------
create function private.end_review_sessions()
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user  uuid;
  v_ended integer;
begin
  select r.user_id into v_user from private.review_account r;
  if v_user is null then
    raise exception 'No account is the review account.' using errcode = 'P0002';
  end if;
  delete from auth.sessions s where s.user_id = v_user;
  get diagnostics v_ended = row_count;
  return v_ended;
end;
$$;

revoke all on function private.end_review_sessions() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- review_limits: review sign-ins a minute, and the store they come from
-- (owner's decision 6 on USE-110, as changed on 20 December 2026: a store of
-- 30 that refills by one every 2 hours 24 minutes, 10 a day, in place of 10
-- a UTC day). The store's size is also the table's check on sign_ins.
--
-- per_day is the day limit review_sign_in hands count_request, and is never
-- meant to refuse: it is the highest that count_request takes. count_request
-- counts refused calls in its day too, so any day limit low enough to matter
-- could be reached by calls the minute or the store refused, and would then
-- lock the reviewer out until midnight UTC, which the store is there to
-- prevent. The store alone limits the day (decision 176).
-- ---------------------------------------------------------------------------
create function private.review_limits(out per_minute integer, out per_day integer, out store integer, out refill_seconds integer)
returns record
language sql
stable
set search_path = ''
as $$
  select 2, 9999999, 30, 8640
$$;

revoke all on function private.review_limits() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- review_sign_in: may the review sign-in go ahead for this address?
--
-- The review sign-in module's one database call, made with the service key
-- once the typed address and the review code match the deployment's settings.
-- The first answer that applies:
--   not_review  no account is marked, or the marked account's address is not
--               p_email. Nothing is written;
--   stopped     the owner stopped the account (stop_account). Nothing is
--               written;
--   over_limit  past 2 a minute, or the store is empty. The attempt is
--               counted in the minute; the store is left as it is;
--   ok          counted, and one taken from the store, with the account's
--               id, which the module checks against the account the
--               sign-in service then signs in.
--
-- Its writes are the account's request_counts row, which is the first lock it
-- takes (decision 171), and then the store, on the mark's row, which it locks
-- second: the reads before them lock nothing. Every other writer of the
-- mark's row (the owner's unmark, an account's deletion) takes no
-- request_counts row after it, so the two can't wait on each other in a
-- cycle.
--
-- count_request keeps the minute. Its day limit, review_limits' per_day, is
-- never meant to refuse (see there): the store alone limits the day, to at
-- most 40 sign-ins in a day and about 330 in a 30-day month.
-- ---------------------------------------------------------------------------
create function public.review_sign_in(p_email text, out outcome text, out user_id uuid)
returns record
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid;
  v_email   text;
  v_banned  timestamptz;
  v_minute  integer;
  v_day     integer;
  v_store   integer;
  v_refill  integer;
  v_used    numeric;
begin
  outcome := 'not_review';
  user_id := null;

  select r.user_id, pg_catalog.lower(u.email), u.banned_until
    into v_user, v_email, v_banned
    from private.review_account r
    join auth.users u on u.id = r.user_id;
  if v_user is null or p_email is null or v_email is distinct from pg_catalog.lower(pg_catalog.btrim(p_email)) then
    return;
  end if;

  if v_banned is not null and v_banned > pg_catalog.now() then
    outcome := 'stopped';
    return;
  end if;

  select l.per_minute, l.per_day, l.store, l.refill_seconds into v_minute, v_day, v_store, v_refill from private.review_limits() l;
  if private.count_request(v_user, 'review', v_minute, v_day) > 0 then
    outcome := 'over_limit';
    return;
  end if;

  -- How much of the store is used now: what was used, less one for every
  -- 8640 seconds since, and never less than none, so it never holds more
  -- than 30.
  select greatest(0, r.sign_ins - greatest(0, extract(epoch from pg_catalog.now() - r.sign_ins_at)) / v_refill)
    into v_used
    from private.review_account r
   where r.user_id = v_user
     for update;
  if not found then
    -- Unmarked since the first read: not_review, with this call left in the minute's count.
    return;
  end if;
  if v_used + 1 > v_store then
    outcome := 'over_limit';
    return;
  end if;
  update private.review_account r set sign_ins = v_used + 1, sign_ins_at = pg_catalog.now() where r.user_id = v_user;

  outcome := 'ok';
  user_id := v_user;
end;
$$;

revoke all on function public.review_sign_in(text) from public, anon, authenticated, service_role;
grant execute on function public.review_sign_in(text) to service_role;

-- ---------------------------------------------------------------------------
-- my_review_account: whether the signed-in account is the review account
--
-- For the lines Settings and home show the review account. It takes no
-- argument, so it can't be asked about another account. The service role has
-- no auth.uid(), and gets nothing.
-- ---------------------------------------------------------------------------
create function public.my_review_account()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.review_account r where r.user_id = auth.uid());
$$;

revoke all on function public.my_review_account() from public, anon, authenticated, service_role;
grant execute on function public.my_review_account() to authenticated;

-- ---------------------------------------------------------------------------
-- review_account_no_factor: the review account can't have an authenticator
--
-- A shared account with an authenticator would lock out every reviewer but
-- the one who added it (threat 262). Refuses a new factor of the marked
-- account, verified or not, and a factor of it becoming verified. Runs as the
-- sign-in service, whose writes these are, with its owner's rights to read
-- the mark. Like one_authenticator, the service then answers 500.
-- ---------------------------------------------------------------------------
create function private.review_account_no_factor()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and not (new.status::text = 'verified' and old.status::text is distinct from 'verified') then
    return new;
  end if;
  -- Waits for a mark being made now (mark_review_account holds this row), then sees it.
  perform 1 from auth.users u where u.id = new.user_id for key share;
  if exists (select 1 from private.review_account r where r.user_id = new.user_id) then
    raise exception 'review_account';
  end if;
  return new;
end
$$;

revoke all on function private.review_account_no_factor() from public, anon, authenticated, service_role;
grant execute on function private.review_account_no_factor() to supabase_auth_admin;

create trigger review_account_no_factor
  before insert or update of status on auth.mfa_factors
  for each row execute function private.review_account_no_factor();

-- ---------------------------------------------------------------------------
-- review_account_no_token: the review account can't have capture tokens
--
-- A token outlives every session and a change of the code, so it would keep
-- the account open to whoever made it (threat 262). Refuses a new token of
-- the marked account with TA002, however it is added.
-- ---------------------------------------------------------------------------
create function private.review_account_no_token()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Waits for a mark being made now (mark_review_account holds this row), then sees it.
  perform 1 from auth.users u where u.id = new.user_id for key share;
  if exists (select 1 from private.review_account r where r.user_id = new.user_id) then
    raise exception 'The review account can''t have capture tokens.' using errcode = 'TA002';
  end if;
  return new;
end
$$;

revoke all on function private.review_account_no_token() from public, anon, authenticated, service_role;

create trigger review_account_no_token
  before insert on public.capture_tokens
  for each row execute function private.review_account_no_token();

-- ---------------------------------------------------------------------------
-- delete_own_account: as in 20261216160000_delete_account.sql, answering
-- 'review_account' for the review account
--
-- The reviewers share the account, so none of them may delete it (threat
-- 262). Checked before anything else about the session, so the answer is the
-- same however it signed in. The owner still deletes it with
-- private.delete_account, which removes the mark with it.
-- ---------------------------------------------------------------------------
create or replace function public.delete_own_account()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_claims jsonb := coalesce(auth.jwt(), '{}'::jsonb);
  v_amr jsonb := v_claims -> 'amr';
  v_session text := coalesce(v_claims ->> 'session_id', '');
begin
  if v_user is null or not guard.request_allowed() then
    raise exception 'delete_own_account: not allowed' using errcode = '42501';
  end if;
  if exists (select 1 from private.review_account r where r.user_id = v_user) then
    return 'review_account';
  end if;
  if pg_catalog.jsonb_typeof(v_amr) is distinct from 'array' or not exists (
       select 1 from pg_catalog.jsonb_array_elements(v_amr) a
        where pg_catalog.jsonb_typeof(a) = 'object'
          and a ->> 'method' = 'otp'
          and pg_catalog.jsonb_typeof(a -> 'timestamp') = 'number'
          and (a ->> 'timestamp')::numeric >= extract(epoch from pg_catalog.now()) - 60) then
    return 'too_old';
  end if;
  -- Its own statement, so the uuid cast never runs on a session id of another shape.
  if v_session !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return 'too_old';
  end if;
  if not exists (
       select 1 from auth.sessions s
        where s.id = v_session::uuid
          and s.user_id = v_user
          and s.created_at >= pg_catalog.now() - interval '60 seconds') then
    return 'too_old';
  end if;
  return private.delete_account_now(v_user);
end;
$$;

revoke all on function public.delete_own_account() from public, anon, authenticated, service_role;
grant execute on function public.delete_own_account() to authenticated;
