-- Each account has a limit on the space its files use (USE-101, threat 206;
-- the owner's decisions of 9 December 2026: 25 MB, which is 25 x 1024 x 1024
-- bytes, held in the database with the other account limits).
--
--   * account_limits: gains files_bytes_max
--   * file_limit_lock_key: one advisory lock key per account, a key space of
--     its own
--   * object_bytes: the size storage recorded for a file
--   * file_limit_check and its trigger on storage.objects: refuses a file
--     that would take its account past the limit
--   * folder_bytes: the space one account's files use
--   * my_limits: fills files_bytes and files_bytes_max
--   * capture_token_space: the space a token's owner uses, for the upload
--     route's check
--   * upload_way_refused, and the trigger on storage.s3_multipart_uploads:
--     no upload links, resumable or multipart uploads for the items bucket
--
-- Why a trigger on storage.objects. A signed-in person can upload straight
-- to storage with their own session, without the app. Storage records every
-- file it finishes as one row of storage.objects, with the stored size in
-- metadata, in one transaction (storage-api's completeUpload, read in
-- v1.48.28): when that transaction fails, storage deletes the bytes it was
-- given. The row is the only place that sees every finished upload with its
-- real size, so the limit is held there. The ways of uploading whose
-- unfinished bytes it cannot see are refused (upload_way_refused).
--
-- What counts: every file in the account's folder of the items bucket, from
-- the moment it is stored, whether an item names it yet or not. An upload
-- that is never confirmed uses its owner's space until the sweep removes it
-- (USE-28, about 24 hours). Deleting a file frees its space at once: the sum
-- reads the live rows.

-- ---------------------------------------------------------------------------
-- account_limits: the numbers every account is held to
--
-- As in 20261209040000_item_limits.sql, with the space for files added.
-- Dropped and made again because its result gains a column, which create or
-- replace cannot do. Nothing depends on it in the catalog: the functions
-- that call it name it in their bodies, which Postgres reads when they run.
-- ---------------------------------------------------------------------------
drop function private.account_limits();
create function private.account_limits(out items_max integer, out items_per_day integer, out files_bytes_max bigint)
returns record
language sql
stable
set search_path = ''
as $$
  select 500, 50, 26214400::bigint
