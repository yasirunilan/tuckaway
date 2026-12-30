-- Every account's large writes have a pace limit (USE-398, decision 240;
-- threat 295). Everyone shares one database, so how fast one account can
-- write there is bounded, as USE-395 bounds what it keeps.
--
--   * write_pace_0 to write_pace_127: the counters
--   * write_pace_counter: which of them an account uses
--   * take_write_pace: counts one write, or refuses it with TI007
--   * write_pace, the trigger function, and its trigger `a_write_pace` on
--     every table a signed-in person's request writes to, and on the sign-in
--     service's table of authenticator apps
--   * file_limit_check: as in USE-395's migration, and a file counts too
--   * write_pace_wait: how long the caller's own account has to wait
--   * capture_tokens: a session revokes a token and doesn't delete its row
--   * items.file_path: at most 128 bytes. The app's own paths have at most 78
--   * pg_graphql: removed where it is on. The app doesn't use it
--
-- An account may write 6 MB at once, and then 100 KB a minute. Nobody using
-- the app normally meets it: 50 saves with every field at its cap, 40
-- pictures and 20 of the largest edits, all together, are about 5.3 MB.
--
-- Every bound is held here, because a signed-in person can reach the database
-- API and storage without the app. It adds no table and no column, and
-- changes no stored row.
--
-- Order: merge and deploy first, then push (README, the USE-398 upgrade
-- note). Either half works without the other.
--
-- Rollback: restore file_limit_check from
-- 20261223210000_account_record_bounds.sql (create or replace). Then
--   drop trigger a_write_pace on public.items;
--   drop trigger a_write_pace on public.item_content;
--   drop trigger a_write_pace on public.imports;
--   drop trigger a_write_pace on public.capture_tokens;
--   drop trigger a_write_pace on public.user_settings;
--   drop trigger a_write_pace on public.account_keys;
--   drop trigger a_write_pace on auth.mfa_factors;
--   drop function public.write_pace_wait(), private.write_pace(),
--     private.take_write_pace(uuid, bigint, integer, integer), private.write_pace_counter(uuid, bigint);
--   alter table public.items drop constraint items_file_path_short;
--   grant delete on public.capture_tokens to authenticated;
--   create policy capture_tokens_delete_own on public.capture_tokens
--     for delete to authenticated using ((select auth.uid()) = user_id);
-- and drop the sequences private.write_pace_0 to private.write_pace_127.

-- ---------------------------------------------------------------------------
-- The counters
--
-- Sequences. Nothing but the functions below may read or move one.
--
-- 128 of them, about 1 MB in all. The number of accounts is held well under
-- that (account_limits, accounts_max); tests/db/catalog.test.ts fails if the
-- two ever meet.
-- ---------------------------------------------------------------------------
do $$
begin
  for i in 0..127 loop
    execute pg_catalog.format('create sequence private.write_pace_%s', i);
    execute pg_catalog.format('revoke all on sequence private.write_pace_%s from public, anon, authenticated, service_role', i);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- write_pace_counter: the counter an account uses, and where its count stands
--
-- p_clock is the clock's step now. A counter's value is the mark of the
-- account that uses it (26 bits, from a hash of its id) and its count (36
-- bits). A count that the clock has passed is empty, and an empty count is
-- the same as none. So any account may take an empty counter, and one that
-- has a count keeps its counter until the clock has passed it, whatever other
-- accounts do.
--
--   place   0 to 126: the account's own, or the first empty one. Looked for
--           from a place its id gives, so its own is nearly always the first.
--           127 when others use all of those. That one is shared: the
--           accounts there are limited together, and its mark is 0
--   mark    what to keep with the count
--   stands  the count, never before the clock
-- ---------------------------------------------------------------------------
create function private.write_pace_counter(p_user uuid, p_clock bigint, out place integer, out mark bigint, out stands bigint)
returns record
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_part   constant bigint  := 68719476736; -- 2^36
  c_shared constant integer := 127;
  v_hash  bigint  := pg_catalog.hashtextextended(p_user::text, 398);
  v_first integer := ((v_hash >> 26) & 1048575) % c_shared;
  v_at    integer;
  v_value bigint;
begin
  mark := 1 + (v_hash & 33554431);
  for i in 0..c_shared - 1 loop
    v_at := (v_first + i) % c_shared;
    v_value := coalesce(pg_catalog.pg_sequence_last_value(pg_catalog.format('private.write_pace_%s', v_at)::regclass), 0);
    if v_value % c_part <= p_clock then
      place := coalesce(place, v_at);
    elsif v_value / c_part = mark then
      place := v_at;
      stands := v_value % c_part;
      return;
    end if;
  end loop;

  stands := p_clock;
  if place is null then
    place := c_shared;
    mark := 0;
    stands := greatest(coalesce(pg_catalog.pg_sequence_last_value(pg_catalog.format('private.write_pace_%s', c_shared)::regclass), 0), p_clock);
  end if;
