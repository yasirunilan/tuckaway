-- Each account has a limit per minute and per UTC day on its ordinary
-- requests: search, export, the item page's data, and capture with upload
-- (USE-116, threats 94 and 207; the owner's decision of 9 December 2026:
-- 20/300, 30/200, 60/1,000 and 60/300; search's 20 a minute is 30 in the
-- app's default, awaiting the owner).
--
--   * request_counts: one row per account and kind, counted in place, so it
--     never grows. Only the functions below touch it
--   * count_request: counts one request and says how long to wait, in one
--     locked upsert
--   * take_request: a signed-in request's count, for auth.uid() only
--   * verify_capture_token: a capture token's request is counted inside the
--     same call that finds the token's owner, so it costs no second round
--     trip. Its old one-argument form is dropped
--   * stop_account, restart_account: the owner's SQL Editor steps (README,
--     "Stopping an account")
--
-- The numbers come from the app's settings (REQUEST_LIMIT_*), not from the
-- database: these limits guard the hosting plan's function allowance, which
-- only the app's own server spends. A person who calls take_request with
-- larger numbers changes only that answer to themselves, and uses up only
-- their own count.

-- ---------------------------------------------------------------------------
-- request_counts: this minute's and this UTC day's requests of one kind
--
-- The minute is a window that starts at its first request, so "try again in
-- a minute" is never longer than a minute. The day is the UTC day, as for
-- every other daily count. A refused request is counted too, so a script
-- that keeps sending stays refused instead of getting in at the edge of each
-- window.
--
-- In `private`, with row-level security on, no policy and no privilege for
-- any API role or the service role: nothing reads or writes it except
-- count_request.
-- ---------------------------------------------------------------------------
create table private.request_counts (
  user_id      uuid not null references auth.users (id) on delete cascade,
  kind         text not null check (kind in ('search', 'export', 'item', 'capture')),
  minute_start timestamptz not null,
  minute_count integer not null check (minute_count >= 0),
  day          date not null,
  day_count    integer not null check (day_count >= 0),
  primary key (user_id, kind)
);