$$;
revoke all on function private.account_limits() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- file_limit_lock_key: the advisory lock key of one account's file space
--
-- Apart from item_limit_lock_key and skip_ai_lock_key. Storage takes this
-- one inside its own transaction, which holds only the object's row; the
-- item locks are taken by saves, which never write storage.objects, so the
-- two never wait on each other.
-- ---------------------------------------------------------------------------
create function private.file_limit_lock_key(p_user_id uuid)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.hashtextextended('tuckaway.file_limit:' || p_user_id::text, 0)
$$;
revoke all on function private.file_limit_lock_key(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- object_bytes: the size of one file as storage recorded it
--
-- metadata.size once the bytes are stored. Before that, when storage tests
-- its policies for an upload, metadata holds only contentLength, the length
-- the upload declared; it is used then so that an upload that cannot fit is
-- refused before its bytes are sent. Anything that is not a plain whole
-- number counts as 0: a cast that raised would stop every upload. Storage
-- writes these values itself; a person cannot set them.
-- ---------------------------------------------------------------------------
create function private.object_bytes(p_metadata jsonb)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case
           when pg_catalog.jsonb_typeof(p_metadata -> 'size') = 'number'
                and (p_metadata ->> 'size') ~ '^[0-9]{1,15}$'
             then (p_metadata ->> 'size')::bigint
           when pg_catalog.jsonb_typeof(p_metadata -> 'size') is null
                and pg_catalog.jsonb_typeof(p_metadata -> 'contentLength') = 'number'
                and (p_metadata ->> 'contentLength') ~ '^[0-9]{1,15}$'
             then (p_metadata ->> 'contentLength')::bigint
           else 0
         end
$$;
revoke all on function private.object_bytes(jsonb) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- folder_bytes: the space one account's files use now
--
-- Every file in the items bucket whose name starts with "<id>/", read as a
-- range over the bucket's C-collated name index, as list_orphan_files reads
-- it. p_except leaves one name out (the file being written). Owner's rights,
-- for the functions below only.
-- ---------------------------------------------------------------------------
create function private.folder_bytes(p_user_id uuid, p_except text)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(pg_catalog.sum(private.object_bytes(o.metadata)), 0)::bigint
    from storage.objects o
   where o.bucket_id = 'items'
     and o.name collate "C" >= p_user_id::text || '/'
     and o.name collate "C" < p_user_id::text || '0'
     and pg_catalog.starts_with(o.name, p_user_id::text || '/')
     and o.name is distinct from p_except
$$;
revoke all on function private.folder_bytes(uuid, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- upload_way_refused: whether this transaction is storage serving a way of
-- uploading that the items bucket does not take
--
-- Storage has ways to send a file in parts besides its single-request
-- uploads: resumable (TUS) uploads and the S3 protocol's multipart uploads.
-- Both keep the bytes received so far outside storage.objects until the
-- upload finishes, so no sum over storage.objects sees them, and nothing
-- limits how many an account opens (QA on PR #119: five unfinished 9 MB
-- uploads stored about 41 MB for an account counted at 9 MB).
--
-- Upload links are refused too (QA on PR #119, round 2; the owner's
-- decision of 9 December 2026, decision 116). Any upload link, signed by the
-- app or by a signed-in person for their own folder, also opens storage's
-- signed resumable route (/upload/resumable/sign with the link's token),
-- and on that route storage only reads: it checks the token, reads the
-- bucket and takes a lock, so nothing in the database can see or refuse its
-- unfinished parts. Signing a link, though, runs storage's policy test, a
-- write this trigger sees. So no link is ever signed for the bucket, by any
-- role, and none can be used. The app takes each image's bytes itself and
-- stores them in one request (POST /api/capture/upload).
--
-- Storage names each request's operation in `storage.operation`, and its
-- path in `request.path`, for every transaction it opens (storage-api
-- v1.48.28, `setScope`), its policy test before the bytes included. Refused:
--   * any `storage.tus.*` operation, or a path under /upload/resumable:
--     resumable uploads, created or sent to, signed or not;
--   * any `storage.s3.upload.*` operation: the S3 protocol's multipart
--     create, part, part copy and complete. A single S3 PutObject
--     (`storage.s3.upload`, no dot after it) is one request with its size,
--     counted like any upload;
--   * `storage.object.sign_upload_url`: signing an upload link;
--   * `storage.object.upload_signed`: using one, for a link signed before
--     this migration (they last 2 hours).
-- The S3 protocol's own record of a multipart upload is refused as well,
-- below, whatever the operation is named.
-- ---------------------------------------------------------------------------
create function private.upload_way_refused()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(pg_catalog.current_setting('storage.operation', true), '') like 'storage.tus.%'
      or coalesce(pg_catalog.current_setting('storage.operation', true), '') like 'storage.s3.upload.%'
      or coalesce(pg_catalog.current_setting('storage.operation', true), '') in ('storage.object.sign_upload_url', 'storage.object.upload_signed')
      or coalesce(pg_catalog.current_setting('request.path', true), '') like '%/upload/resumable%'
$$;
revoke all on function private.upload_way_refused() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- file_limit_check: refuse a file that would take its account past the limit
--
-- Runs before a row of the items bucket is inserted, and before its
-- metadata, name or bucket changes. The account is the folder's name, and
-- only a lower-case canonical uuid followed by "/" counts, behind the same
-- case form as orphan_file_owners (a bare cast could raise 22P02 and stop
-- every upload). A name outside an account's folder is left alone: the
-- folder policies and the sweep deal with those.
--
-- Under the account's lock, the other files of the folder are summed. The
-- row's own name is left out, and on an update so is the row as it was:
-- storage writes a file with INSERT ... ON CONFLICT DO UPDATE, which runs
-- the BEFORE INSERT trigger first even when it ends as an update of the
-- existing row. So TG_OP cannot say whether a file is being replaced; the
-- existing row is looked up by name instead.
--
-- Refused with TS001 when the others and this file together pass the limit,
-- unless the file replaces one of the same name and is at most 1 byte
-- larger. That is the worker's clean copy (USE-58), which keeps the same
-- name and may gain one padding byte (WEBP_PADDING). Without it an account
-- at its limit could never have an image cleaned, and the image would keep
-- its location details. Only the service role can replace a file: there is
-- no update policy for users, and the app's upload route never overwrites.
--
-- The lock: two uploads of one account wait for each other here, so the
-- second sums after the first has committed or rolled back. The sum is its
-- own statement after the lock, so it reads with a snapshot that sees the
-- other upload. Two accounts never share a key.
-- ---------------------------------------------------------------------------
create function private.file_limit_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_max   bigint;
  v_size  bigint;
  v_old   bigint;
  v_used  bigint;
begin
  -- Upload links, resumable and multipart uploads are not accepted into
  -- this bucket at all (upload_way_refused), for any role: a link is refused
  -- when it would be signed, the others at their creation and every chunk.
  if private.upload_way_refused() then
    raise exception 'this way of uploading is not accepted' using errcode = 'TS002';
  end if;

  v_owner := case when new.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
                  then pg_catalog.split_part(new.name, '/', 1)::uuid
             end;
  if v_owner is null then
    return new;
  end if;

  -- A row that records no size adds nothing, so it cannot take the account
  -- past its limit: it needs neither the lock nor the sum, and is checked
  -- when its size is set (UPDATE OF metadata). Storage's own writes carry a
  -- size; this keeps a bulk insert of bare rows from taking one lock per
  -- account in a single transaction.
  v_size := private.object_bytes(new.metadata);
  if v_size = 0 then
    return new;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(private.file_limit_lock_key(v_owner));
  select l.files_bytes_max into v_max from private.account_limits() l;

  v_used := private.folder_bytes(v_owner, new.name);
  if tg_op = 'UPDATE' and old.bucket_id = 'items' and old.name is distinct from new.name
     and pg_catalog.starts_with(old.name, v_owner::text || '/') then
    -- A file moved within the folder: the row as it was is not another file.
    v_used := v_used - private.object_bytes(old.metadata);
  end if;

  if v_used + v_size <= v_max then
    return new;
  end if;

  select private.object_bytes(o.metadata) into v_old
    from storage.objects o
   where o.bucket_id = 'items' and o.name = new.name;
  if found and v_size <= v_old + 1 then
    return new;
  end if;

  -- DETAIL is the account's own limit and nothing else: never a name or a size.
  raise exception 'file space limit reached' using errcode = 'TS001', detail = v_max::text;
end;
$$;
revoke all on function private.file_limit_check() from public, anon, authenticated, service_role;

create trigger items_file_limit
  before insert or update of metadata, name, bucket_id on storage.objects
  for each row
  when (new.bucket_id = 'items')
  execute function private.file_limit_check();

-- ---------------------------------------------------------------------------
-- refuse_multipart: no S3 multipart upload into the items bucket
--
-- The S3 protocol records each multipart upload in
-- storage.s3_multipart_uploads before any part is stored, and raises its
-- in_progress_size there before it stores each part. Refusing the insert and
-- every update for the items bucket stops a multipart upload before it holds
-- a byte, and stops any part of one that already exists, whatever name the
-- storage service gives the operation. Bytes in parts are refused, not
-- counted (see upload_way_refused).
-- ---------------------------------------------------------------------------
create function private.refuse_multipart()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'multipart uploads are not accepted' using errcode = 'TS002';
end;
$$;
revoke all on function private.refuse_multipart() from public, anon, authenticated, service_role;

create trigger items_no_multipart
  before insert or update on storage.s3_multipart_uploads
  for each row
  when (new.bucket_id = 'items')
  execute function private.refuse_multipart();

-- ---------------------------------------------------------------------------
-- my_limits: fills the two file columns
--
-- As in 20261209040000_item_limits.sql, with files_bytes (the space the
-- caller's files use now, uploads not yet saved included) and
-- files_bytes_max. Same arguments and result, so create or replace keeps the
-- grants; they are repeated so this file reads alone.
-- ---------------------------------------------------------------------------
create or replace function public.my_limits()
returns table (
  items           bigint,
  items_max       integer,
  items_today     integer,
  items_per_day   integer,
  files_bytes     bigint,
  files_bytes_max bigint,
  resets_at       timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_day date := (pg_catalog.now() at time zone 'utc')::date;
begin
  if v_uid is null then
    return;
  end if;
  return query
    select (select count(*) from public.items i where i.user_id = v_uid),
           l.items_max,
           coalesce((select u.captures + u.imported from public.usage u where u.user_id = v_uid and u.day = v_day), 0),
           l.items_per_day,
           private.folder_bytes(v_uid, null),
           l.files_bytes_max,
           ((v_day + 1)::timestamp at time zone 'utc')
      from private.account_limits() l;
end;
$$;

revoke execute on function public.my_limits() from public, anon, authenticated, service_role;
grant execute on function public.my_limits() to authenticated;

-- ---------------------------------------------------------------------------
-- capture_token_space: the space a token's owner uses, and the limit
--
-- For the upload route's check on the token path: an image that cannot fit
-- is not sent to storage. The owner comes from the token inside the
-- database, as in capture_token_limits: no user id is a parameter. An
-- unknown or revoked token gets no row. For the service role only.
-- ---------------------------------------------------------------------------
create function public.capture_token_space(p_token_hash text)
returns table (files_bytes bigint, files_bytes_max bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select private.folder_bytes(t.user_id, null), l.files_bytes_max
    from public.capture_tokens t
    cross join private.account_limits() l
   where t.token_hash = p_token_hash and t.revoked_at is null
$$;

revoke execute on function public.capture_token_space(text) from public, anon, authenticated;
grant execute on function public.capture_token_space(text) to service_role;
