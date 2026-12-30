-- The check of an upload against an account's limits reads only the account's
-- own folder, however full the shared storage is (USE-416).
--
--   * folder_bytes: as in 20261209070000_file_limit.sql, the space one
--     account's files use
--   * folder_files: as in 20261223210000_account_record_bounds.sql, how many
--     files one account's folder holds
--
-- Both give the same answers as before, with the same arguments and rights,
-- and no limit changes. Only the way they read the files does.
--
-- They read them in the order of storage's name index that sorts by the "C"
-- collation, and never sort them, so that this index is the one that is read.
-- Storage has another index that starts with the bucket too. When Postgres's
-- figures about the table say that the bucket is all but empty, that one, or
-- the whole table, can look as cheap, and then every file of every account is
-- read for each file stored. OFFSET 0 keeps the order from being dropped.
--
-- It changes no table, column, policy or grant, and no stored row.
--
-- Order: merging and pushing may come in either order (the USE-416 upgrade
-- note).
--
-- Rollback: restore folder_bytes from 20261209070000_file_limit.sql and
-- folder_files from 20261223210000_account_record_bounds.sql, each as
-- `create or replace`. That takes the new setting away too.

create or replace function private.folder_bytes(p_user_id uuid, p_except text)
returns bigint
language sql
stable
security definer
set search_path = ''
set enable_sort = off
as $$
  select coalesce(pg_catalog.sum(private.object_bytes(f.metadata)), 0)::bigint
    from (select o.metadata
            from storage.objects o
           where o.bucket_id = 'items'
             and o.name collate "C" >= p_user_id::text || '/'
             and o.name collate "C" < p_user_id::text || '0'
             and pg_catalog.starts_with(o.name, p_user_id::text || '/')
             and o.name is distinct from p_except
           order by o.name collate "C"
          offset 0) f
$$;
revoke all on function private.folder_bytes(uuid, text) from public, anon, authenticated, service_role;

create or replace function private.folder_files(p_user_id uuid, p_except text)
returns bigint
language sql
stable
security definer
set search_path = ''
set enable_sort = off
as $$
  select count(*)
    from (select 1
            from storage.objects o
           where o.bucket_id = 'items'
             and o.name collate "C" >= p_user_id::text || '/'
             and o.name collate "C" < p_user_id::text || '0'
             and pg_catalog.starts_with(o.name, p_user_id::text || '/')
             and o.name is distinct from p_except
           order by o.name collate "C"
          offset 0) f
$$;
revoke all on function private.folder_files(uuid, text) from public, anon, authenticated, service_role;
