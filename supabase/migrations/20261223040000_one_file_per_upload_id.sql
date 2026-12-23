-- One upload id holds one file, whatever image type is declared (USE-217,
-- decision 200, threat 206).
--
--   * file_limit_check: also refuses a second file for an item id, and
--     leaves a write into a folder that isn't the writer's own to the folder
--     policy
--
-- An image's name is "<owner>/<item id>.<jpg|png|webp>", its extension taken
-- from the type the upload declared. Until now one id sent as PNG and then as
-- JPEG stored two files, each with a 201: storage refuses only a second file
-- of the same name. Now the trigger that holds each account to its 25 MB also
-- refuses a new file at one of the three names while another of them is
-- stored for the same id.
--
-- Why here. The trigger sees every file stored in the items bucket, whoever
-- sends it: the app with a session or a capture token, and a session
-- uploading straight to storage, which a claim kept by the app would never
-- see. And it already takes the account's lock and reads the folder in a
-- statement after it, so uploads of one id sent at the same moment are
-- decided one after another: the first is stored, and every other is
-- refused, before it is counted.
--
-- The refusal is unique_violation, which storage answers as it answers a
-- second upload of the same name: 409. The upload route answers that
-- `upload_exists`, and before it stores anything, and after storage refuses
-- the bytes, it looks for the id's file under all three names, so its answer
-- doesn't rest on how storage words this one (src/lib/capture/capture.ts).
--
-- Only the writer's own folder. A write by a signed-in person or a visitor
-- (the roles anon and authenticated) into a folder that isn't their own
-- returns before the lock and before either rule, and the folder policy
-- (items_files_insert_own) refuses it: the same refusal whatever that folder
-- holds and however full it is, and it never waits on that folder's lock.
-- The service key and the database's own roles store in any folder, and are
-- held to both rules wherever they write. If a policy ever lets a visitor or
-- a session write outside its own folder, this skip has to go.
--
-- Left alone:
--   * a file replacing its own name: the worker's clean copy (USE-58), and a
--     repeat of the same name, which storage itself refuses with 409;
--   * a move, where the row as it was is not another file;
--   * any name but the three originals', such as a small copy's;
--   * a row that records no size, which returns before the lock as it did.
--     Storage's own writes always carry a size; a zero-byte object stored
--     straight through storage is the one upload not held to this (threat
--     206's residual): it takes no space, no confirm accepts it, and the
--     sweep removes it.
--
-- Ids that already have two files keep them: the sweep removes the one no
-- item names within 24 hours (USE-28). No data is changed.
--
-- Order: merge and deploy first, then push (README, the USE-217 upgrade
-- note). Storage answers this refusal with the same statusCode "409" and
-- "The resource already exists" as a second upload of the same name
-- (storage-api v1.112.4, checked locally), so the app before USE-217 answers
-- it `upload_exists` too. Rollback: redeploy that app; the rule can stay.

-- ---------------------------------------------------------------------------
-- file_limit_check: refuse a file that would take its account past the limit,
-- or that would be a second file for one item id
--
-- As in 20261209070000_file_limit.sql, with the folder check added before
-- the lock and the id rule after it, before the sum. Same name, arguments
-- and result, so create or replace keeps the trigger items_file_limit; the
-- revoke is repeated so this file reads alone.
-- ---------------------------------------------------------------------------
create or replace function private.file_limit_check()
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
  v_item  text;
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

  -- Only the writer's own folder (USE-217). A signed-in person or a visitor
  -- writing into a folder that isn't their own is left to the folder policy,
  -- which refuses it: neither rule reads that folder for them, and they never
  -- take its lock. The two roles are named, and the role is the one the write
  -- runs as, because that is what row-level security goes by; this definer
  -- function doesn't change it. The folder test is items_files_insert_own's
  -- own, so every write skipped here is one that policy refuses, and a
  -- visitor has no folder. Every other role, the service key's and the
  -- database's own included, stores in any folder and is held to both rules.
  -- If a policy ever lets a visitor or a session write outside its own
  -- folder, this skip has to go.
  if pg_catalog.current_setting('role') in ('anon', 'authenticated')
     and (storage.foldername(new.name))[1] is distinct from auth.uid()::text then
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

  -- One file per item id (USE-217, decision 200). Only an original's three
  -- names (.jpg, .png, .webp). A small copy's two names (USE-115) are not
  -- checked here: attach_small_image records only one, and the sweep removes
  -- an unrecorded one after 24 hours, like any unconfirmed file.
  -- Read after the lock, so another upload of the id that held it is seen
  -- once it has committed. A row already stored under this name is this
  -- file being replaced, not a second one; on an update, the row as it was
  -- is this file being moved.
  if new.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$' then
    v_item := pg_catalog.split_part(new.name, '.', 1);
    if not exists (select 1 from storage.objects o where o.bucket_id = 'items' and o.name = new.name)
       and exists (
         select 1
           from storage.objects o
          where o.bucket_id = 'items'
            and o.name in (v_item || '.jpg', v_item || '.png', v_item || '.webp')
            and o.name <> new.name
            and not (tg_op = 'UPDATE' and old.bucket_id = 'items' and o.name = old.name)
       ) then
      -- Answered as storage answers a second file of the same name. No name
      -- or size in it.
      raise exception 'an item id holds one file' using errcode = 'unique_violation';
    end if;
  end if;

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
