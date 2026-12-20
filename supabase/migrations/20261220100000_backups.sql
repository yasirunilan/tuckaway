-- Daily encrypted backups (USE-47, decisions 151 to 157).
--
-- The app backs itself up on its own schedule (src/lib/worker/backup/). Each
-- account, each item and each image becomes one age-encrypted object in a
-- Backblaze B2 bucket, and only what changed since the last run is copied
-- again. This migration gives that job what it reads and what it remembers:
--
--   * tuckaway_backup, a read-only role that reads every account, one account
--     per statement. It has no login until the deployer sets a password by
--     hand (README, "Backups").
--   * The schema `backup`, whose functions only that role can run: the
--     account list (ids and times only), each account's sign-in rows, its
--     stored files, and the fingerprints that tell a changed object from an
--     unchanged one, so rows leave the database only when they changed.
--   * private.backup_objects, the job's bookkeeping: for each object, its
--     opaque name, the fingerprint it was made from, the hash and size of
--     what was stored, and B2's id for that version. Hashes, names, ids,
--     sizes and times only: no content (rule 8).
--   * Three service-role functions for that bookkeeping and for counting
--     what the job reads into the egress estimate, each tied to one account
--     (rule 2), called only through src/lib/worker/queue.ts.
--
-- Roles belong to the whole cluster, so the role's statements can run again
-- over a role a deployer already made by hand.

-- ---------------------------------------------------------------------------
-- The role
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'tuckaway_backup') then
    create role tuckaway_backup nologin nosuperuser nocreatedb nocreaterole noreplication noinherit bypassrls connection limit 2;
  end if;
end
$$;

-- Whatever was done by hand, these hold. LOGIN and the password are left
-- alone: the deployer sets them. BYPASSRLS because every public table has
-- row-level security: without it a copy would quietly read no rows, so the
-- job also turns row_security off in each transaction, which makes a role
-- without BYPASSRLS fail with an error instead (threat 141). Only a
-- superuser may name SUPERUSER or REPLICATION in ALTER ROLE, and postgres
-- is not one, so a role made by hand with either stops the migration here.
alter role tuckaway_backup nocreatedb nocreaterole bypassrls noinherit connection limit 2;
do $$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'tuckaway_backup' and (rolsuper or rolreplication)) then
    raise exception 'tuckaway_backup is a superuser or a replication role: drop it, and push this migration again';
  end if;
end
$$;
alter role tuckaway_backup set default_transaction_read_only = on;
alter role tuckaway_backup set statement_timeout = '120s';
alter role tuckaway_backup set idle_in_transaction_session_timeout = '30s';

-- Read access to what a restore needs, and nothing else: no write anywhere,
-- nothing in auth, private, storage or vault, no role membership (not
-- pg_read_all_data, which reaches sessions, refresh tokens and vault).
grant usage on schema public to tuckaway_backup;
grant select on all tables in schema public to tuckaway_backup;
alter default privileges for role postgres in schema public grant select on tables to tuckaway_backup;
grant usage on schema supabase_migrations to tuckaway_backup;
grant select on supabase_migrations.schema_migrations to tuckaway_backup;

