-- The owner can replace the main key without encrypting any content again
-- (USE-142, decision 141, threat 236).
--
-- Each account's own key is stored wrapped with a main key that only the
-- running app holds; the row names that main key by its id (`kek_id`). To
-- replace the main key, the app is given a second one, CONTENT_KEY_NEXT, and
-- wraps every new account key with it. The scheduled run then moves the
-- older rows across, one account per call, with these three functions:
--
--   * account_keys_to_rewrap: ids only, of accounts whose key is still
--     wrapped with the main key being replaced
--   * account_key_for_rewrap: one account's row
--   * rewrap_account_key: one account's row replaced by the same key wrapped
--     with the next main key, only if the row still holds exactly the bytes
--     the run read (a compare-and-set)
--
-- Only the wrapping changes. The account key inside it is the same, so no
-- item, fingerprint, vector or file changes, and nothing here touches them.
--
-- All three are for the service role only, which until now could not read or
-- write account_keys at all. rewrap_account_key is the first way to replace a
-- stored row (threats 212 and 236). The app opens the new wrapping again and
-- compares it with the key before it calls it; the database cannot tell a
-- real key from garbage of the right shape, and the table's checks still
-- hold the shape and the id's one written form.
--
-- No table, column, policy or grant on a table changes, and nothing in the
-- app before USE-142 calls these, so the migration and the app can go in
-- either order.

-- ---------------------------------------------------------------------------
-- account_keys_to_rewrap: the accounts still under a main key
--
-- Ids only, as the claims, orphan_file_owners and unclaimed_sign_ups return:
-- a read across accounts that hands out no key, for the scheduled run, which
-- then asks for each account's row on its own (decision 114's reading of
-- rule 2). Oldest key first, so each run carries on where the last stopped
-- with nothing stored. Only rows under p_kek_id, the main key being
-- replaced: a row under any other id could not be opened by the run anyway,
-- and listing it would only hold up the rest (README health check 36 shows
-- every id).
-- ---------------------------------------------------------------------------
create function public.account_keys_to_rewrap(p_kek_id text, p_limit integer)
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_kek_id is null or p_kek_id !~ '^k(0|[1-9][0-9]{0,2})$' or p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'account_keys_to_rewrap: invalid arguments' using errcode = '22023';
  end if;

  return query
  select k.user_id
    from public.account_keys k
   where k.kek_id = p_kek_id
   order by k.created_at, k.user_id
   limit p_limit;
end;
$$;

revoke all on function public.account_keys_to_rewrap(text, integer) from public, anon, authenticated, service_role;
grant execute on function public.account_keys_to_rewrap(text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- account_key_for_rewrap: one account's row
--
-- The wrapped key and the id of the main key it is wrapped with, for the one
-- account named; no row when it has none.
-- ---------------------------------------------------------------------------
create function public.account_key_for_rewrap(p_user_id uuid)
returns table (kek_id text, wrapped bytea)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_user_id is null then
    raise exception 'account_key_for_rewrap: invalid arguments' using errcode = '22023';
  end if;

  return query
    select k.kek_id, k.wrapped from public.account_keys k where k.user_id = p_user_id;
end;
$$;

revoke all on function public.account_key_for_rewrap(uuid) from public, anon, authenticated, service_role;
grant execute on function public.account_key_for_rewrap(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- rewrap_account_key: one account's row, under the next main key
--
-- A compare-and-set: the row is replaced only while it still holds exactly
-- the id and the bytes the run read, so a row that changed meanwhile, an
-- account deleted meanwhile, or another account's bytes named with this
-- account's id give false and change nothing. The new id must differ from
-- the old one, so a call can only move a row from one main key to another.
-- A new value of the wrong shape, or an id not in its form, is refused by
-- the table's checks, and nothing changes. created_at stays the key's
-- creation time.
-- ---------------------------------------------------------------------------
create function public.rewrap_account_key(
  p_user_id uuid,
  p_old_kek_id text,
  p_old_wrapped bytea,
  p_new_kek_id text,
  p_new_wrapped bytea
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user_id is null or p_old_kek_id is null or p_old_wrapped is null or p_new_kek_id is null or p_new_wrapped is null
     or p_new_kek_id = p_old_kek_id then
    raise exception 'rewrap_account_key: invalid arguments' using errcode = '22023';
  end if;

  update public.account_keys
     set kek_id = p_new_kek_id, wrapped = p_new_wrapped
   where user_id = p_user_id
     and kek_id = p_old_kek_id
     and wrapped = p_old_wrapped;
  return found;
end;
$$;

revoke all on function public.rewrap_account_key(uuid, text, bytea, text, bytea) from public, anon, authenticated, service_role;
grant execute on function public.rewrap_account_key(uuid, text, bytea, text, bytea) to service_role;
