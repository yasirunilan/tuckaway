-- The removals of old sign-in email records keep to their limits, whatever
-- the plan (USE-203).
--
-- Both removals of private.sign_in_emails rows older than 40 days, the
-- scheduled run's in check_capacity (at most 1,000 a run,
-- 20261218100000_sign_in_emails_sweep.sql) and the trigger's with each email
-- (at most 100, 20261216180000_sign_in_emails.sql), chose their rows with
--
--   where ctid in (select ... limit n for update skip locked)
--
-- Postgres may plan that as a nested loop that runs the subquery again for
-- each row of the table, with nothing kept between runs. Each run locks its
-- rows again and skips the ones this statement has already deleted, so its
-- limit reaches further every time, and one statement removed every old
-- row. tests/db/sign-in-emails.test.ts found it in full test runs: one run
-- removed all 1,001 old rows where it may remove 1,000. Postgres chooses
-- that plan when the table is small and its last vacuum saw one row, and
-- keeps it for the session, so a later run in the same session on a large
-- backlog removed all of it, with work that grew with the square of the
-- backlog.
--
-- Now each chooses its rows once, as an array: a subquery that refers to
-- nothing outside it is run once, before any row is deleted, whatever the
-- plan. Each still takes rows older than 40 days that no other transaction
-- holds, the scheduled run's oldest first, and skips held rows without
-- waiting, so neither ever waits for the other. Both functions are copied
-- unchanged from those files but for that one statement, and keep their
-- arguments, answers, owners, grants and the trigger.
--
-- Nothing in the app changes, so merge first, then push from main (README,
-- upgrade note "USE-203").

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

  -- USE-99: sign-in email records older than 40 days. USE-203: the rows
  -- are chosen once, in an array, so no plan can choose more than 1,000.
  begin
    delete from private.sign_in_emails
     where ctid = any (array(select e.ctid
                               from private.sign_in_emails e
                              where e.sent_at < pg_catalog.now() - interval '40 days'
                              order by e.sent_at
                              limit 1000
                                for update skip locked));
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

create or replace function private.count_sign_in_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    insert into private.sign_in_emails (user_id, sent_at, kind, new_account)
    values (
      new.id,
      pg_catalog.now(),
      case
        when new.recovery_sent_at is not null and new.recovery_sent_at is distinct from old.recovery_sent_at then 'code'
        when new.email_change_sent_at is not null and new.email_change_sent_at is distinct from old.email_change_sent_at then 'email_change'
        else 'reauthentication'
      end,
      old.last_sign_in_at is null
    );

    -- USE-203: the rows are chosen once, in an array, so no plan can
    -- choose more than 100.
    delete from private.sign_in_emails
     where ctid = any (array(select e.ctid
                               from private.sign_in_emails e
                              where e.sent_at < pg_catalog.now() - interval '40 days'
                              limit 100
                                for update skip locked));
  exception when others then
    null;
  end;
  return null;
end
$$;
-- create or replace keeps the owner, the grants and the trigger; stated again so this file alone shows them.
revoke all on function private.count_sign_in_email() from public, anon, authenticated, service_role;
