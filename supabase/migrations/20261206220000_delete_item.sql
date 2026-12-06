-- Delete an item (USE-45).
--
--   * item_deletions: a content-free record of each deleted item id
--   * delete_item: the signed-in owner deletes one item
--   * the direct delete grant on items goes: delete_item is the only way a
--     signed-in user deletes an item
--   * items_after_insert and capture_with_token refuse an id that was deleted
--
-- The app removes the item's stored file first, with the owner's own session
-- and storage's own folder policy, and then calls delete_item. No service key
-- is used anywhere on this path (rule 2).

-- ---------------------------------------------------------------------------
-- item_deletions
--
-- The item id, its owner and when it was deleted. Nothing else: no kind, no
-- address, no title. It stops a replayed save with a deleted id (the add
-- sheet trying again, a share saved again, an import resumed, a token client)
-- from bringing the item back (threat 115).
--
-- The one table without a composite reference to its parent's (id, user_id):
-- its parent item is gone by design. It references the account only, and
-- goes with it.
--
-- Kept for as long as the account exists. That is the architect's
-- recommendation, awaiting the owner's decision (USE-45).
-- ---------------------------------------------------------------------------
create table public.item_deletions (
  item_id    uuid primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  deleted_at timestamptz not null default now()
);

create index item_deletions_user_id_idx on public.item_deletions (user_id);

alter table public.item_deletions enable row level security;

create policy item_deletions_select_own on public.item_deletions
  for select to authenticated using ((select auth.uid()) = user_id);

-- Written only by delete_item. No insert, update or delete for anyone, and
-- nothing at all for the service role.
revoke all on table public.item_deletions from public, anon, authenticated, service_role;
grant select (item_id, user_id, deleted_at) on public.item_deletions to authenticated;

-- ---------------------------------------------------------------------------
-- The direct delete goes. It would bypass the record above and leave the
-- item's file behind with nothing on screen pointing to it (threat 46).
-- ---------------------------------------------------------------------------
drop policy items_delete_own on public.items;
revoke delete on public.items from authenticated;

-- ---------------------------------------------------------------------------
-- private.item_id_deleted: whether `p_id` is one of `p_user_id`'s deleted
-- items. For capture_with_token, which runs as the service role, and the
-- service role has no privilege on item_deletions. Only that owner's ids: an
-- answer about another account's would let a token at its ceiling tell a
-- deleted id from an unused one. Answers a yes or a no and nothing else.
-- ---------------------------------------------------------------------------
create function private.item_id_deleted(p_user_id uuid, p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.item_deletions d where d.item_id = p_id and d.user_id = p_user_id);
$$;