end;
$$;
revoke all on function private.write_pace_counter(uuid, bigint) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- take_write_pace: counts one write of an account, or refuses it
--
-- One step is 1 KB. The count is a moment on a clock that goes on by 100
-- steps a minute: a write moves it forward by its steps, and is refused with
-- TI007 when that would take it more than 6,144 steps past the clock. A
-- write it refuses moves nothing, so waiting always helps. An account that hasn't
-- written for a while starts from the clock, never from before it.
--
-- p_spare: steps past the limit that this write alone may use. It is for
-- revoking a token, which must work when everything else is refused.
--
-- One lock for all the counters makes the count exact for writes at the same
-- moment. It is given back at once, by ending the inner block with an error
-- that is caught there: a sequence doesn't go back with it. So nothing is
-- ever waited for while it is held, no account waits for another's request to
-- end, and it can't be part of a deadlock with an item, a token, a setting or
-- an account's deletion (threat 92). That error's code doesn't end in 000,
-- because catching such a code catches every TI code.
-- ---------------------------------------------------------------------------
create function private.take_write_pace(p_user uuid, p_bytes bigint, p_least integer, p_spare integer)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_at_once    constant bigint := 6144;
  c_per_minute constant bigint := 100;
  c_part       constant bigint := 68719476736; -- 2^36
  v_steps bigint := greatest(p_least, 1 + p_bytes / 1024);
  v_clock bigint;
  v_counter record;
  v_taken boolean := false;
begin
  begin
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('tuckaway.write_pace', 0));
    v_clock := pg_catalog.floor(extract(epoch from pg_catalog.clock_timestamp()) * c_per_minute / 60)::bigint;
    select * into v_counter from private.write_pace_counter(p_user, v_clock);
    if v_counter.stands + v_steps <= v_clock + c_at_once + p_spare then
      perform pg_catalog.setval(pg_catalog.format('private.write_pace_%s', v_counter.place)::regclass,
                                v_counter.mark * c_part + v_counter.stands + v_steps);
      v_taken := true;
    end if;
    raise exception 'give the lock back' using errcode = 'TI099';
  exception when sqlstate 'TI099' then
    null;
  end;

  if not v_taken then
    raise exception 'too many large writes' using errcode = 'TI007';
  end if;
end;
$$;
revoke all on function private.take_write_pace(uuid, bigint, integer, integer) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- write_pace: what a write counts as, and for whom
--
-- Whom. A signed-in person's own request (the role claim `authenticated`,
-- which they can't change) counts for the account that sends it, and never for
-- the account a row names: this runs before row-level security. Without a
-- session, a save with a capture token and the making of a token count for
-- their owner. Adding an authenticator app counts for the account that the
-- sign-in service has checked. Every other write is let through: the
-- worker's, and the database owner's.
--
-- What. The size of the new row, and what else the write makes the database
-- write:
--   * items: 1 KB more, for its job, its clean-up row and the day's count
--   * item_content: the owner's own columns and the words of the title. 2 KB
--     more, because the row is written again with everything short it holds
--   * capture_tokens: revoking an active one may go 1,024 steps past the
--     limit, so a token can be revoked when its saves have used the pace up
--   * user_settings: switching "Don't analyze" on rewrites every waiting
--     item, its job and the imports still open (user_settings_after_write):
--     3 steps for each item and 1 for each import
--   * mfa_factors: the row eight times, because an index holds the app's name
--     too, and a long name takes much more room there
-- ---------------------------------------------------------------------------
create function private.write_pace()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_session boolean := coalesce(auth.jwt() ->> 'role', '') = 'authenticated';
  v_user  uuid;
  v_bytes bigint;
  v_least integer := 1;
  v_spare integer := 0;
