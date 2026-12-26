-- A backup run copies an account at the next run after one of its items is
-- deleted (USE-178, decision 196).
--
-- backup.accounts() gains a fourth column, deleted_at: the time of the
-- account's newest tombstone in public.item_deletions, null when it has none
-- and for a departed account. The run counts an account as due when that
-- time is later than five minutes before the run that last finished it, so
-- every snapshot names no item deleted before its run began, and a restore
-- of an older snapshot can take deletions from the newest one.
--
-- The return type changes, so the function is dropped and made again, with
-- the same rights: its owner's, a pinned search path, and only
-- tuckaway_backup may run it. Ids and times only, as before.
--
-- The app reads the list with `select *` and takes either shape, so the run
-- works the same from the deploy until this migration is pushed, and starts
-- copying accounts after deletions at the first run after the push. No new
-- table, column, policy or table grant: the backup role could already read
-- item_deletions, and item_deletions_user_id_idx serves the lookup.

drop function backup.accounts();

-- Every live account with when a run last finished it and when one of its
-- items was last deleted, oldest finished first, and then every account that
-- is gone but still has objects in the bucket (departed), whose names the
-- next run hides. Ids and times only. The one call of the job not tied to
-- one account.
create function backup.accounts()
returns table (user_id uuid, departed boolean, checked_at timestamptz, deleted_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select a.user_id, a.departed, a.checked_at, a.deleted_at
    from (
      select u.id as user_id, false as departed, b.checked_at,
             (select max(d.deleted_at) from public.item_deletions d where d.user_id = u.id) as deleted_at
        from auth.users u
        left join private.backup_objects b on b.user_id = u.id and b.kind = 'account'
      union all
      select o.user_id, true, null::timestamptz, null::timestamptz
        from private.backup_objects o
       where not exists (select 1 from auth.users u where u.id = o.user_id)
       group by o.user_id
    ) a
   order by a.departed desc, a.checked_at nulls first, a.user_id
$$;

revoke all on function backup.accounts() from public, anon, authenticated, service_role;
grant execute on function backup.accounts() to tuckaway_backup;