-- ---------------------------------------------------------------------------
-- private.backup_objects: what is in the bucket, account by account
--
-- One row per object: the account object (kind 'account', no item), and one
-- for each item's rows and each image's file. No foreign key to the account
-- on purpose (decision 156, threat 248): the rows must outlive a deleted
-- account until the next run has hidden its names in the bucket, which is
-- what starts B2's 30-day removal. That run forgets them. Like
-- private.sign_in_emails (decision 138) it is kept after an account's
-- deletion, for at most a day; tests/db/delete-account.test.ts lists it.
--
-- Nobody reaches it directly: row-level security with no policy, and no
-- privilege. The job reads and writes it through the functions below.
-- ---------------------------------------------------------------------------
create table private.backup_objects (
  user_id        uuid not null,
  kind           text not null constraint backup_objects_kind check (kind in ('account', 'item', 'file')),
  item_id        uuid,
  -- o/ and base32 of a SHA-256: opaque, and the same for the same object.
  name           text primary key constraint backup_objects_name check (name ~ '^o/[a-z2-7]{52}$'),
  -- SHA-256 of the rows or file details the stored copy was made from.
  fingerprint    bytea not null constraint backup_objects_fingerprint check (octet_length(fingerprint) = 32),
  -- SHA-256 of the stored copy itself, as uploaded (encrypted).
  content_sha256 bytea not null constraint backup_objects_content_sha256 check (octet_length(content_sha256) = 32),
  -- B2's fileId for the version uploaded. Postgres takes at most 255 as a
  -- regular expression's count, so the length is checked on its own.
  version_id     text not null constraint backup_objects_version_id check (octet_length(version_id) between 1 and 1024 and version_id ~ '^[\x21-\x7e]+$'),
  size           bigint not null constraint backup_objects_size check (size >= 0),
  written_at     timestamptz not null default now(),
  -- On the account row only: when a run last finished the whole account.
  checked_at     timestamptz,
  constraint backup_objects_item_kind check ((kind = 'account') = (item_id is null)),
  constraint backup_objects_checked_account check (kind = 'account' or checked_at is null)
);

create unique index backup_objects_one_per_object on private.backup_objects (user_id, kind, item_id) nulls not distinct;

alter table private.backup_objects enable row level security;
revoke all on table private.backup_objects from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The schema the backup role reads through
--
-- Not exposed by the Data API, which serves public and graphql_public only.
-- Nobody but tuckaway_backup can use it or run its functions. The role has
-- no access to auth: postgres holds USAGE on it without the right to pass it
-- on, so the functions that read it run with their owner's rights, one
-- account per call, except backup.accounts(), which returns ids and times.
-- ---------------------------------------------------------------------------
create schema if not exists backup;
revoke all on schema backup from public;
grant usage on schema backup to tuckaway_backup;

-- Every live account with when a run last finished it, oldest first, and
-- then every account that is gone but still has objects in the bucket
-- (departed), whose names the next run hides. Ids and times only. The one
-- call of the job not tied to one account.
create function backup.accounts()
returns table (user_id uuid, departed boolean, checked_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select a.user_id, a.departed, a.checked_at
    from (
      select u.id as user_id, false as departed, b.checked_at
        from auth.users u
        left join private.backup_objects b on b.user_id = u.id and b.kind = 'account'
      union all
      select o.user_id, true, null::timestamptz
        from private.backup_objects o
       where not exists (select 1 from auth.users u where u.id = o.user_id)
       group by o.user_id
    ) a
   order by a.departed desc, a.checked_at nulls first, a.user_id
$$;

-- One account's sign-in row, with every one-time-token column written as ''
-- (decision 157): a restore must not bring back a code or a link that
-- worked. Generated columns are left out by the job, which reads columns
-- from the catalog.
create function backup.auth_user(p_user_id uuid)
returns setof auth.users
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  r auth.users;
begin
  for r in select * from auth.users u where u.id = p_user_id loop
    r.confirmation_token := '';
    r.recovery_token := '';
    r.email_change_token_new := '';
    r.email_change_token_current := '';
    r.phone_change_token := '';
    r.reauthentication_token := '';
    return next r;
  end loop;
end
$$;

create function backup.auth_identities(p_user_id uuid)
returns setof auth.identities
language sql
stable
security definer
set search_path = ''
as $$
  select i.* from auth.identities i where i.user_id = p_user_id order by i.id
$$;

-- Verified authenticator-app factors only (decision 157, the owner's answer to
-- question 161 on 18 December 2026): without them a restore would quietly
-- turn off the second step at sign-in. A factor still being set up is not kept.
create function backup.auth_factors(p_user_id uuid)
returns setof auth.mfa_factors
language sql
stable
security definer
set search_path = ''
as $$
  select f.* from auth.mfa_factors f where f.user_id = p_user_id and f.status = 'verified' order by f.id
$$;

-- One account's stored pictures: each image item's file in the items bucket,
-- its size, and a fingerprint of storage's own record of it (name, size,
-- eTag, when it was written, its id), so a file replaced at the same path,
-- as by the clean-up (USE-58), is copied again. Only files in the account's
-- own folder.
create function backup.files(p_user_id uuid)
returns table (item_id uuid, path text, size bigint, fingerprint bytea)
language sql
stable
security definer
set search_path = ''
set timezone = 'UTC'
set datestyle = 'ISO, YMD'
as $$
  select i.id, o.name, private.object_bytes(o.metadata),
         pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.concat_ws(chr(10),
           o.name,
           coalesce(o.metadata ->> 'size', ''),
           coalesce(o.metadata ->> 'eTag', ''),
           coalesce(o.updated_at::text, ''),
           o.id::text), 'UTF8'))
    from public.items i
    join storage.objects o on o.bucket_id = 'items' and o.name = i.file_path
   where i.user_id = p_user_id
     and i.kind = 'image'
     and pg_catalog.starts_with(o.name, p_user_id::text || '/')
   order by i.id
