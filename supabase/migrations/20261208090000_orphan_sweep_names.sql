-- The orphan-file sweep lists only names it can remove (USE-90, threats 4,
-- 46 and 191).
--
--   * private.in_own_folder: the worker's path rule (isInOwnFolder in
--     src/lib/storage-path.ts), in SQL
--   * orphan_file_owners, list_orphan_files: as in 20261208080000, plus that
--     rule, so neither lists a name the worker would refuse
--
-- Before this, an account whose only old files had names the rule refuses
-- (stored before items_files_app_names: "?", "..", "//", a bare "<uuid>")
-- was listed first on every run and never made progress; twenty such
-- accounts filled every place in the sweep. Both functions now return a
-- subset of what they returned before, so nothing new can be removed. The
-- worker still checks every name itself before storage is asked anything.
-- This migration writes and deletes nothing.

-- ---------------------------------------------------------------------------
-- in_own_folder: the worker's path rule, held equal to isInOwnFolder by
-- tests/db/orphan-files.test.ts.
--
-- The last three expressions are those of the items_file_in_own_folder check
-- (20261206153000_worker_tidy_up.sql). The length differs on purpose: the
-- worker counts UTF-16 units, where a character outside the Basic
-- Multilingual Plane counts as two, so each such character is counted twice
-- here. The column check counts characters and stays as it is.
-- ---------------------------------------------------------------------------
create function private.in_own_folder(p_user_id uuid, p_path text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_user_id is not null and p_path is not null
     and pg_catalog.char_length(pg_catalog.regexp_replace(p_path, '[\U00010000-\U0010FFFF]', 'xx', 'g')) <= 512
     and pg_catalog.split_part(p_path, '/', 1) = p_user_id::text
     and p_path ~ '^[^/]+(/[^/]+)+$'
     and p_path !~ '(^|/)\.\.?(/|$)'
     and p_path !~ '[\\?#%\x01-\x1f\x7f]'
$$;
revoke all on function private.in_own_folder(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- orphan_file_owners: the accounts that have a file to sweep
--
-- Ids only, never a path, as claim_jobs and claim_image_cleanups hand out
-- work with its own user. A candidate is a file in the items bucket, in the
-- folder of an account that exists, stored more than 24 hours ago, that no
-- item of that account names, and whose name the path rule accepts (USE-90):
-- an account holding only names the worker would refuse is never listed, so
-- it holds no place in the sweep. A folder whose account was deleted is left
-- alone: decision 113, taken on the owner's behalf under the 30-minute rule
-- on 8 December 2026 (follow-up USE-89; threat 191). Accounts with the
-- oldest candidate come first, so each run resumes where the last stopped
-- with nothing stored.
--
-- Security definer: it reads storage.objects and auth.users, which the
-- service role's own rights do not reach. It reads nothing else of an item.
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
  select u.id
    from storage.objects o
    join auth.users u on u.id::text = pg_catalog.split_part(o.name, '/', 1)
   where o.bucket_id = 'items'
     and o.created_at < pg_catalog.clock_timestamp() - interval '24 hours'
     and private.in_own_folder(u.id, o.name)
     and not exists (
       select 1 from public.items i
        where i.user_id = u.id and i.file_path = o.name)
   group by u.id
   order by pg_catalog.min(o.created_at), u.id
   limit p_limit;
end;
$$;

-- ---------------------------------------------------------------------------
-- list_orphan_files: one account's files to sweep, a page at a time
--
-- Names in the items bucket inside p_user_id's folder, stored more than 24
-- hours ago, that no item of p_user_id names, and that the path rule accepts
-- (USE-90): a name the worker would refuse is never listed, so it cannot
-- fill the pages of an account's turn. The folder is written as a range over
-- the bucket's C-collated name index: every name that starts with "<id>/"
-- sorts at or after it and before "<id>0", since "0" follows "/"; p_after is
-- a bound on the same index. Ordered by name, after p_after (null: from the
-- start), so the worker pages through them without holding anything between
-- pages. A null created_at never qualifies. Nothing is locked or written.
-- ---------------------------------------------------------------------------
create or replace function public.list_orphan_files(p_user_id uuid, p_after text, p_limit integer)
returns setof text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_folder text;
begin
  if p_user_id is null or p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'list_orphan_files: invalid arguments' using errcode = '22023';
  end if;
  v_folder := p_user_id::text || '/';

  return query
  select o.name
    from storage.objects o
   where o.bucket_id = 'items'
     and o.name collate "C" >= v_folder
     and o.name collate "C" < p_user_id::text || '0'
     and pg_catalog.starts_with(o.name, v_folder)
     and o.name collate "C" > coalesce(p_after, '')
     and o.created_at < pg_catalog.clock_timestamp() - interval '24 hours'
     and private.in_own_folder(p_user_id, o.name)
     and not exists (
       select 1 from public.items i
        where i.user_id = p_user_id and i.file_path = o.name)
   order by o.name collate "C"
   limit p_limit;
end;
$$;

-- create or replace keeps the grants; they are repeated so this file reads
-- alone. The explicit revoke from public is required (see the queue migration).
revoke execute on function public.orphan_file_owners(integer) from public, anon, authenticated;
revoke execute on function public.list_orphan_files(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.orphan_file_owners(integer) to service_role;
grant execute on function public.list_orphan_files(uuid, text, integer) to service_role;