revoke execute on function private.item_id_deleted(uuid, uuid) from public, anon, authenticated;
grant execute on function private.item_id_deleted(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- capture_id_deleted: whether `p_id` is a deleted item of the live token's
-- owner. Asked before an upload link is signed on the token path, so a
-- replayed image upload cannot put a deleted image's file back in storage
-- (threats 46 and 115). The owner comes from the token, never from a
-- parameter, and the answer is a yes or a no about that owner's ids only.
-- For the service role only; a signed-in session reads its own tombstones.
-- ---------------------------------------------------------------------------
create function public.capture_id_deleted(p_token_hash text, p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.capture_tokens t
      join public.item_deletions d on d.user_id = t.user_id
     where t.token_hash = p_token_hash and t.revoked_at is null and d.item_id = p_id
  );
$$;

revoke execute on function public.capture_id_deleted(text, uuid) from public, anon, authenticated;
grant execute on function public.capture_id_deleted(text, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- items_after_insert: refuse a deleted id first
--
-- In the AFTER trigger, not the BEFORE one. An insert of an id whose delete
-- has not yet committed waits on the primary key; once the delete commits,
-- the insert goes on, and this statement reads with a fresh snapshot that
-- sees the record. A check before the insert would have read too early.
-- Raising here also undoes the job and the usage count below.
--
-- unique_violation, the same code as an id that is taken, so a caller learns
-- nothing new: the session capture answers 409, as for an id in another
-- account (threat 47). The message names nothing.
--
-- The rest is the function as in 20261206190000_imports.sql.
-- ---------------------------------------------------------------------------
create or replace function private.items_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.item_deletions d where d.item_id = new.id) then
    raise exception 'this item id cannot be used' using errcode = 'unique_violation';
  end if;

  if not new.skip_ai then
    insert into public.jobs (user_id, item_id, kind, priority)
    values (new.user_id, new.id, 'enrich', case when new.import_id is null then 0 else 1 end);
  end if;

  if new.import_id is null then
    insert into public.usage (user_id, day, captures)
    values (new.user_id, current_date, 1)
    on conflict (user_id, day) do update set captures = public.usage.captures + 1;
  else
    insert into public.usage (user_id, day, imported)
    values (new.user_id, current_date, 1)
    on conflict (user_id, day) do update set imported = public.usage.imported + 1;
  end if;

  return new;
end;
$$;

revoke all on function private.items_after_insert() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- capture_with_token: a deleted id is a conflict
--
-- The function as in 20261206170000_skip_ai_by_default.sql, with two steps
-- added. One of the owner's own deleted ids is answered 'conflict' before the
-- ceiling is looked at. And `on conflict (id) do nothing` does not
-- catch an error raised by a trigger, so a delete that commits while this
-- insert waits on the id is caught around the insert and answered the same.
--
-- Replacing a function keeps its privileges: it stays executable by the
-- service role only.
-- ---------------------------------------------------------------------------
create or replace function public.capture_with_token(
  p_token_hash text,
  p_id         uuid,
  p_kind       text,
  p_source_url text,
  p_file_path  text,
  p_user_note  text,
  p_skip_ai    boolean,
  p_daily_cap  integer
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_token_id uuid;
  v_user_id  uuid;
  v_captures integer;
  v_inserted integer;
begin
  if p_id is null or p_daily_cap is null or p_daily_cap < 0 then
    raise exception 'capture_with_token: invalid arguments' using errcode = '22023';
  end if;

  -- The lock makes a concurrent revoke or delete of this token wait until
  -- this transaction ends, and a capture that starts after a revoke has
  -- committed finds no row. It is the lock an update takes, not a shared one:
  -- two captures holding a shared lock would deadlock when both went on to
  -- write last_used_at. Captures with one token therefore run one at a time,
  -- each for the length of one insert.
  select t.id, t.user_id into v_token_id, v_user_id
    from public.capture_tokens t
   where t.token_hash = p_token_hash and t.revoked_at is null
     for no key update;
  if not found then
    return 'unauthorized';
  end if;

  -- Already saved by this owner: a repeat. It costs nothing, so the ceiling
  -- does not apply. Only the owner's own rows are looked at.
  if exists (select 1 from public.items i where i.id = p_id and i.user_id = v_user_id) then
    perform private.touch_capture_token(v_token_id, v_user_id);
    return 'duplicate';
  end if;

  -- One of this owner's deleted items: refused, before the ceiling, so a
  -- replay at the ceiling is not told to try again tomorrow (threat 115).
  -- Another account's deleted id is not looked at here: at the ceiling it is
  -- answered like an unused id, and below it the insert trigger refuses it
  -- like any taken id.
  if private.item_id_deleted(v_user_id, p_id) then
    return 'conflict';
  end if;

  -- A hard ceiling on what a leaked token can cost. It counts every capture
  -- the account made today, by token or by session.
  select u.captures into v_captures
    from public.usage u
   where u.user_id = v_user_id and u.day = current_date;
  if coalesce(v_captures, 0) >= p_daily_cap then
    return 'over_limit';
  end if;

  begin
    -- true, or null for the insert trigger to fill from the owner's setting.
    insert into public.items (id, user_id, kind, source_url, file_path, user_note, skip_ai, capture_token_id)
    values (p_id, v_user_id, p_kind, p_source_url, p_file_path, p_user_note, case when p_skip_ai then true end, v_token_id)
    on conflict (id) do nothing;
    get diagnostics v_inserted = row_count;
  exception when unique_violation then
    -- Raised by the insert trigger: the id was deleted while this waited on it.
    return 'conflict';
  end;

  perform private.touch_capture_token(v_token_id, v_user_id);

  if v_inserted = 1 then
    return 'created';
  end if;
  -- The id was taken between the look above and the insert. By the same
  -- owner: a repeat. By anyone else: refused, and nothing of that item is read.
  if exists (select 1 from public.items i where i.id = p_id and i.user_id = v_user_id) then
    return 'duplicate';
  end if;
  return 'conflict';
end;
$$;

-- ---------------------------------------------------------------------------
-- delete_item
--
-- Returns one of three fixed words and never raises on its input:
--   deleted       the item and everything made from it are gone
--   file_present  the item's stored file is still in storage; nothing was
--                 deleted. The app removes the file first, so this is a
--                 fault, and a direct caller of the database API cannot
--                 leave the file behind with no item pointing to it.
--   not_found     no such item for the caller (or no caller): another
--                 account's, one already deleted and one that never existed
--
-- Every statement carries user_id = auth.uid(), and the function takes an
-- item id and nothing else. Another account's item does not pass the filter,
-- so it is never locked or read.
--
-- The foreign keys cascade to item_content (with its search vector),
-- item_embeddings and every jobs row, the retry history and failed jobs too,
-- in this transaction. usage, queue_served, imports and capture_tokens are
-- not touched: usage is never lowered.
--
-- Lock order (threat 92): the item, then its jobs through the cascade; usage
-- never. That is the order every writer of a job keeps. A claim skips locked
-- rows. complete_enrich_job, fail_job and release_job lock the item first:
-- one that got there first has its result removed by the cascade, and one
-- that waits finds no item and writes nothing. retry_item waits on the item
-- and then answers not_found. The capture trigger only creates new rows.
--
-- The definer is the database owner, which can read storage.objects
-- (checked on the local stack for USE-45).
-- ---------------------------------------------------------------------------
create function public.delete_item(p_item_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_path text;
begin
  if v_uid is null or p_item_id is null then
    return 'not_found';
  end if;

  select i.file_path into v_path
    from public.items i
   where i.id = p_item_id and i.user_id = v_uid
     for update;
  if not found then
    return 'not_found';
  end if;

  if v_path is not null and exists (
    select 1 from storage.objects o where o.bucket_id = 'items' and o.name = v_path
  ) then
    return 'file_present';
  end if;

  delete from public.items i where i.id = p_item_id and i.user_id = v_uid;

  insert into public.item_deletions (item_id, user_id)
  values (p_item_id, v_uid)
  on conflict (item_id) do nothing;

  return 'deleted';
end;
$$;

-- The explicit revoke from public is required (see the queue migration).
-- The service role gets nothing: it has no auth.uid(), and an item is never
-- deleted with the service key.
revoke execute on function public.delete_item(uuid)
  from public, anon, authenticated, service_role;

grant execute on function public.delete_item(uuid)
  to authenticated;
