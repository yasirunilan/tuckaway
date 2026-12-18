-- Sign-in email records go 40 days after the email, on schedule (USE-99,
-- threat 231).
--
-- private.sign_in_emails (20261216180000_sign_in_emails.sql) keeps one row
-- per sign-in email for 40 days. Until now only count_sign_in_email removed
-- the older rows, at most 100 at a time, when another email was sent, so a
-- quiet spell left them longer. The privacy policy says the record is
-- deleted 40 days after the email was sent, so the scheduled run now
-- removes them too.
--
-- It is folded into check_capacity, the scheduled run's one call tied to no
-- account (USE-108, the owner's reading of CLAUDE.md rule 2 of 16 December
-- 2026), so the service key makes no new call and the app does not change.
-- The answer, the arguments, the grants and everything else the function
-- does are copied unchanged from 20261216170000_capacity.sql; only the first
-- block is new.
--
--   * bounded: at most 1,000 rows a run, oldest first through the sent_at
--     index. Every sign-in email adds one row, and the mail provider's free
--     plan sends at most 3,000 a month, so 96 runs a day clear any backlog
--     within a run or two.
--   * never blocks sign-in: it skips any row another transaction holds, and
--     the sign-in service's trigger only inserts new rows and skips the old
--     rows it finds locked, so neither ever waits for the other. It runs
--     before the capacity row is locked, so it adds nothing to that lock.
--   * never stops the check: an error in it is swallowed in its own block,
--     and the capacity check goes on. The trigger still removes old rows
--     with each email.
--
-- Nothing in the app changes, so merge first, then push from main (README,
-- upgrade note "USE-99").

create or replace function public.check_capacity(
  p_share integer,
  p_db_limit bigint,
  p_storage_limit bigint,
  p_egress_limit bigint,
  p_other_percent integer
)
returns table (db_percent integer, storage_percent integer, egress_percent integer, closed boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cycle     date;
  v_db        bigint;
  v_storage   bigint;
  v_served    numeric;
  v_counted   numeric;
  v_egress    bigint;
  v_over      text;
  v_closed    boolean;
begin
  if p_share is null or p_share < 50 or p_share > 95
     or p_db_limit is null or p_db_limit < 1
     or p_storage_limit is null or p_storage_limit < 1
     or p_egress_limit is null or p_egress_limit < 1
     or p_other_percent is null or p_other_percent < 0 or p_other_percent > 100 then
    raise exception 'check_capacity: invalid arguments' using errcode = '22023';
  end if;

  -- USE-99: sign-in email records older than 40 days.
  begin
    delete from private.sign_in_emails
     where ctid in (select e.ctid
                      from private.sign_in_emails e
                     where e.sent_at < pg_catalog.now() - interval '40 days'
                     order by e.sent_at
                     limit 1000
                       for update skip locked);
  exception when others then
    null;
  end;

  v_cycle := private.capacity_count_start((pg_catalog.now() at time zone 'utc')::date);
  if v_cycle is null then
    raise exception 'check_capacity: no capacity row' using errcode = 'P0002';
  end if;

  select coalesce(pg_catalog.sum(pg_catalog.pg_database_size(d.oid)), 0)::bigint into v_db
    from pg_catalog.pg_database d
   where pg_catalog.has_database_privilege(d.oid, 'CONNECT');

  select coalesce(pg_catalog.sum(private.object_bytes(o.metadata)), 0)::bigint into v_storage
    from storage.objects o;

  select coalesce(pg_catalog.sum(r.month_units), 0)::numeric * 262144 into v_served
    from private.request_counts r
   where r.kind = 'image' and r.month_start >= v_cycle;

  select case when c.counted_cycle_start >= v_cycle then c.counted_cycle_bytes else 0 end::numeric into v_counted
    from private.capacity c where c.id for update;

  v_egress := least(pg_catalog.ceil((v_served + coalesce(v_counted, 0)) * (100 + p_other_percent) / 100), 9000000000000000000)::bigint;

  if v_db::numeric * 100 >= p_share::numeric * p_db_limit then
    v_over := 'database';
  elsif v_storage::numeric * 100 >= p_share::numeric * p_storage_limit then
    v_over := 'storage';
  elsif v_egress::numeric * 100 >= p_share::numeric * p_egress_limit then
    v_over := 'egress';
  end if;

  update private.capacity c set
    checked_at    = pg_catalog.now(),
    db_bytes      = v_db,
    storage_bytes = v_storage,
    egress_bytes  = v_egress,
    closed_at     = coalesce(c.closed_at, case when v_over is null then null else pg_catalog.now() end),
    closed_for    = coalesce(c.closed_for, v_over)
   where c.id
  returning c.closed_at is not null into v_closed;

  db_percent      := least(pg_catalog.floor(v_db::numeric * 100 / p_db_limit), 2147483647)::integer;
  storage_percent := least(pg_catalog.floor(v_storage::numeric * 100 / p_storage_limit), 2147483647)::integer;
  egress_percent  := least(pg_catalog.floor(v_egress::numeric * 100 / p_egress_limit), 2147483647)::integer;
  closed          := v_closed;
  return next;
end
$$;

-- create or replace keeps the grants; stated again so this file alone shows them.
revoke all on function public.check_capacity(integer, bigint, bigint, bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.check_capacity(integer, bigint, bigint, bigint, integer) to service_role;