begin
  if v_session then
    v_user := auth.uid();
  elsif tg_table_name = 'items' then
    if new.capture_token_id is not null then
      v_user := new.user_id;
    end if;
  elsif tg_table_name = 'capture_tokens' and tg_op = 'INSERT' then
    v_user := new.user_id;
  elsif tg_table_name = 'mfa_factors' then
    v_user := new.user_id;
  end if;
  if v_user is null then
    return new;
  end if;

  if tg_table_name = 'item_content' then
    v_bytes := 2048
             + coalesce(pg_catalog.octet_length(new.owner_title_sealed), 0)
             + coalesce(pg_catalog.octet_length(new.owner_tags_added_sealed), 0)
             + coalesce(pg_catalog.octet_length(new.owner_tags_removed_sealed), 0)
             + 4 * coalesce(pg_catalog.cardinality(new.head_words), 0);
  elsif tg_table_name = 'mfa_factors' then
    v_bytes := 8 * pg_catalog.pg_column_size(new);
  else
    v_bytes := pg_catalog.pg_column_size(new);
  end if;

  if tg_table_name = 'items' then
    v_bytes := v_bytes + 1024;
  elsif tg_table_name = 'capture_tokens' and tg_op = 'UPDATE' then
    if old.revoked_at is null and new.revoked_at is not null then
      v_spare := 1024;
    end if;
  elsif tg_table_name = 'user_settings' then
    if new.skip_ai_by_default and (tg_op = 'INSERT' or not old.skip_ai_by_default) then
      v_least := 1 + 3 * (select count(*) from public.items i where i.user_id = v_user and i.status = 'pending')
                   + (select count(*) from public.imports m where m.user_id = v_user and not m.skip_ai);
    end if;
  end if;

  perform private.take_write_pace(v_user, v_bytes, v_least, v_spare);
  return new;
end;
$$;
revoke all on function private.write_pace() from public, anon, authenticated, service_role;
grant execute on function private.write_pace() to supabase_auth_admin;

-- ---------------------------------------------------------------------------
-- The triggers
--
-- The name sorts first, so a write is counted before any other rule looks at
-- it or takes a lock.
--
-- item_content: insert only. correct_item is the one way a signed-in person
-- writes there, and it inserts with "update if it is there", which passes the
-- insert trigger each time.
--
-- user_settings: only a write a person sends themselves. Deleting an account
-- makes its missing settings row first, inside a function that runs as its
-- owner, and a deletion is never refused or counted.
--
-- auth.mfa_factors: insert only. Signing in with an authenticator app adds a
-- row to another table, confirming one is an update and removing one a delete,
-- so none of these is counted or refused.
-- ---------------------------------------------------------------------------
create trigger a_write_pace
  before insert on public.items
  for each row execute function private.write_pace();
create trigger a_write_pace
  before insert on public.item_content
  for each row execute function private.write_pace();
create trigger a_write_pace
  before insert on public.imports
  for each row execute function private.write_pace();
create trigger a_write_pace
  before insert or update on public.capture_tokens
  for each row execute function private.write_pace();
create trigger a_write_pace
  before insert or update on public.user_settings
  for each row
  when (current_user = 'authenticated')
  execute function private.write_pace();
create trigger a_write_pace
  before insert on public.account_keys
  for each row execute function private.write_pace();
create trigger a_write_pace
  before insert on auth.mfa_factors
  for each row execute function private.write_pace();

-- ---------------------------------------------------------------------------
-- A token is revoked, not deleted
--
-- The app revokes tokens, and the old ones go when a new one is made
-- (create_capture_token). So a session needs no right to delete a row, as with
-- items (20261206220000_delete_item.sql).
-- ---------------------------------------------------------------------------
revoke delete on public.capture_tokens from authenticated;
drop policy capture_tokens_delete_own on public.capture_tokens;

-- ---------------------------------------------------------------------------
-- An item's file path is short
--
-- An index holds the path, so it is kept short. A database that holds a longer
-- one stops this migration, on purpose: the app makes none.
-- ---------------------------------------------------------------------------
alter table public.items
  add constraint items_file_path_short check (pg_catalog.octet_length(file_path) <= 128);

-- ---------------------------------------------------------------------------
-- One database API
--
-- The app doesn't use GraphQL, and what a person can do is checked for the
-- other API alone. Does nothing where it is off.
-- ---------------------------------------------------------------------------
drop extension if exists pg_graphql;

