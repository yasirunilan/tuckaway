-- The request kind 'status' (USE-336, decision 237): home asks
-- GET /api/items/status about its waiting rows while it is on screen, and
-- each ask is counted under this kind with its own limit
-- (REQUEST_LIMIT_STATUS, default 6 a minute and 600 a UTC day), so the asks
-- never use up the item page's requests (threats 94 and 207).
--
-- Only the request counter learns the kind. No table, column, policy, grant
-- or new function is added:
--
--   * request_counts_kind_check allows 'status';
--   * private.count_request_units: as in 20261220120000_review_account.sql,
--     with 'status' added to the kinds it counts;
--   * private.delete_account_now: as in
--     20261223100000_delete_account_identities_first.sql, with 'status'
--     added to step 0's array, so a deletion makes and locks the kind's row
--     with the others, in kind order, before anything else (threat 92);
--   * private.stop_account: as in 20261223150000_stop_in_deletion_order.sql,
--     with the same change to its copy of step 0.
--
-- Each keeps its arguments, answers, rights, pinned search path and grants,
-- and the rest of its body word for word. public.take_request is unchanged:
-- it passes every kind but 'review' to the counter. On a database without
-- this migration the kind is unknown (22023), the endpoint answers 503
-- not_ready, and home simply doesn't update by itself, so the push may come
-- first.
--
-- Rollback:
--   delete from private.request_counts where kind = 'status';
--   then restore the kind check without 'status', count_request_units from
--   20261220120000_review_account.sql, delete_account_now from
--   20261223100000_delete_account_identities_first.sql and stop_account from
--   20261223150000_stop_in_deletion_order.sql.

alter table private.request_counts
  drop constraint request_counts_kind_check,
  add constraint request_counts_kind_check check (kind in ('search', 'export', 'item', 'capture', 'image', 'review', 'status'));

-- ---------------------------------------------------------------------------
-- count_request_units: as in 20261220120000_review_account.sql, with the kind
-- 'status'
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
  if p_kind is null or p_kind not in ('search', 'export', 'item', 'capture', 'image', 'review', 'status') then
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
-- delete_account_now: as in 20261223100000_delete_account_identities_first.sql,
-- whose header gives the steps its comments number, with 'status' added to
-- step 0's array. Owner's rights only: no grant to anyone.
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
      from pg_catalog.unnest(array['capture', 'export', 'image', 'item', 'review', 'search', 'status']) as k(kind)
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
  -- USE-243: the account's identities before the account, the order the
  -- sign-in service's Google return takes them (8 in the comment above).
  perform 1 from auth.identities i where i.user_id = p_user order by i.id for update;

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
-- stop_account: as in 20261223150000_stop_in_deletion_order.sql, whose header
-- gives its order, with 'status' added to its copy of the deletion's step 0.
-- Caller's rights, and no API role or the service role may call it: only the
-- database owner, in the SQL Editor (README, "Stopping an account").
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
      from pg_catalog.unnest(array['capture', 'export', 'image', 'item', 'review', 'search', 'status']) as k(kind)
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
