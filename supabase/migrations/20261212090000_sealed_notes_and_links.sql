-- Links and notes are stored sealed, whichever way they are saved (USE-137,
-- part 2, threats 217 and 223). Part 4 of encrypting saved content at rest
-- ends here.
--
--   * Signed-in users may insert an item's sealed link and note and its word
--     fingerprints, and still update none of them: a saved link or note never
--     changes, so its words never fall behind it.
--   * capture_with_token takes the link and the note sealed with the token
--     owner's own key, and their words, where it took readable text. It still
--     finds the owner from the token's hash and takes no user.
--
-- What the database checked about a link or a note (its scheme, its length)
-- the app checks now, in src/lib/capture/schema.ts; the database checks a
-- sealed value's shape and size, and the word list's size. Signed-in users
-- keep their right to insert the readable columns until USE-143, because the
-- deployment before this one saves with it.
--
-- capture_with_token is dropped and created, because its arguments change.
-- Saving with a capture token fails until the app is deployed: the owner's
-- decision of 11 December 2026. The service role needs no grant: it has
-- table-level insert and update on items.
--
-- Rollback: drop the function; recreate it from 20261209040000_item_limits.sql
-- with the revoke and grant of 20261205130000_capture_tokens.sql; revoke the
-- insert grant. Items already sealed stay readable by the app.

grant insert (source_url_sealed, user_note_sealed, own_words, words_version) on public.items to authenticated;

-- ---------------------------------------------------------------------------
-- capture_with_token
--
-- The body of 20261209040000_item_limits.sql, with only the insert changed.
-- ---------------------------------------------------------------------------
drop function public.capture_with_token(text, uuid, text, text, text, text, boolean, integer);

create function public.capture_with_token(
  p_token_hash        text,
  p_id                uuid,
  p_kind              text,
  p_source_url_sealed bytea,
  p_file_path         text,
  p_user_note_sealed  bytea,
  p_own_words         int4[],
  p_words_version     smallint,
  p_skip_ai           boolean,
  p_daily_cap         integer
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
  v_limit    text;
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

  -- The account's own limits, before the token's: the answer names them.
  v_limit := private.item_limit_reached(v_user_id);
  if v_limit is not null then
    return v_limit;
  end if;

  -- A hard ceiling on what a leaked token can cost. It counts every capture
  -- the account made today, by token or by session, on the UTC day.
  select u.captures into v_captures
    from public.usage u
   where u.user_id = v_user_id and u.day = (pg_catalog.now() at time zone 'utc')::date;
  if coalesce(v_captures, 0) >= p_daily_cap then
    return 'over_limit';
  end if;

  begin
    -- true, or null for the insert trigger to fill from the owner's setting.
    insert into public.items (id, user_id, kind, source_url_sealed, file_path, user_note_sealed, own_words, words_version, skip_ai, capture_token_id)
    values (p_id, v_user_id, p_kind, p_source_url_sealed, p_file_path, p_user_note_sealed, p_own_words, p_words_version, case when p_skip_ai then true end, v_token_id)
    on conflict (id) do nothing;
    get diagnostics v_inserted = row_count;
  exception
    when unique_violation then
      -- Raised by the insert trigger: the id was deleted while this waited on it.
      return 'conflict';
    when sqlstate 'TI002' then
      -- The file was uploaded more than 23 hours ago (USE-28).
      return 'upload_expired';
    when sqlstate 'TI003' then
      -- The account's new items for today (USE-102).
      return 'daily_limit';
    when sqlstate 'TI004' then
      -- The items the account holds (USE-102).
      return 'item_limit';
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

-- The explicit revoke from public is required (see the queue migration).
revoke execute on function public.capture_with_token(text, uuid, text, bytea, text, bytea, int4[], smallint, boolean, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.capture_with_token(text, uuid, text, bytea, text, bytea, int4[], smallint, boolean, integer)
  to service_role;
