-- A picture is counted before storage is asked for it (USE-183, decision
-- 173, threats 258 and 259).
--
--   * public.take_image_file: the image route's count of one of the signed-in
--     account's own files, from storage's own record of it, before the read
--
-- Until now the route asked storage for the file and counted its units only
-- once storage had answered, so a read refused for the rate had already
-- started to leave storage. QA measured 576 to 1,105 KiB of each refused read
-- leaving storage on a local stack, counted neither in the account's
-- allowance nor in the shared egress estimate (USE-183). Now the size comes
-- from storage.objects (private.object_bytes, as the 25 MB limit and
-- check_capacity read it), the file's units are counted, and only then does
-- the route ask storage, with Range for no more than the bytes counted. A
-- revalidation is answered from the same record, so it never reaches storage.
--
-- Nothing the app before USE-183 calls changes: take_image_units and
-- take_image_request are untouched. That app keeps working between the push
-- and the deploy, so the owner pushes this first, from the pull request's
-- branch, then merges (README, the USE-183 upgrade note).
--
-- Lock order (decision 171, threat 92): the only row lock is the account's
-- own image row of private.request_counts, taken before any count. The reads
-- of public.items and storage.objects before it are plain reads. It never
-- writes the shared capacity row.
--
-- Rollback: deploy the app before USE-183, which never calls this; the
-- function can stay.

-- ---------------------------------------------------------------------------
-- take_image_file: count one of the caller's own files before it is read
--
-- For auth.uid() only, and only for the caller's own image item, whose file
-- sits in the caller's own folder. `outcome` is one of:
--   missing       no such image item of the caller's, or storage holds no
--                 file for it; nothing counted
--   unusable      storage records a size outside 1 byte to 10 MiB; nothing
--                 counted
--   not_modified  `p_if_none_match` names the stored file's ETag: nothing
--                 more counted, and storage need not be asked; `etag` is the
--                 stored one
--   slow_down     the rest of the file's rate units pass a limit, with
--                 `retry_after_seconds`; the rate counted, no sent units
--   data_budget   the account is at its image allowance, with
--                 `budget_resets_at` and `retry_after_seconds`; nothing sent
--   allowed       all of the file's units counted as sent; `file_bytes` and
--                 `etag` are storage's record of it, and the read may ask for
--                 no more than `file_bytes`
-- A file's units are ceil(bytes / 256 KiB), at least 1: imageUnits() in
-- src/lib/limits/requests.ts. The route's first count (take_image_units(1,
-- 0)) took one rate unit already, so this one takes the rest.
--
-- The ETags are compared without a W/ and without quotes, so a difference
-- of form cannot turn revalidations into reads. The comparison comes after
-- the ownership checks, so a tag tells nothing about another account's file.
-- ---------------------------------------------------------------------------
create function public.take_image_file(
  p_item_id       uuid,
  p_if_none_match text,
  p_per_minute    integer,
  p_per_day       integer,
  out outcome             text,
  out retry_after_seconds integer,
  out budget_resets_at    timestamptz,
  out file_bytes          integer,
  out etag                text
)
returns record
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    uuid := auth.uid();
  v_path    text;
  v_bytes   bigint;
  v_tag     text;
  v_asked   text;
  v_units   integer;
  v_wait    integer := 0;
  v_reached timestamptz;
begin
  if v_user is null then
    raise exception 'take_image_file needs a signed-in account' using errcode = '42501';
  end if;
  if p_per_minute is null or p_per_minute < 1 or p_per_minute > 9999999
     or p_per_day is null or p_per_day < 1 or p_per_day > 9999999 then
    raise exception 'request limits must be from 1 to 9999999' using errcode = '22023';
  end if;

  -- 1. The caller's own picture, and storage's own record of its file.
  --    Plain reads, before the row lock below: no lock on either table.
  select i.file_path into v_path
    from public.items i
   where i.id = p_item_id and i.user_id = v_user and i.kind = 'image' and i.file_path is not null;
  if v_path is null or pg_catalog.split_part(v_path, '/', 1) <> v_user::text then
    outcome := 'missing';
    return;
  end if;
  select private.object_bytes(o.metadata), o.metadata ->> 'eTag' into v_bytes, v_tag
    from storage.objects o
   where o.bucket_id = 'items' and o.name = v_path;
  if not found then
    outcome := 'missing';
    return;
  end if;
  if v_bytes is null or v_bytes < 1 or v_bytes > 10485760 then
    outcome := 'unusable';
    return;
  end if;

  -- 2. The browser's copy is this file: nothing more is counted, and storage
  --    is not asked.
  if v_tag is not null and p_if_none_match is not null and pg_catalog.char_length(p_if_none_match) <= 256 then
    v_asked := pg_catalog.btrim(pg_catalog.regexp_replace(p_if_none_match, '^W/', ''), '"');
    if v_asked <> '' and v_asked = pg_catalog.btrim(pg_catalog.regexp_replace(v_tag, '^W/', ''), '"') then
      outcome := 'not_modified';
      etag := v_tag;
      return;
    end if;
  end if;

  v_units := greatest(1, pg_catalog.ceil(v_bytes::numeric / 262144))::integer;

  -- 3. The account's own row first (decision 171); everything below runs
  --    under it, so the allowance is read and the file counted one at a time.
  perform 1 from private.request_counts r where r.user_id = v_user and r.kind = 'image' for update;

  -- 4. The rest of the file's rate units. A refusal is counted in the rate,
  --    as every refusal is, and no sent unit is counted: nothing is read.
  if v_units >= 2 then
    v_wait := private.count_request_units(v_user, 'image', p_per_minute, p_per_day, v_units - 1);
    if v_wait > 0 then
      outcome := 'slow_down';
      retry_after_seconds := v_wait;
      return;
    end if;
  end if;

  -- 5. The allowance, read under the row's lock: refused with nothing read.
  v_reached := private.data_budget_reached(v_user);
  if v_reached is not null then
    outcome := 'data_budget';
    budget_resets_at := v_reached;
    retry_after_seconds := greatest(1, pg_catalog.ceil(extract(epoch from (v_reached - pg_catalog.now())))::integer);
    return;
  end if;

  -- 6. All of the file's units as sent, before the read.
  perform private.count_image_sent(v_user, v_units);
  outcome := 'allowed';
  retry_after_seconds := 0;
  file_bytes := v_bytes::integer;
  etag := v_tag;
end;
$$;

revoke all on function public.take_image_file(uuid, text, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.take_image_file(uuid, text, integer, integer) to authenticated;
