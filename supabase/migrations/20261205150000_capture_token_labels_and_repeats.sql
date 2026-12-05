-- Capture tokens, two corrections found in review of the first migration:
--   * a token's label may not hold control or invisible format characters,
--     and must show something
--   * a repeat of a save that already succeeded is answered as a repeat even
--     when the account is at its daily ceiling

-- ---------------------------------------------------------------------------
-- capture_tokens.label
--
-- The label is shown back to the owner in the list where they choose which
-- token to revoke. The owner may set it through the database API (the update
-- grant on `label`), where only the length was checked, so the rule has to be
-- here and not only in the app.
--
-- Refused anywhere in a label: the C0 and C1 controls and delete, the soft
-- hyphen, zero-width characters, direction marks, embeddings, overrides and
-- isolates, line and paragraph separators, the byte order mark, annotation
-- and musical format controls, and tag characters.
--
-- Required: at least one character that is not a space, a filler, a blank
-- pattern or a variation selector.
--
-- The same two lists are in src/lib/tokens/label.ts. tests/db/tokens.test.ts
-- runs one set of labels through both. Change them together.
--
-- `\xhhh` is the character with that code point. The lists name code points
-- only, so the result does not depend on the database's locale.
-- ---------------------------------------------------------------------------

-- A row that fails was written before the rule existed. Its refused
-- characters are removed; if nothing visible is left, it is named plainly.
-- The label identifies nothing but the row to its owner, and no row loses its
-- owner, its hash or its revoked state.
update public.capture_tokens
   set label = pg_catalog.regexp_replace(
         label,
         '[\x01-\x1F\x7F-\x9F\xAD\x61C\x180E\x200B-\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\x1D173-\x1D17A\xE0000-\xE007F]',
         '',
         'g'
       )
 where label ~ '[\x01-\x1F\x7F-\x9F\xAD\x61C\x180E\x200B-\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\x1D173-\x1D17A\xE0000-\xE007F]';

update public.capture_tokens
   set label = 'Token'
 where label !~ '[^\x20\xA0\x34F\x115F\x1160\x1680\x17B4\x17B5\x180B-\x180D\x180F\x2000-\x200A\x202F\x205F\x2800\x3000\x3164\xFE00-\xFE0F\xFFA0\xE0100-\xE01EF]';

alter table public.capture_tokens add constraint capture_tokens_label_is_plain check (
  label !~ '[\x01-\x1F\x7F-\x9F\xAD\x61C\x180E\x200B-\x200F\x2028-\x202E\x2060-\x206F\xFEFF\xFFF9-\xFFFB\x1D173-\x1D17A\xE0000-\xE007F]'
  and label ~ '[^\x20\xA0\x34F\x115F\x1160\x1680\x17B4\x17B5\x180B-\x180D\x180F\x2000-\x200A\x202F\x205F\x2800\x3000\x3164\xFE00-\xFE0F\xFFA0\xE0100-\xE01EF]'
);

-- ---------------------------------------------------------------------------
-- capture_with_token: the same function with one step added
--
-- A device that did not hear the reply to a save sends it again with the same
-- id. Below the ceiling that was answered 'duplicate'; at the ceiling it was
-- answered 'over_limit', so the device could not tell that its item was safe.
-- The id is now looked for first. Only a new save is refused at the ceiling.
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

  insert into public.items (id, user_id, kind, source_url, file_path, user_note, skip_ai, capture_token_id)
  values (p_id, v_user_id, p_kind, p_source_url, p_file_path, p_user_note, coalesce(p_skip_ai, false), v_token_id)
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
