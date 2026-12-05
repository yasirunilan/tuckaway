-- Search (USE-20).
--
--   * a word inside a saved link becomes searchable
--   * usage counts the search queries that were sent to an embedding model
--   * search_items: keyword and meaning search over the caller's own items
--   * record_search_embedding: adds to the caller's own usage row
--
-- These are the first two functions a signed-in user can call through the
-- API. Neither takes a user or an item as a parameter: the user is always
-- auth.uid(). tests/db/catalog.test.ts holds the exact list of API-exposed
-- functions and fails when one is added without being reviewed there.

-- ---------------------------------------------------------------------------
-- items.search_text: the note (weight A) and the words of the link (weight D)
--
-- The text-search parser reads an address as one host token and one path
-- token, so "pricing" did not match https://example.com/blog/pricing-guide.
-- The address is now cut into its letter and digit runs first. Stored
-- addresses are in the form the URL parser prints, which is ASCII.
-- The weights tell search_items which of the two matched.
-- ---------------------------------------------------------------------------
alter table public.items alter column search_text set expression as (
  setweight(to_tsvector('english', coalesce(user_note, '')), 'A')
  || setweight(
       to_tsvector(
         'english',
         regexp_replace(
           regexp_replace(coalesce(source_url, ''), '^https?://(www\.)?', '', 'i'),
           '[^a-zA-Z0-9]+', ' ', 'g'
         )
       ),
       'D'
     )
);

-- ---------------------------------------------------------------------------
-- usage.search_embeddings: search queries sent to the embedding model today.
-- Read by the app to stop at the daily cap. Covered by the existing select
-- grant and row policy; signed-in users still cannot write to this table.
-- ---------------------------------------------------------------------------
alter table public.usage add column search_embeddings integer not null default 0;