$$;

-- The fingerprint of each of one account's items: a SHA-256 of the item's
-- rows in the five item tables, as text, labelled by table. The caller's
-- rights: the role reads these tables itself. The settings are fixed here so
-- that the text of a row is the same whatever the session's.
create function backup.item_fingerprints(p_user_id uuid)
returns table (item_id uuid, fingerprint bytea)
language sql
stable
security invoker
set search_path = ''
set timezone = 'UTC'
set datestyle = 'ISO, YMD'
set intervalstyle = 'postgres'
set bytea_output = 'hex'
set extra_float_digits = '1'
as $$
  with
    c as (select t.item_id, pg_catalog.string_agg(t::text, chr(10) order by t::text) as rows
            from public.item_content t where t.user_id = p_user_id group by t.item_id),
    e as (select t.item_id, pg_catalog.string_agg(t::text, chr(10) order by t::text) as rows
            from public.item_embeddings t where t.user_id = p_user_id group by t.item_id),
    j as (select t.item_id, pg_catalog.string_agg(t::text, chr(10) order by t::text) as rows
            from public.jobs t where t.user_id = p_user_id group by t.item_id),
    k as (select t.item_id, pg_catalog.string_agg(t::text, chr(10) order by t::text) as rows
            from public.image_cleanups t where t.user_id = p_user_id group by t.item_id)
  select i.id,
         pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.concat_ws(chr(10),
           'items', i::text,
           'item_content', c.rows,
           'item_embeddings', e.rows,
           'jobs', j.rows,
           'image_cleanups', k.rows), 'UTF8'))
    from public.items i
    left join c on c.item_id = i.id
    left join e on e.item_id = i.id
    left join j on j.item_id = i.id
    left join k on k.item_id = i.id
   where i.user_id = p_user_id
   order by i.id
$$;

-- The fingerprint of one account's object: its sign-in rows as the job
-- stores them (tokens blanked) and its rows in the seven account tables.
-- Owner's rights, because it reads auth. Null when there is no such account.
create function backup.account_fingerprint(p_user_id uuid)
returns bytea
language sql
stable
security definer
set search_path = ''
set timezone = 'UTC'
set datestyle = 'ISO, YMD'
set intervalstyle = 'postgres'
set bytea_output = 'hex'
set extra_float_digits = '1'
as $$
  select pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.concat_ws(chr(10),
           'auth.users', (select pg_catalog.string_agg(t::text, chr(10) order by t::text) from backup.auth_user(p_user_id) t),
           'auth.identities', (select pg_catalog.string_agg(t::text, chr(10) order by t::text) from backup.auth_identities(p_user_id) t),
           'auth.mfa_factors', (select pg_catalog.string_agg(t::text, chr(10) order by t::text) from backup.auth_factors(p_user_id) t),
           'account_keys', (select pg_catalog.string_agg(t::text, chr(10) order by t::text) from public.account_keys t where t.user_id = p_user_id),
           'capture_tokens', (select pg_catalog.string_agg(t::text, chr(10) order by t::text) from public.capture_tokens t where t.user_id = p_user_id),
           'imports', (select pg_catalog.string_agg(t::text, chr(10) order by t::text) from public.imports t where t.user_id = p_user_id),
           'item_deletions', (select pg_catalog.string_agg(t::text, chr(10) order by t::text) from public.item_deletions t where t.user_id = p_user_id),
           'queue_served', (select pg_catalog.string_agg(t::text, chr(10) order by t::text) from public.queue_served t where t.user_id = p_user_id),
           'usage', (select pg_catalog.string_agg(t::text, chr(10) order by t::text) from public.usage t where t.user_id = p_user_id),
           'user_settings', (select pg_catalog.string_agg(t::text, chr(10) order by t::text) from public.user_settings t where t.user_id = p_user_id)
         ), 'UTF8'))
   where exists (select 1 from auth.users u where u.id = p_user_id)
