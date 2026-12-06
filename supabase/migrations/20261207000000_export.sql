-- Full export, built in the browser (USE-46).
--
-- The export adds no table. The browser asks the app for signed links to the
-- owner's images in batches of at most 20, and each batch is counted here so
-- that the app can hold exports to a weekly number of images (threat 120):
-- every exported image is read from storage once, and storage's free egress
-- allowance is shared with the pictures shown in the app.
--
--   * usage.export_images: images linked for export on that UTC day
--   * record_export_images: adds to the caller's own usage row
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
-- of links). Anything else raises, so a mistaken caller is noticed rather
-- than counted as nothing.
--
-- "Today" is the UTC date worked out from the clock, as in
-- record_search_embedding: current_date would follow the session's time
-- zone, which a caller of the database API can set with a request header.
-- The app reads the counter for the same UTC dates.
-- ---------------------------------------------------------------------------
create function public.record_export_images(p_count integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'record_export_images: not signed in' using errcode = '42501';
  end if;
  if p_count is null or p_count < 1 or p_count > 20 then
    raise exception 'record_export_images: count out of range' using errcode = '22023';
  end if;

  insert into public.usage (user_id, day, export_images)
  values (v_uid, (pg_catalog.now() at time zone 'utc')::date, p_count)
  on conflict (user_id, day) do update
    set export_images = least(public.usage.export_images::bigint + excluded.export_images, 2147483647)::integer;
end;
$$;

-- The explicit revoke from public is required (see the queue migration).
-- The service role gets nothing: it has no auth.uid(), and the export never
-- runs with the service key.
revoke execute on function public.record_export_images(integer) from public, anon, authenticated, service_role;
grant execute on function public.record_export_images(integer) to authenticated;