-- ---------------------------------------------------------------------------
-- file_limit_check: as in 20261223210000_account_record_bounds.sql, and a file
-- a signed-in person sends counts towards their pace
--
-- Asked after the test of the writer's own folder, so a file sent into
-- someone else's counts for nobody and is left to the folder policy, and
-- after the test of the details' size. What counts is the size of the details. The file itself is in
-- storage, where the 25 MB hold it.
--
-- A refusal reaches the sender as one of storage's own errors, without its
-- code. The app asks write_pace_wait for the reason.
-- ---------------------------------------------------------------------------
create or replace function private.file_limit_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_details_max constant integer := 4096;
  c_files_spare constant integer := 200;
  v_owner   uuid;
  v_max     bigint;
  v_files   bigint;
  v_moved   boolean;
  v_details integer;
  v_size    bigint;
  v_old     bigint;
  v_used    bigint;
  v_item    text;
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
  -- which refuses it: no rule below reads that folder for them, and they never
  -- take its lock. The two roles are named, and the role is the one the write
  -- runs as, because that is what row-level security goes by; this definer
  -- function doesn't change it. The folder test is items_files_insert_own's
  -- own, so every write skipped here is one that policy refuses, and a
  -- visitor has no folder. Every other role, the service key's and the
  -- database's own included, stores in any folder and is held to every rule.
  -- If a policy ever lets a visitor or a session write outside its own
  -- folder, this skip has to go.
  if pg_catalog.current_setting('role') in ('anon', 'authenticated')
     and (storage.foldername(new.name))[1] is distinct from auth.uid()::text then
    return new;
  end if;

  -- The details sent with the file (USE-395). No name, size or detail in the message.
  v_details := pg_catalog.octet_length(coalesce(new.metadata::text, '')) + pg_catalog.octet_length(coalesce(new.user_metadata::text, ''));
  if v_details > c_details_max
     and (tg_op = 'INSERT'
          or v_details > pg_catalog.octet_length(coalesce(old.metadata::text, '')) + pg_catalog.octet_length(coalesce(old.user_metadata::text, ''))) then
    raise exception 'file details too large' using errcode = 'TS003';
  end if;

  -- The account's pace (USE-398), before anything here waits for a lock. Storage
  -- passes this check twice for a file it stores, so a file counts as 4 KB at least.
  if coalesce(auth.jwt() ->> 'role', '') = 'authenticated' then
    perform private.take_write_pace(auth.uid(), v_details, 2, 0);
  end if;

  v_size := private.object_bytes(new.metadata);
  if new.metadata is not null then
    perform pg_catalog.pg_advisory_xact_lock(private.file_limit_lock_key(v_owner));
  end if;

  -- One file per item id (USE-217, decision 200). Only an original's three
  -- names (.jpg, .png, .webp). A small copy's two names (USE-115) are not
  -- checked here: attach_small_image records only one, and the sweep removes
  -- an unrecorded one after 24 hours, like any unconfirmed file.
  -- Read after the lock, so another upload of the id that held it is seen
  -- once it has committed. A row already stored under this name is this
  -- file being replaced, not a second one; on an update, the row as it was
  -- is this file being moved. A file with no bytes is not held to it: no
  -- confirm accepts one, and the sweep removes it.
  if v_size > 0
     and new.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$' then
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

  select l.files_bytes_max, l.items_max::bigint * 2 + c_files_spare into v_max, v_files from private.account_limits() l;
  -- A file moved within the folder: the row as it was is not another file.
  v_moved := tg_op = 'UPDATE' and old.bucket_id = 'items' and old.name is distinct from new.name
             and pg_catalog.starts_with(old.name, v_owner::text || '/');

  -- The number of files (USE-395).
  if private.folder_files(v_owner, new.name) - (case when v_moved then 1 else 0 end) >= v_files
     and not exists (select 1 from storage.objects o where o.bucket_id = 'items' and o.name = new.name) then
    raise exception 'too many files' using errcode = 'TS003', detail = v_files::text;
  end if;

  -- A row that records no size adds nothing to the sum, so it cannot take the
  -- account past its limit. It is checked when its size is set (UPDATE OF
  -- metadata).
  if v_size = 0 then
    return new;
  end if;

  v_used := private.folder_bytes(v_owner, new.name);
  if v_moved then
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

-- ---------------------------------------------------------------------------
-- write_pace_wait: the seconds until the caller's own account may write again
--
-- 0 when there is room for 100 KB, which is more than any one write counts
-- as, so it can't answer 0 just after a refusal. For the app, to give the
-- reason when storage refuses an upload. It takes no argument and answers for
-- auth.uid() alone; a caller with no user gets 0.
-- ---------------------------------------------------------------------------
create function public.write_pace_wait()
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c_at_once    constant bigint := 6144;
  c_per_minute constant bigint := 100;
  c_room       constant bigint := 100;
  v_clock bigint := pg_catalog.floor(extract(epoch from pg_catalog.clock_timestamp()) * c_per_minute / 60)::bigint;
begin
  if auth.uid() is null then
    return 0;
  end if;
  return (select greatest(0, pg_catalog.ceil((c.stands + c_room - v_clock - c_at_once) * 60.0 / c_per_minute))::integer
            from private.write_pace_counter(auth.uid(), v_clock) c);
end;
$$;
revoke all on function public.write_pace_wait() from public, anon, authenticated, service_role;
grant execute on function public.write_pace_wait() to authenticated;
