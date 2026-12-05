-- Capture tokens: issuing, checking and saving with one.
--
-- A token is checked and used inside the database (see docs/ARCHITECTURE.md,
-- section 2). Three functions, executable by the service role only:
--   * create_capture_token stores the hash of a new token for one user
--   * verify_capture_token says whose live token a hash is
--   * capture_with_token finds the live token and inserts the item for its
--     owner in the same transaction, so the caller never names a user_id and a
--     revoke cannot be missed between the check and the insert

-- ---------------------------------------------------------------------------
-- capture_tokens
-- ---------------------------------------------------------------------------

-- Nothing could issue a token before this migration, so a row that fails the
-- new format was put there by hand or by a test and was never usable. Its
-- value is replaced by a digest of itself so the check below can be added.
update public.capture_tokens
   set token_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(token_hash, 'UTF8')), 'hex')
 where token_hash !~ '^[0-9a-f]{64}$';

-- Only a lowercase hex SHA-256 fits. A plain token can never be stored here
-- by mistake.
alter table public.capture_tokens add constraint capture_tokens_hash_is_sha256 check (
  token_hash ~ '^[0-9a-f]{64}$'
);

-- Lets items reference (capture_token_id, user_id), so an item can only name
-- a token of its own owner.
alter table public.capture_tokens add constraint capture_tokens_id_user_key unique (id, user_id);

-- revoked_at is write-once. Clients may update it (that is how the owner
-- revokes), so without this a session could set it back to null and bring a
-- revoked token back to life. The time is the database's, whatever was sent.
create function private.capture_tokens_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.revoked_at is not null then
    new.revoked_at := old.revoked_at;
  elsif new.revoked_at is not null then
    new.revoked_at := pg_catalog.now();
  end if;
  return new;
end;
$$;

create trigger capture_tokens_before_update
  before update on public.capture_tokens
  for each row execute function private.capture_tokens_before_update();

-- ---------------------------------------------------------------------------
-- items.capture_token_id: which token saved the item. Null: a session did.
--
-- Written only by capture_with_token. It is not in the insert or update
-- grants of signed-in users, so a client cannot set or change it; the owner
-- can read it through the existing select grant.
--
-- Deleting a token keeps its items and clears this column on them. Only this
-- column is cleared: user_id is never touched.
-- ---------------------------------------------------------------------------
alter table public.items add column capture_token_id uuid;

alter table public.items add constraint items_capture_token_fkey
  foreign key (capture_token_id, user_id)
  references public.capture_tokens (id, user_id)
  on delete set null (capture_token_id);

create index items_capture_token_idx on public.items (capture_token_id)
  where capture_token_id is not null;

-- ---------------------------------------------------------------------------
-- Shared by the two functions below. last_used_at is written at most once a
-- minute per token, so a burst of captures does not update the row each time.
-- ---------------------------------------------------------------------------
create function private.touch_capture_token(p_token_id uuid, p_user_id uuid)
returns void
language sql
security invoker
set search_path = ''
as $$
  update public.capture_tokens t
     set last_used_at = pg_catalog.now()
   where t.id = p_token_id and t.user_id = p_user_id
     and (t.last_used_at is null or t.last_used_at < pg_catalog.now() - interval '1 minute');
$$;

-- ---------------------------------------------------------------------------
-- create_capture_token: store the hash of a new token
--
-- p_user_id comes from the signed-in session of the person creating the
-- token, never from a request body. Returns the new row's id, or null when
-- the user already has 10 tokens that are not revoked.
-- ---------------------------------------------------------------------------
create function public.create_capture_token(
  p_user_id    uuid,
  p_token_hash text,
  p_label      text
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_live integer;
  v_id   uuid;
begin
  if p_user_id is null or p_token_hash is null or p_label is null then
    raise exception 'create_capture_token: invalid arguments' using errcode = '22023';
  end if;

  -- One create at a time per user, so the count below is exact.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('tuckaway.capture_tokens.' || p_user_id::text, 0)
  );

  select count(*) into v_live
    from public.capture_tokens t
   where t.user_id = p_user_id and t.revoked_at is null;
  if v_live >= 10 then
    return null;
  end if;

  insert into public.capture_tokens (user_id, token_hash, label)
  values (p_user_id, p_token_hash, p_label)
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- verify_capture_token: the owner of a live token, or null
--
-- Used before an upload link is signed and before an uploaded file is looked
-- up, because both need the owner's id to build the path. It is not what
-- guards an insert: capture_with_token checks the token again itself.
-- ---------------------------------------------------------------------------
create function public.verify_capture_token(p_token_hash text)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_token_id uuid;
  v_user_id  uuid;
begin
  select t.id, t.user_id into v_token_id, v_user_id
    from public.capture_tokens t
   where t.token_hash = p_token_hash and t.revoked_at is null;
  if not found then
    return null;
  end if;

  perform private.touch_capture_token(v_token_id, v_user_id);
  return v_user_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- capture_with_token: save one item for the owner of a live token
--
-- Returns one of: created, duplicate, conflict, unauthorized, over_limit.
--
-- There is no user parameter on purpose. The owner always comes from the
-- token row, so a caller cannot save for anyone else. There is no status
-- parameter either: the insert trigger chooses it, queues the job and counts
-- the capture, exactly as for a signed-in capture. The check
-- items_file_in_own_folder keeps an image inside the token owner's folder.
-- ---------------------------------------------------------------------------
create function public.capture_with_token(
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

  -- A hard ceiling on what a leaked token can cost. It counts every capture
  -- the account made today, by token or by session.
  select u.captures into v_captures
    from public.usage u
   where u.user_id = v_user_id and u.day = current_date;
  if coalesce(v_captures, 0) >= p_daily_cap then
    return 'over_limit';
  end if;

  insert into public.items (id, user_id, kind, source_url, file_path, user_note, skip_ai, capture_token_id)
  values (p_id, v_user_id, p_kind, p_source_url, p_file_path, p_user_note, coalesce(p_skip_ai, false), v_token_id)
  on conflict (id) do nothing;
  get diagnostics v_inserted = row_count;

  perform private.touch_capture_token(v_token_id, v_user_id);

  if v_inserted = 1 then
    return 'created';
  end if;
  -- The id is taken. By the same owner: a repeat of a request that was
  -- already saved. By anyone else: refused, and nothing of that item is read.
  if exists (select 1 from public.items i where i.id = p_id and i.user_id = v_user_id) then
    return 'duplicate';
  end if;
  return 'conflict';
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
--
-- The explicit revoke from public is required: every role may execute a new
-- function unless that built-in right is taken away.
--
-- No table grants change. Signed-in users keep select (without the hash),
-- update of label and revoked_at, and delete on their own tokens. They still
-- cannot insert a token.
-- ---------------------------------------------------------------------------
revoke execute on function private.capture_tokens_before_update()
  from public, anon, authenticated;
revoke execute on function private.touch_capture_token(uuid, uuid)
  from public, anon, authenticated;
revoke execute on function public.create_capture_token(uuid, text, text)
  from public, anon, authenticated;
revoke execute on function public.verify_capture_token(text)
  from public, anon, authenticated;
revoke execute on function public.capture_with_token(text, uuid, text, text, text, text, boolean, integer)
  from public, anon, authenticated;

grant execute on function private.touch_capture_token(uuid, uuid)
  to service_role;
grant execute on function public.create_capture_token(uuid, text, text)
  to service_role;
grant execute on function public.verify_capture_token(text)
  to service_role;
grant execute on function public.capture_with_token(text, uuid, text, text, text, text, boolean, integer)
  to service_role;