alter table private.request_counts enable row level security;
revoke all on table private.request_counts from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- count_request: count one request of `p_kind` for `p_user_id`
--
-- Returns the seconds to wait: 0 when the request is let in, at least 1 when
-- it is over either limit. Over the minute's limit, the wait ends with the
-- minute; over the day's, at the next UTC midnight; over both, the later.
--
-- One insert ... on conflict ... returning: the account's row is locked for
-- the statement, so requests sent at the same moment are counted one after
-- the other and cannot pass a limit at all. Only that row is locked, so one
-- account's requests never wait for another's.
--
-- A request that waited for the row's lock may carry a clock a little older
-- than the window it finds. It is then counted in that window, never in an
-- earlier one, and never starts a new one.
--
-- Owner's rights, because nobody else may write request_counts. Every caller
-- passes the one user the request is for: take_request the session's,
-- verify_capture_token the token's owner. No API role can call it; the
-- service role can, for verify_capture_token, which runs with its rights.
-- ---------------------------------------------------------------------------
create function private.count_request(p_user_id uuid, p_kind text, p_per_minute integer, p_per_day integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now          timestamptz := pg_catalog.now();
  v_today        date := (pg_catalog.now() at time zone 'utc')::date;
  v_minute_start timestamptz;
  v_minute_count integer;
  v_day          date;
  v_day_count    integer;
  v_wait         integer := 0;
begin
  if p_user_id is null then
    raise exception 'count_request needs an account' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('search', 'export', 'item', 'capture') then
    raise exception 'unknown request kind' using errcode = '22023';
  end if;
  -- The app's settings accept 1 to 9,999,999. Anything else is a fault, not a
  -- reason to let every request in.
  if p_per_minute is null or p_per_minute < 1 or p_per_minute > 9999999
     or p_per_day is null or p_per_day < 1 or p_per_day > 9999999 then
    raise exception 'request limits must be from 1 to 9999999' using errcode = '22023';
  end if;

  insert into private.request_counts as c (user_id, kind, minute_start, minute_count, day, day_count)
  values (p_user_id, p_kind, v_now, 1, v_today, 1)
  on conflict (user_id, kind) do update set
    minute_start = case when v_now >= c.minute_start + interval '1 minute' then v_now else c.minute_start end,
    minute_count = case when v_now >= c.minute_start + interval '1 minute' then 1 else least(c.minute_count, 2147483646) + 1 end,
    day          = greatest(c.day, v_today),
    day_count    = case when c.day < v_today then 1 else least(c.day_count, 2147483646) + 1 end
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

revoke all on function private.count_request(uuid, text, integer, integer) from public, anon, authenticated, service_role;
-- verify_capture_token runs with the service role's rights.
grant execute on function private.count_request(uuid, text, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- take_request: count one request of the signed-in account
--
-- The first database call of each guarded endpoint (src/lib/limits/requests.ts).
-- It takes no user: the account is auth.uid(), so it cannot be pointed at
-- another account's count. Over a limit it answers allowed = false and the
-- seconds to wait, and the endpoint does nothing else.
--
-- The request guard runs before it like before every Data API call, so an
-- ended session (a stopped account's included) is refused before this counts.
-- ---------------------------------------------------------------------------
create function public.take_request(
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
  retry_after_seconds := private.count_request(v_user, p_kind, p_per_minute, p_per_day);
  allowed := retry_after_seconds = 0;
end;
$$;

revoke all on function public.take_request(text, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.take_request(text, integer, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- verify_capture_token: the owner of a live token, with its request counted
--
-- The function as in 20261205130000_capture_tokens.sql, with the request
-- limit taken inside it: a live token's request is counted as a capture of
-- its owner's, in the same call that finds the owner. Returns
--   * no owner and no wait for a hash that is unknown or revoked; nothing is
--     counted, because there is no account to count for;
--   * the owner and 0 when the request is let in. The token's last use is
--     noted, as before;
--   * the owner and the seconds to wait when it is over a limit. Nothing else
--     is written.
-- Caller's rights, for the service role only, as before.
-- ---------------------------------------------------------------------------
drop function public.verify_capture_token(text);

create function public.verify_capture_token(
  p_token_hash text,
  p_per_minute integer,
  p_per_day integer,
  out user_id uuid,
  out retry_after_seconds integer
)
returns record
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_token_id uuid;
  v_user_id  uuid;
begin
  select t.id, t.user_id into v_token_id, v_user_id
    from public.capture_tokens t
   where t.token_hash = p_token_hash and t.revoked_at is null;
  if not found then
    return;
  end if;

  retry_after_seconds := private.count_request(v_user_id, 'capture', p_per_minute, p_per_day);
  user_id := v_user_id;
  if retry_after_seconds = 0 then
    perform private.touch_capture_token(v_token_id, v_user_id);
  end if;
end;
$$;

revoke all on function public.verify_capture_token(text, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.verify_capture_token(text, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- stop_account: stop one account at once, from the SQL Editor
--
-- In one transaction:
--   * bans it from signing in for 100 years, the sign-in service's own form
--     of a ban (`ban_duration`). Not 'infinity': the sign-in service reads
--     the column into a time and cannot read that value;
--   * deletes its sessions, so the request guard refuses its next request at
--     once and the proxy signs each browser out (USE-48). Each session's
--     refresh tokens go with it;
--   * revokes its capture tokens;
--   * turns on its "Don't analyze new items", which also stops its items still
--     waiting to be read (USE-54), so no more AI is spent for it.
-- Nothing is deleted: the account's items, files and settings stay.
--
-- Caller's rights, and no API role or the service role may call it: only the
-- database owner, in the SQL Editor (README, "Stopping an account").
-- Returns how many sessions were ended and tokens revoked.
-- ---------------------------------------------------------------------------
create function private.stop_account(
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

  update auth.users set banned_until = pg_catalog.now() + interval '100 years' where id = v_user;

  delete from auth.sessions s where s.user_id = v_user;
  get diagnostics sessions_ended = row_count;

  update public.capture_tokens t set revoked_at = pg_catalog.now() where t.user_id = v_user and t.revoked_at is null;
  get diagnostics tokens_revoked = row_count;

  insert into public.user_settings (user_id, skip_ai_by_default) values (v_user, true)
  on conflict (user_id) do update set skip_ai_by_default = true;
end;
$$;

revoke all on function private.stop_account(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- restart_account: lift a stop's ban, from the SQL Editor
--
-- Only the ban. The account signs in again with a new code; its revoked
-- tokens stay revoked, and "Don't analyze new items" stays on until its
-- owner turns it off in Settings.
-- ---------------------------------------------------------------------------
create function private.restart_account(p_email text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_users uuid[];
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
  update auth.users set banned_until = null where id = v_users[1];
end;
$$;

revoke all on function private.restart_account(text) from public, anon, authenticated, service_role;
