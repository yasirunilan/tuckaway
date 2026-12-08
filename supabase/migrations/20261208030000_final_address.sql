-- USE-57: a saved link remembers the page it finally landed on after redirects.
--
--   * items.final_url: the address the safe fetcher reached when it last read
--     the link, kept only when it differs from the saved address. It is a
--     fact the fetcher found, not AI output, so it sits beside source_url and
--     not in item_content.
--   * Only complete_enrich_job writes it, from the worker's p_final_url, in
--     the same transaction, under the same item-then-job locks and lock-token
--     check as the description. Signed-in users cannot write it: their
--     column-level insert and update grants on items do not name it. They
--     read it through the table-wide select grant and row-level security, as
--     every other column of their own items.
--   * items.search_text: the words of the final address join those of the
--     saved address at weight D, so search_items reports a match in either as
--     the reason `link`. Neither address is embedded or sent to the model.
--
-- The check below is the database's half of one rule. The worker applies the
-- same rule before it hands a value over (`fitsFinalUrlColumn` in
-- src/lib/items/url.ts), and stores null when a value breaks it, so this
-- check never fails a job; tests/db/final-address.test.ts holds the two
-- equal. The URL parser's printed form is ASCII, so the pattern allows the
-- printable ASCII characters and nothing else: no space, control character
-- or letter outside ASCII.
--
-- No backfill, decided on 8 December 2026: links saved before USE-57 are not
-- read again to fill in a final address; each gets one the next time it is
-- read ("Try again" or "Analyze this").
--
-- Rollback: drop the new complete_enrich_job and recreate the 15-argument
-- one from 20261205090000_job_queue.sql with its revoke and grant; set
-- items.search_text back to the expression in 20261205170000_search.sql;
-- then drop the constraint items_final_url_shape and the column final_url.

alter table public.items
  add column final_url text,
  add constraint items_final_url_shape check (
    final_url is null or (
      kind = 'link'
      and char_length(final_url) <= 2048
      and final_url ~ '^https?://[!-~]+$'
    )
  );

-- The note (A), and the words of both addresses (D), each cut into its runs
-- of letters and digits as in 20261205170000_search.sql. The table is
-- rewritten under a lock, which is fine at this size (ARCHITECTURE section 4).
alter table public.items alter column search_text set expression as (
  setweight(to_tsvector('english', coalesce(user_note, '')), 'A')
  || setweight(
       to_tsvector(
         'english',
         regexp_replace(
           regexp_replace(coalesce(source_url, ''), '^https?://(www\.)?', '', 'i'),
           '[^a-zA-Z0-9]+', ' ', 'g'
         )
         || ' ' ||
         regexp_replace(
           regexp_replace(coalesce(final_url, ''), '^https?://(www\.)?', '', 'i'),
           '[^a-zA-Z0-9]+', ' ', 'g'
         )
       ),
       'D'
     )
);

-- ---------------------------------------------------------------------------
-- complete_enrich_job, with the final address as its last argument
--
-- The body is that of 20261205090000_job_queue.sql; only the update of the
-- item changes. The final address is written when the description is: when
-- the worker stores content and the item is not marked "don't analyze" at
-- commit. So "don't analyze" switched on mid-fetch, and a job finished
-- without AI, leave final_url as it was. A read that lands on the saved
-- address passes null, which clears an older value.
--
-- p_final_url defaults to null so a worker deployed before this migration's
-- code still completes its jobs; such a call clears the value, as a read
-- before USE-57 did. The old 15-argument function is dropped, so exactly one
-- complete_enrich_job remains.
-- ---------------------------------------------------------------------------
drop function public.complete_enrich_job(uuid, uuid, uuid, boolean, text, text, text, text[], text, text, double precision[], text, bigint, bigint, bigint);

create function public.complete_enrich_job(
  p_job_id           uuid,
  p_user_id          uuid,
  p_lock_token       uuid,
  p_store_content    boolean,
  p_title            text,
  p_summary          text,
  p_item_type        text,
  p_tags             text[],
  p_extracted_text   text,
  p_model            text,
  p_embedding        double precision[],
  p_embedding_model  text,
  p_ai_input_tokens  bigint,
  p_ai_output_tokens bigint,
  p_embedding_tokens bigint,
  p_final_url        text default null
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_item_id uuid;
  v_job     public.jobs%rowtype;
  v_skip_ai boolean;
begin
  -- A job's item never changes, so it can be read before any lock is taken.
  select j.item_id into v_item_id
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id;
  if not found then
    return false;
  end if;

  -- The item is locked before the job, the same order in which deleting an
  -- item reaches its jobs, so the two cannot deadlock. The lock also makes a
  -- concurrent change to skip_ai wait until this transaction ends, so the
  -- value read here is the value at commit.
  select i.skip_ai into v_skip_ai
    from public.items i
   where i.id = v_item_id and i.user_id = p_user_id
     for update;
  if not found then
    return false;
  end if;

  select * into v_job
    from public.jobs j
   where j.id = p_job_id and j.user_id = p_user_id
     for update;

  if not found
     or v_job.status <> 'running'
     or v_job.kind <> 'enrich'
     or v_job.lock_token is distinct from p_lock_token then
    return false;
  end if;

  if coalesce(p_store_content, false) and not v_skip_ai then
    insert into public.item_content (item_id, user_id, title, summary, item_type, tags, extracted_text, model)
    values (v_job.item_id, v_job.user_id, p_title, p_summary, p_item_type, coalesce(p_tags, '{}'), p_extracted_text, p_model)
    on conflict (item_id) do update
      set title = excluded.title,
          summary = excluded.summary,
          item_type = excluded.item_type,
          tags = excluded.tags,
          extracted_text = excluded.extracted_text,
          model = excluded.model
      where public.item_content.user_id = excluded.user_id;
  end if;

  if p_embedding is not null and not v_skip_ai then
    insert into public.item_embeddings (item_id, user_id, model, dimensions, embedding)
    values (v_job.item_id, v_job.user_id, p_embedding_model, pg_catalog.cardinality(p_embedding), p_embedding::extensions.vector)
    on conflict (item_id, model) do update
      set dimensions = excluded.dimensions,
          embedding = excluded.embedding
      where public.item_embeddings.user_id = excluded.user_id;
  end if;

  update public.items i
     set status = 'ready',
         final_url = case
                       when coalesce(p_store_content, false) and not v_skip_ai then p_final_url
                       else i.final_url
                     end
   where i.id = v_job.item_id and i.user_id = v_job.user_id;

  perform private.add_ai_usage(v_job.user_id, p_ai_input_tokens, p_ai_output_tokens, p_embedding_tokens);

  update public.jobs j
     set status = 'done', locked_at = null, lock_token = null, last_error = null
   where j.id = v_job.id and j.user_id = v_job.user_id;

  return true;
end;
$$;

-- The explicit revoke from public is required: a new function can be run by
-- every role until it is taken away.
revoke execute on function public.complete_enrich_job(uuid, uuid, uuid, boolean, text, text, text, text[], text, text, double precision[], text, bigint, bigint, bigint, text)
  from public, anon, authenticated;
grant execute on function public.complete_enrich_job(uuid, uuid, uuid, boolean, text, text, text, text[], text, text, double precision[], text, bigint, bigint, bigint, text)
  to service_role;
