-- "Don't analyze new items" (USE-25, threats 27 and 101 to 103).
--
--   * user_settings: one row per account, holding the owner's setting
--   * items.skip_ai has no default any more: the insert trigger fills a
--     missing value from the owner's setting, for every way of saving
--   * capture_with_token: a token may ask for "don't analyze", never for
--     analysis

-- ---------------------------------------------------------------------------
-- user_settings: one row per account. No row means every setting is off.
--
-- The owner comes from the session: user_id is in no insert or update grant,
-- so it cannot be named. There is no delete policy and no delete grant: the
-- row goes with the account.
-- ---------------------------------------------------------------------------
create table public.user_settings (
  user_id            uuid primary key default auth.uid()
                     references auth.users (id) on delete cascade,
  skip_ai_by_default boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create trigger user_settings_touch_updated_at
  before update on public.user_settings
  for each row execute function private.touch_updated_at();

alter table public.user_settings enable row level security;

create policy user_settings_select_own on public.user_settings
  for select to authenticated using ((select auth.uid()) = user_id);
create policy user_settings_insert_own on public.user_settings
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy user_settings_update_own on public.user_settings
  for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Start from nothing, as for every table, then grant the minimum. The service
-- role gets read only: no server code writes the setting with the service key.
revoke all on table public.user_settings from public, anon, authenticated, service_role;
grant select (user_id, skip_ai_by_default, updated_at) on public.user_settings to authenticated;
grant insert (skip_ai_by_default) on public.user_settings to authenticated;
grant update (skip_ai_by_default) on public.user_settings to authenticated;
grant select on public.user_settings to service_role;

-- ---------------------------------------------------------------------------
-- items: a missing skip_ai follows the owner's setting
--
-- NOT NULL is checked after BEFORE triggers, so an insert that leaves skip_ai
-- out, or sends null, reaches the trigger and is filled. An update to null
-- still fails.
-- ---------------------------------------------------------------------------
alter table public.items alter column skip_ai drop default;

-- Security definer: the setting must be read whoever inserts, a session or
-- the service role inside capture_with_token. With the inserter's rights, a
-- later slip in a grant or a policy would make the read find nothing and the
-- item would be analyzed without a sound. It reads only the row of
-- new.user_id, which for a session is always auth.uid() (user_id is not
-- insertable, and the insert policy checks the final row), and writes only
-- to `new`.
create or replace function private.items_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.skip_ai is null then
    select s.skip_ai_by_default into new.skip_ai
      from public.user_settings s
     where s.user_id = new.user_id;
    new.skip_ai := coalesce(new.skip_ai, false);
  end if;
  -- the client never chooses the status
  new.status := case when new.skip_ai then 'ready' else 'pending' end;
  return new;
end;
$$;

revoke all on function private.items_before_insert() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- capture_with_token: the same function with one line changed
--
-- A token may ask for "don't analyze". Anything else, false included, is
-- passed on as null, so the owner's setting decides. A token that asks for
-- analysis while the setting is on is saved as "don't analyze" and answered
-- as usual: refusing it would lose the item, and would tell the token's
-- holder what the owner chose (threat 101).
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

  -- A hard ceiling on what a leaked token can cost. It counts every capture
  -- the account made today, by token or by session.
  select u.captures into v_captures
    from public.usage u
   where u.user_id = v_user_id and u.day = current_date;
  if coalesce(v_captures, 0) >= p_daily_cap then
    return 'over_limit';
  end if;

  -- true, or null for the insert trigger to fill from the owner's setting.
  insert into public.items (id, user_id, kind, source_url, file_path, user_note, skip_ai, capture_token_id)
  values (p_id, v_user_id, p_kind, p_source_url, p_file_path, p_user_note, case when p_skip_ai then true end, v_token_id)
  on conflict (id) do nothing;
  get diagnostics v_inserted = row_count;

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
