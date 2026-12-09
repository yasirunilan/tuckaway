-- Files in the folders of deleted accounts are swept too (USE-89, threats
-- 46, 89, 191 and 197).
--
--   * orphan_file_owners: as in 20261208090000, but the account id is read
--     from the folder's name instead of being joined to auth.users, so the
--     folder of an account that no longer exists is listed like any other
--
-- Replaces decision 113 (a deleted account's folder is left alone). The
-- replacement is awaiting the owner's decision: do not apply this to the
-- hosted project until the owner confirms it. Once applied and deployed, the
-- scheduled runs remove every file more than 24 hours old in a folder with
-- no account, including folders left by accounts deleted before this, 200
-- files per account per run.
--
-- list_orphan_files and private.in_own_folder do not change: the listing
-- never read auth.users, and a deleted account's items went with it
-- (items.user_id ... on delete cascade), so no item names any file there.
-- This migration writes and deletes nothing.

-- ---------------------------------------------------------------------------
-- orphan_file_owners: the accounts that have a file to sweep
--
-- Ids only, never a path, as claim_jobs and claim_image_cleanups hand out
-- work with its own user. A candidate is a file in the items bucket, in the
-- folder of a well-formed account id, stored more than 24 hours ago, that no
-- item of that id names, and whose name the path rule accepts (USE-90). The
-- same rule holds whether the account still exists or not: for a live one
-- nothing changes, and for a deleted one, whose items are gone, every file
-- the path rule accepts is a candidate. Accounts with the oldest candidate
-- come first, so each run resumes where the last stopped with nothing stored.
--
-- The id is the folder's name, and only a lower-case canonical uuid counts,
-- so id::text is the folder's name exactly and in_own_folder's comparison
-- holds. The cast sits behind the case on purpose: Postgres does not promise
-- the order in which conditions of a where clause run, and a bare cast beside
-- the pattern could meet "not-a-uuid/" first, raise 22P02 and stop every
-- sweep. A case evaluates its condition before its result.
--
-- Security definer: it reads storage.objects, which the service role's own
-- rights do not reach. It no longer reads auth.users, so it takes no lock
-- there and a deletion in progress never waits on it (threat 92).
-- ---------------------------------------------------------------------------
create or replace function public.orphan_file_owners(p_limit integer)
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_limit is null or p_limit < 1 or p_limit > 50 then
    raise exception 'orphan_file_owners: invalid arguments' using errcode = '22023';
  end if;

  return query
  select c.id
    from (select o.name,
                 o.created_at,
                 case when pg_catalog.split_part(o.name, '/', 1)
                           ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                      then pg_catalog.split_part(o.name, '/', 1)::uuid
                 end as id
            from storage.objects o
           where o.bucket_id = 'items'
             and o.created_at < pg_catalog.clock_timestamp() - interval '24 hours') c
   where c.id is not null
     and private.in_own_folder(c.id, c.name)
     and not exists (
       select 1 from public.items i
        where i.user_id = c.id and i.file_path = c.name)
   group by c.id
   order by pg_catalog.min(c.created_at), c.id
   limit p_limit;
end;
$$;

-- create or replace keeps the grants; they are repeated so this file reads
-- alone. The explicit revoke from public is required (see the queue migration).
revoke execute on function public.orphan_file_owners(integer) from public, anon, authenticated;
grant execute on function public.orphan_file_owners(integer) to service_role;
