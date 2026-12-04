-- Tuckaway initial schema.
--
-- Isolation rules (see docs/ARCHITECTURE.md, section 3):
--   * every table carries user_id, including child tables
--   * row-level security is on for every table, deny by default
--   * signed-in users get only the privileges listed here, column by column
--   * the worker uses the service role and always filters by the job's user_id

create extension if not exists vector with schema extensions;

-- Helpers live in a schema the API does not expose.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role;

-- array_to_string is only STABLE, so a generated column cannot call it directly.
-- For text[] it has no hidden inputs, so this IMMUTABLE wrapper is safe.
create function private.tags_to_text(tags text[])
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$ select coalesce(pg_catalog.array_to_string(tags, ' '), '') $$;

create function private.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- items: one row per saved link, image or note
-- ---------------------------------------------------------------------------
create table public.items (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind        text not null check (kind in ('link', 'image', 'note')),
  status      text not null default 'pending' check (status in ('pending', 'ready', 'failed')),
  source_url  text check (source_url ~* '^https?://' and char_length(source_url) <= 2048),
  -- Files must sit under the owner's own folder. Without this check a user
  -- could point an item at another user's file and have the worker read it.
  file_path   text constraint items_file_in_own_folder check (
                split_part(file_path, '/', 1) = user_id::text
                and position('..' in file_path) = 0
                and char_length(file_path) <= 512
              ),
  user_note   text check (char_length(user_note) <= 10000),
  -- true = "don't analyze": never sent to an AI provider
  skip_ai     boolean not null default false,
  search_text tsvector generated always as (
                to_tsvector('english', coalesce(user_note, '') || ' ' || coalesce(source_url, ''))
              ) stored,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  -- lets child tables reference (id, user_id) so their user_id cannot drift
  unique (id, user_id),
  constraint items_kind_has_payload check (
    (kind = 'link' and source_url is not null)
    or (kind = 'image' and file_path is not null)
    or (kind = 'note' and user_note is not null)
  )
);

create index items_user_created_idx on public.items (user_id, created_at desc);
create index items_search_idx on public.items using gin (search_text);

create trigger items_touch_updated_at
  before update on public.items
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- item_content: what enrichment produced. Written only by the worker.
-- ---------------------------------------------------------------------------
create table public.item_content (
  item_id        uuid primary key,
  user_id        uuid not null,
  title          text check (char_length(title) <= 500),
  summary        text check (char_length(summary) <= 4000),
  item_type      text check (char_length(item_type) <= 50),
  tags           text[] not null default '{}' check (cardinality(tags) <= 20),
  extracted_text text check (char_length(extracted_text) <= 200000),
  model          text,
  search_text    tsvector generated always as (
                   setweight(to_tsvector('english', coalesce(title, '')), 'A')
                   || setweight(to_tsvector('english', coalesce(summary, '') || ' ' || private.tags_to_text(tags)), 'B')
                   || setweight(to_tsvector('english', coalesce(extracted_text, '')), 'C')
                 ) stored,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  foreign key (item_id, user_id) references public.items (id, user_id) on delete cascade
);

create index item_content_user_idx on public.item_content (user_id);
create index item_content_search_idx on public.item_content using gin (search_text);

create trigger item_content_touch_updated_at
  before update on public.item_content
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- item_embeddings: one vector per item per embedding model
--
-- The vector column has no fixed size because the embedding model is a
-- setting and models differ in size. Search is always scoped to one user, so
-- an exact scan over that user's vectors is fast. An approximate index can be
-- added per model size when a single user's library gets large.
-- ---------------------------------------------------------------------------
create table public.item_embeddings (
  item_id    uuid not null,
  user_id    uuid not null,
  model      text not null,
  dimensions integer not null,
  embedding  extensions.vector not null,
  created_at timestamptz not null default now(),
  primary key (item_id, model),
  foreign key (item_id, user_id) references public.items (id, user_id) on delete cascade,
  constraint item_embeddings_dimensions_match check (extensions.vector_dims(embedding) = dimensions)
);

create index item_embeddings_user_model_idx on public.item_embeddings (user_id, model);

-- ---------------------------------------------------------------------------
-- capture_tokens: write-only tokens for the iPhone Shortcut and similar.
-- Only the hash is stored. Created and checked by the server.
-- ---------------------------------------------------------------------------
create table public.capture_tokens (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  token_hash   text not null unique,
  label        text not null check (char_length(label) between 1 and 100),
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);

create index capture_tokens_user_idx on public.capture_tokens (user_id);

