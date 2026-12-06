-- Full export, built in the browser (USE-46).
--
-- The export adds no table. The browser asks the app for signed links to the
-- owner's images in batches of at most 20, and each batch is counted here so
-- that the app can hold exports to a weekly number of images (threat 120):
-- every exported image is read from storage once, and storage's free egress
-- allowance is shared with the pictures shown in the app.
--
--   * usage.export_images: images linked for export on that UTC day
--   * record_export_images: adds to the caller's own usage row, within the
--     weekly cap, in one locked step
--
-- Like record_search_embedding, it takes no user: the user is always
-- auth.uid(). tests/db/catalog.test.ts holds the exact list of API-exposed
-- functions; tests/db/export.test.ts calls it as one account and checks the
-- other's row.

-- ---------------------------------------------------------------------------
-- usage.export_images
--
-- Read by the app, through the caller's own session, to compare the last
-- seven UTC days with the weekly cap. Covered by the existing select grant
-- and row policy; signed-in users still cannot write to this table.
-- ---------------------------------------------------------------------------
alter table public.usage add column export_images integer not null default 0;

-- ---------------------------------------------------------------------------
-- record_export_images
--
-- Signed-in users have no write privilege on usage, and granting one would
-- let a user reset their own counters. So this runs with its owner's rights
-- (security definer) and is kept narrow: it takes no user, touches only the
-- caller's row for today, only adds, and adds 1 to 20 at a time (one batch
-- of links). A count or cap out of range raises, so a mistaken caller is
-- noticed rather than counted as nothing.
--
-- The weekly cap is checked and the count added in one locked step, so
-- batches sent at the same moment cannot pass the cap together (threat 120):
-- the caller's row for today is created if missing and locked, the last
-- seven UTC days are summed, and the count is added only if the new total
-- stays within p_cap. It answers whether it added. The cap comes from the
-- app's setting; a caller who sends a larger one only lifts the limit on
-- their own account, which they could pass anyway by reading storage
-- directly with their session.
--
-- "Today" is the UTC date worked out from the clock, as in
-- record_search_embedding: current_date would follow the session's time
-- zone, which a caller of the database API can set with a request header.
-- The app reads the counter for the same UTC dates.
-- ---------------------------------------------------------------------------
create function public.record_export_images(p_count integer, p_cap integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_today date := (pg_catalog.now() at time zone 'utc')::date;
  v_used  bigint;
begin
  if v_uid is null then
    raise exception 'record_export_images: not signed in' using errcode = '42501';
  end if;
  if p_count is null or p_count < 1 or p_count > 20 then
    raise exception 'record_export_images: count out of range' using errcode = '22023';
  end if;
  if p_cap is null or p_cap < 0 or p_cap > 1000000 then
    raise exception 'record_export_images: cap out of range' using errcode = '22023';
  end if;

  -- Today's row is where every export count of this account lands, so
  -- locking it puts the account's concurrent calls in a line.
  insert into public.usage (user_id, day) values (v_uid, v_today)
  on conflict (user_id, day) do nothing;
  perform 1 from public.usage u where u.user_id = v_uid and u.day = v_today for update;

  select coalesce(sum(u.export_images), 0) into v_used
    from public.usage u
   where u.user_id = v_uid and u.day between v_today - 6 and v_today;

  if v_used + p_count > p_cap then
    return false;
  end if;

  update public.usage u
     set export_images = u.export_images + p_count
   where u.user_id = v_uid and u.day = v_today;
  return true;
end;
$$;

-- The explicit revoke from public is required (see the queue migration).
-- The service role gets nothing: it has no auth.uid(), and the export never
-- runs with the service key.
revoke execute on function public.record_export_images(integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.record_export_images(integer, integer) to authenticated;