$$;

revoke all on all functions in schema backup from public, anon, authenticated, service_role;
grant execute on all functions in schema backup to tuckaway_backup;

-- ---------------------------------------------------------------------------
-- The job's bookkeeping, for the service role, one account per call
-- ---------------------------------------------------------------------------

-- One page of an account's rows, by name. Hashes as hex text.
create function public.backup_objects_of(p_user_id uuid, p_after text, p_limit integer)
returns table (kind text, item_id uuid, name text, fingerprint text, content_sha256 text, version_id text, size bigint, checked_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_user_id is null then
    raise exception 'backup_objects_of needs an account' using errcode = '42501';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 1000 then
    raise exception 'limit must be from 1 to 1000' using errcode = '22023';
  end if;
  return query
    select b.kind, b.item_id, b.name, pg_catalog.encode(b.fingerprint, 'hex'), pg_catalog.encode(b.content_sha256, 'hex'),
           b.version_id, b.size, b.checked_at
      from private.backup_objects b
     where b.user_id = p_user_id
       and (p_after is null or b.name > p_after)
     order by b.name
     limit p_limit;
end
$$;
revoke all on function public.backup_objects_of(uuid, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.backup_objects_of(uuid, text, integer) to service_role;

-- Records what a run stored for one account (p_put: an array of
-- {kind, item_id, name, fingerprint, content_sha256, version_id, size}, the
-- hashes as 64 hex characters), forgets the names it hid (p_forget), and,
-- with p_checked, marks the whole account finished now. It writes only
-- p_user_id's rows: a name another account holds is refused, and p_forget
-- names of another account match nothing. A new name for the same object
-- (another age key) replaces the old row; the job hides the old name first.
create function public.backup_record(p_user_id uuid, p_put jsonb, p_forget text[], p_checked boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entry   jsonb;
  v_kind    text;
  v_item    uuid;
  v_name    text;
  v_size    bigint;
begin
  if p_user_id is null then
    raise exception 'backup_record needs an account' using errcode = '42501';
  end if;
  if p_put is null or pg_catalog.jsonb_typeof(p_put) <> 'array' or pg_catalog.jsonb_array_length(p_put) > 1000
     or p_forget is null or pg_catalog.cardinality(p_forget) > 1000 or p_checked is null then
    raise exception 'backup_record: invalid arguments' using errcode = '22023';
  end if;

  delete from private.backup_objects b where b.user_id = p_user_id and b.name = any (p_forget);

  for v_entry in select e.value from pg_catalog.jsonb_array_elements(p_put) e loop
    if pg_catalog.jsonb_typeof(v_entry) <> 'object'
       or coalesce(v_entry ->> 'kind', '') not in ('account', 'item', 'file')
       or coalesce(v_entry ->> 'name', '') !~ '^o/[a-z2-7]{52}$'
       or coalesce(v_entry ->> 'fingerprint', '') !~ '^[0-9a-f]{64}$'
       or coalesce(v_entry ->> 'content_sha256', '') !~ '^[0-9a-f]{64}$'
       or coalesce(v_entry ->> 'version_id', '') !~ '^[\x21-\x7e]+$'
       or pg_catalog.octet_length(v_entry ->> 'version_id') > 1024
       or coalesce(v_entry ->> 'size', '') !~ '^[0-9]{1,15}$'
       or ((v_entry ->> 'kind') = 'account') <> (pg_catalog.jsonb_typeof(v_entry -> 'item_id') is distinct from 'string')
       or (pg_catalog.jsonb_typeof(v_entry -> 'item_id') = 'string'
           and (v_entry ->> 'item_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
      raise exception 'backup_record: an entry is not in its fixed form' using errcode = '22023';
    end if;
    v_kind := v_entry ->> 'kind';
    v_name := v_entry ->> 'name';
    v_item := case when v_kind = 'account' then null else (v_entry ->> 'item_id')::uuid end;
    v_size := (v_entry ->> 'size')::bigint;

    if exists (select 1 from private.backup_objects b where b.name = v_name and b.user_id <> p_user_id) then
      raise exception 'backup_record: that name belongs to another account' using errcode = '42501';
    end if;

    delete from private.backup_objects b
     where b.user_id = p_user_id and b.kind = v_kind and b.item_id is not distinct from v_item and b.name <> v_name;

    insert into private.backup_objects as b (user_id, kind, item_id, name, fingerprint, content_sha256, version_id, size, written_at)
    values (p_user_id, v_kind, v_item, v_name, pg_catalog.decode(v_entry ->> 'fingerprint', 'hex'),
            pg_catalog.decode(v_entry ->> 'content_sha256', 'hex'), v_entry ->> 'version_id', v_size, pg_catalog.now())
    on conflict (name) do update set
      kind           = excluded.kind,
      item_id        = excluded.item_id,
      fingerprint    = excluded.fingerprint,
      content_sha256 = excluded.content_sha256,
      version_id     = excluded.version_id,
      size           = excluded.size,
      written_at     = excluded.written_at
     where b.user_id = p_user_id;
  end loop;

  if p_checked then
    update private.backup_objects b set checked_at = pg_catalog.now()
     where b.user_id = p_user_id and b.kind = 'account';
  end if;
end
$$;
revoke all on function public.backup_record(uuid, jsonb, text[], boolean) from public, anon, authenticated, service_role;
grant execute on function public.backup_record(uuid, jsonb, text[], boolean) to service_role;

-- What the job read from Supabase for one account (rows and files) goes
-- into the egress estimate (USE-108), never into the person's image
-- allowance (USE-166). Answers the cycle's estimate so far, before the
-- share for everything else is added: pictures served by the image route
-- plus every counted read. The job lets image copies wait at 90% of the
-- free egress (threat 143). 0 bytes counts nothing and only answers.
create function public.count_backup_read(p_user_id uuid, p_bytes bigint)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cycle   date;
  v_served  numeric;
  v_counted numeric;
begin
  if p_user_id is null then
    raise exception 'count_backup_read needs an account' using errcode = '42501';
  end if;
  if p_bytes is null or p_bytes < 0 or p_bytes > 10000000000 then
    raise exception 'bytes must be from 0 to 10000000000' using errcode = '22023';
  end if;

  perform private.capacity_add_counted(p_bytes, null);

  v_cycle := private.capacity_count_start((pg_catalog.now() at time zone 'utc')::date);
  if v_cycle is null then
    raise exception 'count_backup_read: no capacity row' using errcode = 'P0002';
  end if;
  select coalesce(pg_catalog.sum(r.month_units), 0)::numeric * 262144 into v_served
    from private.request_counts r
   where r.kind = 'image' and r.month_start >= v_cycle;
  select case when c.counted_cycle_start >= v_cycle then c.counted_cycle_bytes else 0 end::numeric into v_counted
    from private.capacity c where c.id;
  return least(v_served + coalesce(v_counted, 0), 9000000000000000000)::bigint;
end
$$;
revoke all on function public.count_backup_read(uuid, bigint) from public, anon, authenticated, service_role;
grant execute on function public.count_backup_read(uuid, bigint) to service_role;
