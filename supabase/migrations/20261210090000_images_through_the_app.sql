-- Images reach the browser only through the app's own route,
-- GET /api/items/[id]/image (USE-130, decision 118, threats 206 and 208).
--
--   * items_files_no_download_links: a signed-in session can no longer ask
--     storage to sign a download link for a file in the items bucket. A
--     download link's token also opens storage's signed resumable upload
--     route (POST /storage/v1/upload/resumable/sign) on storage-api v1.48,
--     and uploads opened there are never counted against the account's space
--   * request_counts: a fifth kind, `image`, counted in 256 KiB units
--   * count_request_units: count_request with a number of units
--   * count_request: the same signature as before, now one unit of
--     count_request_units, so verify_capture_token does not change
--   * take_image_request: the image route's count, for auth.uid() only

-- ---------------------------------------------------------------------------
-- items_files_no_download_links
--
-- Storage signs a download link only after it has read the object's row with
-- the caller's rights, inside a transaction in which it has set
-- `storage.operation` (`storage.object.sign` for one file,
-- `storage.object.sign_many` for several), `request.method` and
-- `request.path`. A trigger cannot see that read; a select policy can. With
-- no row there is no signature: the single sign answers 404, and the many-sign
-- answers with an error for that entry.
--
-- Restrictive, so it narrows items_files_select_own and never widens it.
-- Every other read a session makes (download, info, list, the
-- If-None-Match read the image route makes) carries another operation name
-- and is not affected. Storage's own reads as `supabase_storage_admin`, and
-- the service role, which bypasses row-level security, are not affected
-- either: no app code signs a link with the service key, and a static test
-- (src/lib/storage/no-signed-links.test.ts) keeps it that way.
--
-- The path test is a second line, in case a later storage version renames
-- the operations: `%/object/sign/%` matches `/object/sign/items/<path>` and
-- `/object/sign/items` (many), and not `/object/upload/sign/...`.
--
-- Written inline: an API role cannot call a function in `private` from a
-- policy.
-- ---------------------------------------------------------------------------
create policy items_files_no_download_links on storage.objects
  as restrictive for select to authenticated
  using (
    bucket_id <> 'items'
    or (
      coalesce(current_setting('storage.operation', true), '') not in ('storage.object.sign', 'storage.object.sign_many')
      and not (
        coalesce(current_setting('request.method', true), '') = 'POST'
        and coalesce(current_setting('request.path', true), '') like '%/object/sign/%'
      )
    )
  );

-- ---------------------------------------------------------------------------
-- request_counts: the image kind
-- ---------------------------------------------------------------------------
alter table private.request_counts
  drop constraint request_counts_kind_check,
  add constraint request_counts_kind_check check (kind in ('search', 'export', 'item', 'capture', 'image'));

-- ---------------------------------------------------------------------------
-- count_request_units: count `p_units` of `p_kind` for `p_user_id`
--
-- count_request's body (20261209080000_request_limits.sql), adding p_units
-- in place of 1. One image request counts 1 unit, and a file larger than
-- 256 KiB one more for each 256 KiB it has started, so the image limit also
-- caps bytes. 40 units is 10 MiB, the bucket's largest file.
--
-- A request whose units pass the limit is still counted in full, so a script
-- that keeps sending stays refused, as with count_request.
-- ---------------------------------------------------------------------------
create function private.count_request_units(p_user_id uuid, p_kind text, p_per_minute integer, p_per_day integer, p_units integer)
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
  if p_kind is null or p_kind not in ('search', 'export', 'item', 'capture', 'image') then
    raise exception 'unknown request kind' using errcode = '22023';
  end if;
  if p_per_minute is null or p_per_minute < 1 or p_per_minute > 9999999
     or p_per_day is null or p_per_day < 1 or p_per_day > 9999999 then
    raise exception 'request limits must be from 1 to 9999999' using errcode = '22023';
  end if;
  if p_units is null or p_units < 1 or p_units > 40 then
    raise exception 'units must be from 1 to 40' using errcode = '22023';
  end if;

  insert into private.request_counts as c (user_id, kind, minute_start, minute_count, day, day_count)
  values (p_user_id, p_kind, v_now, p_units, v_today, p_units)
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
-- count_request: one unit, as before
--
-- The same signature and grants, so take_request and verify_capture_token
-- keep calling it unchanged.
-- ---------------------------------------------------------------------------
create or replace function private.count_request(p_user_id uuid, p_kind text, p_per_minute integer, p_per_day integer)
returns integer
language sql
security definer
set search_path = ''
as $$
  select private.count_request_units(p_user_id, p_kind, p_per_minute, p_per_day, 1);
$$;

revoke all on function private.count_request(uuid, text, integer, integer) from public, anon, authenticated, service_role;
grant execute on function private.count_request(uuid, text, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- take_image_request: count `p_units` image units for the signed-in account
--
-- The image route's first database call, and its second for a file larger
-- than 256 KiB (src/lib/items/image-handler.ts). The kind is fixed, and the
-- account is auth.uid(), so it cannot be pointed at another account's count
-- or kind.
-- ---------------------------------------------------------------------------
create function public.take_image_request(
  p_units integer,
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
    raise exception 'take_image_request needs a signed-in account' using errcode = '42501';
  end if;
  if p_units is null or p_units < 1 or p_units > 40 then
    raise exception 'units must be from 1 to 40' using errcode = '22023';
  end if;
  retry_after_seconds := private.count_request_units(v_user, 'image', p_per_minute, p_per_day, p_units);
  allowed := retry_after_seconds = 0;
end;
$$;

revoke all on function public.take_image_request(integer, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.take_image_request(integer, integer, integer) to authenticated;
