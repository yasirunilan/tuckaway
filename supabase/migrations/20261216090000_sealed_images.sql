-- USE-140: saved images are stored sealed with their account's own key
-- (decision 134). The app seals every new image before storage sees it and
-- labels it application/octet-stream; the image route and the worker open it.
-- No table, policy or limit changes here: the 25 MB limit already sums the
-- stored (sealed) sizes, and the clean copy carries the same 29 bytes as the
-- file it replaces.

-- 1. Refuse to run if the items bucket keeps earlier versions of a file.
--    Storage's object versioning (storage-api's `versioning_status`, off by
--    default) would keep every replaced and deleted file's bytes, readable
--    ones included, so the clean-up's write-over and every delete would leave
--    a copy behind. The column exists only on storage versions that have
--    versioning; an older storage removes replaced bytes (threat 134). The
--    hosted project reported 'DISABLED' on 16 December 2026 (USE-140).
do $$
declare
  v_status text;
  v_rows bigint;
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'storage' and table_name = 'buckets' and column_name = 'versioning_status'
  ) then
    execute 'select versioning_status::text from storage.buckets where id = $1' into v_status using 'items';
    -- A missing row also leaves v_status NULL; say what is actually wrong.
    -- EXECUTE does not set FOUND, so the row count is read instead.
    get diagnostics v_rows = row_count;
    if v_rows = 0 then
      raise exception 'the items bucket is missing; see USE-140';
    end if;
    if v_status is distinct from 'DISABLED' then
      raise exception 'the items bucket keeps earlier versions of files; see USE-140';
    end if;
  end if;
end;
$$;

-- 2. The bucket accepts the sealed label beside today's types. USE-143
--    removes the image types once no readable image is left.
do $$
begin
  update storage.buckets
     set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'application/octet-stream']
   where id = 'items';
  -- A missing bucket is a broken deployment, never something to skip.
  if not found then
    raise exception 'the items bucket is missing; see USE-140';
  end if;
end;
$$;

-- 3. The image clean-up's key (USE-58 with USE-140): the account's stored
--    row, for one running clean-up claim only, matched on its item, user and
--    lock token as `finish_image_cleanup` is. It reads and never inserts: an
--    image's file was sealed with a key that already existed, so an account
--    with no key has nothing the clean-up could open.
create function public.cleanup_account_key(p_item_id uuid, p_user_id uuid, p_lock_token uuid)
returns table (kek_id text, wrapped bytea)
language sql
stable
security definer
set search_path = ''
as $$
  select k.kek_id, k.wrapped
    from public.image_cleanups c
    join public.account_keys k on k.user_id = c.user_id
   where c.item_id = p_item_id
     and c.user_id = p_user_id
     and c.status = 'running'
     and c.lock_token = p_lock_token
$$;

revoke all on function public.cleanup_account_key(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.cleanup_account_key(uuid, uuid, uuid) to service_role;