-- ---------------------------------------------------------------------------
-- jobs: the background queue. Users never touch it.
-- ---------------------------------------------------------------------------
create table public.jobs (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null,
  item_id      uuid not null,
  kind         text not null default 'enrich' check (kind in ('enrich', 'reindex')),
  status       text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts     integer not null default 0,
  max_attempts integer not null default 5,
  run_after    timestamptz not null default now(),
  locked_at    timestamptz,
  last_error   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  foreign key (item_id, user_id) references public.items (id, user_id) on delete cascade
);

create index jobs_ready_idx on public.jobs (run_after) where status = 'queued';
create index jobs_user_idx on public.jobs (user_id);
-- at most one open job of each kind per item, so queueing twice is harmless
create unique index jobs_one_open_per_item_idx on public.jobs (item_id, kind)
  where status in ('queued', 'running');

create trigger jobs_touch_updated_at
  before update on public.jobs
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- usage: per-user daily counters, for quotas now and billing later
-- ---------------------------------------------------------------------------
create table public.usage (
  user_id          uuid not null references auth.users (id) on delete cascade,
  day              date not null default current_date,
  captures         integer not null default 0,
  ai_input_tokens  bigint not null default 0,
  ai_output_tokens bigint not null default 0,
  embedding_tokens bigint not null default 0,
  primary key (user_id, day)
);

-- ---------------------------------------------------------------------------
-- Capture queues work in the same transaction as the insert.
-- ---------------------------------------------------------------------------
create function private.items_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- the client never chooses the status
  new.status := case when new.skip_ai then 'ready' else 'pending' end;
  return new;
end;
$$;

create function private.items_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not new.skip_ai then
    insert into public.jobs (user_id, item_id, kind)
    values (new.user_id, new.id, 'enrich');
  end if;

  insert into public.usage (user_id, day, captures)
  values (new.user_id, current_date, 1)
  on conflict (user_id, day) do update set captures = public.usage.captures + 1;

  return new;
end;
$$;

create trigger items_before_insert
  before insert on public.items
  for each row execute function private.items_before_insert();

create trigger items_after_insert
  after insert on public.items
  for each row execute function private.items_after_insert();

revoke all on all functions in schema private from public, anon, authenticated;
grant execute on function private.tags_to_text(text[]) to service_role;

-- ---------------------------------------------------------------------------
-- Row-level security: on everywhere, one ownership rule
-- ---------------------------------------------------------------------------
alter table public.items           enable row level security;
alter table public.item_content    enable row level security;
alter table public.item_embeddings enable row level security;
alter table public.capture_tokens  enable row level security;
alter table public.jobs            enable row level security;
alter table public.usage           enable row level security;

create policy items_select_own on public.items
  for select to authenticated using ((select auth.uid()) = user_id);
create policy items_insert_own on public.items
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy items_update_own on public.items
  for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy items_delete_own on public.items
  for delete to authenticated using ((select auth.uid()) = user_id);

create policy item_content_select_own on public.item_content
  for select to authenticated using ((select auth.uid()) = user_id);

create policy item_embeddings_select_own on public.item_embeddings
  for select to authenticated using ((select auth.uid()) = user_id);

create policy capture_tokens_select_own on public.capture_tokens
  for select to authenticated using ((select auth.uid()) = user_id);
create policy capture_tokens_update_own on public.capture_tokens
  for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy capture_tokens_delete_own on public.capture_tokens
  for delete to authenticated using ((select auth.uid()) = user_id);

create policy usage_select_own on public.usage
  for select to authenticated using ((select auth.uid()) = user_id);

-- jobs has no policy on purpose: only the service role can reach it.

-- ---------------------------------------------------------------------------
-- Privileges: start from nothing, then grant the minimum
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on functions from public, anon, authenticated;

grant select, delete on public.items to authenticated;
grant insert (id, kind, source_url, file_path, user_note, skip_ai) on public.items to authenticated;
grant update (user_note, skip_ai) on public.items to authenticated;

grant select on public.item_content to authenticated;
grant select on public.item_embeddings to authenticated;

-- the token hash is never readable through the API
grant select (id, user_id, label, created_at, last_used_at, revoked_at) on public.capture_tokens to authenticated;
grant update (label, revoked_at) on public.capture_tokens to authenticated;
grant delete on public.capture_tokens to authenticated;

grant select on public.usage to authenticated;

grant all on all tables in schema public to service_role;

-- ---------------------------------------------------------------------------
-- File storage: one private bucket, each user confined to their own folder
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('items', 'items', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy items_files_select_own on storage.objects
  for select to authenticated
  using (bucket_id = 'items' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy items_files_insert_own on storage.objects
  for insert to authenticated
  with check (bucket_id = 'items' and (storage.foldername(name))[1] = (select auth.uid())::text);

create policy items_files_delete_own on storage.objects
  for delete to authenticated
  using (bucket_id = 'items' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- No update policy: stored files are never overwritten.