-- ---------------------------------------------------------------------------
-- search_items
--
-- Runs with the caller's own rights (security invoker), so row-level security
-- applies to every table it reads. Every table reference also filters by
-- auth.uid() itself: either rule alone keeps another user's rows out.
--
-- It never raises on its arguments. An error message that quoted the query
-- would land in the database log, and the query is personal data. So there is
-- no dynamic SQL and no RAISE, the query is cut to 200 characters, a vector
-- that cannot be used is ignored, and the two numbers are clamped.
--
-- Ranking uses ts_rank and cosine distance only. Neither reads statistics
-- over other rows, so another user's data cannot change the caller's order.
-- ---------------------------------------------------------------------------
create function public.search_items(
  p_query           text,
  p_embedding       double precision[],
  p_embedding_model text,
  p_min_similarity  double precision,
  p_limit           integer
)
returns table (
  id         uuid,
  kind       text,
  status     text,
  source_url text,
  user_note  text,
  skip_ai    boolean,
  created_at timestamptz,
  file_path  text,
  title      text,
  matched    text[]
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid     uuid := auth.uid();
  v_limit   integer := least(greatest(coalesce(p_limit, 50), 1), 51);
  -- null means "no meaning match is close enough"
  v_floor   double precision := least(greatest(coalesce(p_min_similarity, 1), 0), 1);
  v_text    text := pg_catalog.left(coalesce(p_query, ''), 200);
  v_quoted  text[];
  v_each    tsquery[];
  v_any     tsquery;
  v_title   tsquery;
  v_about   tsquery;
  v_body    tsquery;
  v_note    tsquery;
  v_link    tsquery;
  v_vector  extensions.vector;
  v_dims    integer := 0;
begin
  if v_uid is null then
    return;
  end if;

  -- The terms: the query's lexemes in the order they were typed, at most 12.
  -- The query is parsed twice, as typed and with ASCII punctuation turned into
  -- spaces, because the parser keeps "example.com/guide" as host and path
  -- tokens while a stored link is indexed by its separate words. Operators
  -- (& | ! :* <->) are plain text to to_tsvector, so a query has none.
  --
  -- Each term becomes a quoted prefix query, 'lexeme':*, with quotes and
  -- backslashes doubled, so "pric" finds "pricing" and "prices".
  select pg_catalog.array_agg(
           '''' || pg_catalog.replace(pg_catalog.replace(t.lexeme, '\', '\\'), '''', '''''') || ''':*'
           order by t.first_at, t.lexeme
         )
    into v_quoted
    from (
      select u.lexeme, pg_catalog.min(p.pos) as first_at
        from pg_catalog.unnest(
               pg_catalog.to_tsvector('pg_catalog.english'::regconfig, v_text)
               || pg_catalog.to_tsvector(
                    'pg_catalog.english'::regconfig,
                    pg_catalog.regexp_replace(v_text, '[!-/:-@\[-`{-~]+', ' ', 'g')
                  )
             ) as u(lexeme, positions, weights),
             pg_catalog.unnest(u.positions) as p(pos)
       group by u.lexeme
       order by first_at, u.lexeme
       limit 12
    ) t;

  if v_quoted is not null then
    v_each  := array(select q.term::tsquery from pg_catalog.unnest(v_quoted) as q(term));
    v_any   := pg_catalog.array_to_string(v_quoted, ' | ')::tsquery;
    -- The same terms, restricted to one weight each: which field matched.
    -- item_content: A title, B summary and tags, C page or image text.
    -- items: A note, D link.
    v_title := pg_catalog.array_to_string(array(select q.term || 'A' from pg_catalog.unnest(v_quoted) as q(term)), ' | ')::tsquery;
    v_about := pg_catalog.array_to_string(array(select q.term || 'B' from pg_catalog.unnest(v_quoted) as q(term)), ' | ')::tsquery;
    v_body  := pg_catalog.array_to_string(array(select q.term || 'C' from pg_catalog.unnest(v_quoted) as q(term)), ' | ')::tsquery;
    v_note  := v_title;
    v_link  := pg_catalog.array_to_string(array(select q.term || 'D' from pg_catalog.unnest(v_quoted) as q(term)), ' | ')::tsquery;
  end if;

  -- The query vector is used only when it can be compared: one dimension,
  -- 1 to 4096 finite numbers that fit the stored type, and a model named.
  if p_embedding is not null
     and p_embedding_model is not null
     and pg_catalog.array_ndims(p_embedding) = 1
     and pg_catalog.cardinality(p_embedding) between 1 and 4096
     and not exists (
       select 1 from pg_catalog.unnest(p_embedding) as x(value)
        where x.value is null or x.value = 'NaN'::double precision or pg_catalog.abs(x.value) > 1e30
     )
  then
    begin
      v_vector := p_embedding::extensions.vector;
      v_dims := pg_catalog.cardinality(p_embedding);
    exception when others then
      -- Not re-raised and not reported: the message would hold the values.
      v_vector := null;
    end;
  end if;

  if v_any is null and v_vector is null then
    return;
  end if;

  return query
  with keyword as (
    -- Items holding more of the terms come first, then the better text rank.
    select c.id,
           c.terms,
           pg_catalog.row_number() over (order by c.terms desc, c.rank desc, c.created_at desc, c.id desc) as place
      from (
        select i.id,
               i.created_at,
               (select pg_catalog.count(*)
                  from pg_catalog.unnest(v_each) as q(term)
                 where i.search_text @@ q.term or coalesce(ic.search_text @@ q.term, false)) as terms,
               pg_catalog.ts_rank(i.search_text, v_any, 1)
                 + coalesce(pg_catalog.ts_rank(ic.search_text, v_any, 1), 0) as rank
          from (
            select i0.id
              from public.items i0
             where i0.user_id = v_uid and i0.search_text @@ v_any
            union
            select c0.item_id
              from public.item_content c0
             where c0.user_id = v_uid and c0.search_text @@ v_any
          ) hit
          join public.items i on i.id = hit.id and i.user_id = v_uid
          left join public.item_content ic on ic.item_id = i.id and ic.user_id = v_uid
         where v_any is not null
      ) c
     order by c.terms desc, c.rank desc, c.created_at desc, c.id desc
     limit 100
  ),
  semantic as (
    -- An exact scan over the caller's vectors of this model and size. The
    -- size filter means the distance operator never sees two lengths.
    select n.item_id as id,
           pg_catalog.row_number() over (order by n.distance, n.item_id) as place
      from (
        select e.item_id,
               e.embedding operator(extensions.<=>) v_vector as distance
          from public.item_embeddings e
         where v_vector is not null
           and e.user_id = v_uid
           and e.model = p_embedding_model
           and e.dimensions = v_dims
         order by 2, 1
         limit 50
      ) n
     -- Similarity is 1 - distance. A NaN distance (a zero vector) fails this.
     where n.distance <= 1 - v_floor
  ),
  merged as (
    -- Reciprocal rank fusion: a place on either list counts, both count more.
    select coalesce(k.id, s.id) as id,
           coalesce(1.0::double precision / (60 + k.place), 0)
             + coalesce(1.0::double precision / (60 + s.place), 0) as score,
           coalesce(k.terms, 0) as terms,
           s.id is not null as by_meaning
      from keyword k
      full join semantic s on s.id = k.id
  ),
  page as (
    select i.id, i.kind, i.status, i.source_url, i.user_note, i.skip_ai, i.created_at, i.file_path,
           i.search_text as own_text,
           ic.title,
           ic.search_text as content_text,
           m.score, m.terms, m.by_meaning
      from merged m
      join public.items i on i.id = m.id and i.user_id = v_uid
      left join public.item_content ic on ic.item_id = i.id and ic.user_id = v_uid
     order by m.score desc, m.terms desc, i.created_at desc, i.id desc
     limit v_limit
  )
  select p.id, p.kind, p.status, p.source_url,
         -- as much of the note as a list row can show
         pg_catalog.left(p.user_note, 1200),
         p.skip_ai, p.created_at, p.file_path, p.title,
         pg_catalog.array_remove(array[
           case when p.content_text @@ v_title then 'title' end,
           case when p.content_text @@ v_about then 'description' end,
           case when p.content_text @@ v_body then 'text' end,
           case when p.own_text @@ v_note then 'note' end,
           case when p.own_text @@ v_link then 'link' end,
           case when p.by_meaning then 'meaning' end
         ], null)
    from page p
   order by p.score desc, p.terms desc, p.created_at desc, p.id desc;
end;
$$;

-- ---------------------------------------------------------------------------
-- record_search_embedding
--
-- Signed-in users have no write privilege on usage, and granting one would
-- let a user reset their own counters. So this runs with its owner's rights
-- (security definer) and is kept narrow: it takes no user, touches only the
-- caller's row for today, only adds, and bounds what one call adds.
--
-- "Today" is the UTC date, worked out from the clock. current_date would
-- follow the session's time zone, which a caller of the database API can set
-- with a request header and so reach the row of the day before or after.
-- The app reads the counter for the same UTC date.
-- ---------------------------------------------------------------------------
create function public.record_search_embedding(p_tokens integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return;
  end if;

  insert into public.usage (user_id, day, search_embeddings, embedding_tokens)
  values (v_uid, (pg_catalog.now() at time zone 'utc')::date, 1, least(greatest(coalesce(p_tokens, 0), 0), 10000))
  on conflict (user_id, day) do update
    set search_embeddings = least(public.usage.search_embeddings::bigint + 1, 2147483647)::integer,
        embedding_tokens = public.usage.embedding_tokens + excluded.embedding_tokens;
end;
$$;

-- The explicit revoke from public is required (see the queue migration).
-- The service role gets neither: search is never run with the service key.
revoke execute on function public.search_items(text, double precision[], text, double precision, integer)
  from public, anon, authenticated, service_role;
revoke execute on function public.record_search_embedding(integer)
  from public, anon, authenticated, service_role;

grant execute on function public.search_items(text, double precision[], text, double precision, integer)
  to authenticated;
grant execute on function public.record_search_embedding(integer)
  to authenticated;
