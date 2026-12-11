-- Each account gets its own content key, protected by a main key that only
-- the running app holds (USE-134, decisions 119 and 120, threats 209 to 213).
--
--   * account_keys: one row per account, its key wrapped (sealed) with the
--     main key. The main key is the app's setting CONTENT_KEY, which the
--     database never sees, so nothing here opens without it. Nothing is
--     encrypted with these keys yet (USE-137)
--   * create_account_key: a signed-in account makes its own key, once
--   * token_account_key: the same for a live capture token's owner, found
--     from the token's hash; for the service role only
--   * job_account_key: the same for a running job's user, while the caller
--     holds the job's lock; for the service role only
--
-- No role may insert, change or delete a row directly, the service role
-- included, and the service role cannot read the table either. The three
-- functions add the first key an account is offered and never replace it; a
-- row goes with its account. Replacing the main key (rewrapping) is USE-142.

-- ---------------------------------------------------------------------------
-- account_keys
--
-- The parent is the account itself, so the key references auth.users: there
-- is no item to pair it with. Deleting an account deletes its key, which
-- leaves anything of it that remains unreadable.
--
-- The checks hold the shape the app writes (src/lib/crypto/account-key.ts):
-- the main key's id, and 61 bytes, a sealed 32-byte key whose first byte, 1,
-- names the format. They cannot tell a real key from garbage of that shape;
-- the app finds that out when it opens the key (threat 212).
-- ---------------------------------------------------------------------------
create table public.account_keys (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  kek_id     text not null constraint account_keys_kek_id_format check (kek_id ~ '^k[0-9]{1,3}$'),
  wrapped    bytea not null constraint account_keys_wrapped_shape check (
    octet_length(wrapped) = 61 and substring(wrapped from 1 for 1) = '\x01'::bytea
  ),
  created_at timestamptz not null default now()
);

alter table public.account_keys enable row level security;

-- An account reads its own row, and nothing else.
create policy account_keys_select_own on public.account_keys
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- The guard of USE-48 and USE-49, as on every table a signed-in user reaches.
create policy account_keys_guard on public.account_keys
  as restrictive for all to authenticated
  using ((select guard.request_allowed())) with check ((select guard.request_allowed()));

revoke all on table public.account_keys from public, anon, authenticated, service_role;
grant select (user_id, kek_id, wrapped, created_at) on table public.account_keys to authenticated;

-- ---------------------------------------------------------------------------
-- create_account_key: the signed-in account's key, made once
--
-- The one way a session adds a row. It takes no user: the account is
-- auth.uid(). It stores the key it is given only when the account has none,
-- and returns the account's own row, which may be one another request of the
-- account's stored a moment earlier: the app opens what comes back, never
-- what it offered. A value of the wrong shape is refused by the table's
-- checks, and nothing is written.
--
-- Owner's rights, because nobody may insert into the table. A session that
-- has ended, or has given only the email code on an account with an
-- authenticator app, is refused by the Data API's pre-request; the function
-- asks the same rule itself, in case that setting is ever missing.
-- ---------------------------------------------------------------------------
create function public.create_account_key(p_kek_id text, p_wrapped bytea)
returns table (kek_id text, wrapped bytea)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'create_account_key needs a signed-in account' using errcode = '42501';
  end if;
  if not guard.request_allowed() then
    raise exception 'create_account_key needs a live, complete session' using errcode = '42501';
  end if;

  insert into public.account_keys (user_id, kek_id, wrapped)
  values (v_user, p_kek_id, p_wrapped)
  on conflict (user_id) do nothing;

  return query
    select k.kek_id, k.wrapped from public.account_keys k where k.user_id = v_user;
end;
$$;

revoke all on function public.create_account_key(text, bytea) from public, anon, authenticated, service_role;
grant execute on function public.create_account_key(text, bytea) to authenticated;

-- ---------------------------------------------------------------------------
-- token_account_key: the key of a live capture token's owner
--
-- For src/lib/capture/token-context.ts, which holds the service key. The
-- owner is found from a live, unrevoked token, as capture_with_token finds
-- it; the caller never names a user. A hash that is unknown or revoked
-- returns no row and writes nothing. With p_wrapped null it only reads.
-- ---------------------------------------------------------------------------
create function public.token_account_key(p_token_hash text, p_kek_id text, p_wrapped bytea)
returns table (kek_id text, wrapped bytea)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
begin
  select t.user_id into v_user
    from public.capture_tokens t
   where t.token_hash = p_token_hash and t.revoked_at is null;
  if not found then
    return;
  end if;

  if p_wrapped is not null then
    insert into public.account_keys (user_id, kek_id, wrapped)
    values (v_user, p_kek_id, p_wrapped)
    on conflict (user_id) do nothing;
  end if;

  return query
    select k.kek_id, k.wrapped from public.account_keys k where k.user_id = v_user;
end;
$$;

revoke all on function public.token_account_key(text, text, bytea) from public, anon, authenticated, service_role;
grant execute on function public.token_account_key(text, text, bytea) to service_role;

-- ---------------------------------------------------------------------------
-- job_account_key: the key of a running job's user
--
-- For the worker (src/lib/worker/queue.ts, from USE-137). It answers only
-- while a running job matches all three of its id, its user and the claim's
-- lock token, as the queue's other functions do; otherwise it returns no row
-- and writes nothing. With p_wrapped null it only reads.
-- ---------------------------------------------------------------------------
create function public.job_account_key(p_job_id uuid, p_user_id uuid, p_lock_token uuid, p_kek_id text, p_wrapped bytea)
returns table (kek_id text, wrapped bytea)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1
     from public.jobs j
    where j.id = p_job_id
      and j.user_id = p_user_id
      and j.status = 'running'
      and j.lock_token = p_lock_token;
  if not found then
    return;
  end if;

  if p_wrapped is not null then
    insert into public.account_keys (user_id, kek_id, wrapped)
    values (p_user_id, p_kek_id, p_wrapped)
    on conflict (user_id) do nothing;
  end if;

  return query
    select k.kek_id, k.wrapped from public.account_keys k where k.user_id = p_user_id;
end;
$$;

revoke all on function public.job_account_key(uuid, uuid, uuid, text, bytea) from public, anon, authenticated, service_role;
grant execute on function public.job_account_key(uuid, uuid, uuid, text, bytea) to service_role;
