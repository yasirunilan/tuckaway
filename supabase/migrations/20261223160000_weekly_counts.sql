-- USE-109: a few weekly totals for the owner, read in Supabase's SQL Editor
-- with `select * from private.weekly_counts();` (decision 195; threats 24,
-- 66 and 278). Nothing leaves the database, and no service, table, page or
-- role is added:
--
--   * usage.searches, each account's searches each UTC day, the one new
--     count: a number, never the words (threat 66). take_request adds one for
--     each search it lets through, after the account's request count, which
--     is the order the deletion takes them in (decision 171);
--   * private.weekly_counts(), worked out each time from auth.users and
--     usage, for the database owner only: no API role and not the service
--     role may run it. It answers counts only, and none for fewer than 5
--     accounts (threat 278).
--
-- The owner's five answers of 25 December 2026, the recommended option for
-- each (USE-109), each live in one place, so a changed answer is a small edit
-- there:
--   1. whose accounts are counted: `people` in weekly_counts;
--   2. whether an imported item counts as saved: `days` in weekly_counts;
--   3. what counts as a search: take_request, below;
--   4. how the second-week figure is shown: the last `case` of weekly_counts;
--   5. no notice in the app before counting starts: nothing here.
--
-- Push it only after the privacy policy says what is counted (README,
-- upgrade note "USE-109"): searches are counted from the push. No app code
-- changes, so the app before this and this one work in either order.
--
-- Rollback:
--   drop function private.weekly_counts(integer);
--   restore take_request from 20261220120000_review_account.sql;
--   alter table public.usage drop column searches;

-- ---------------------------------------------------------------------------
-- usage.searches: one more count for each account and UTC day
--
-- No grant changes. Signed-in users keep their table-level select, which
-- usage_select_own and the restrictive usage_guard keep to their own rows, and
-- no API role may insert or update.
-- ---------------------------------------------------------------------------
alter table public.usage
  add column searches integer not null default 0
    constraint usage_searches_not_negative check (searches >= 0);

-- ---------------------------------------------------------------------------
-- take_request: as in 20261220120000_review_account.sql, adding a search it
-- lets through to the day's searches
--
-- The account's request count first, then its usage row, the order the
-- deletion takes them in (decision 171). A deletion that comes in waits for
-- this call at its first step, where it makes and locks the account's request
-- counts, the search's among them (decision 199), and this call waits for
-- nothing the deletion holds. A stop of the account takes the same first
-- step, and its lock on the account's row comes after it.
--
-- A direct call with the kind 'search' adds to its own account's searches
-- only, as it spends that account's own request count. The search route
-- counts a search before it reads the request's body, so a search it then
-- refuses for its format or size still counts; only a direct call sends one.
-- ---------------------------------------------------------------------------
create or replace function public.take_request(
  p_kind text,
  p_per_minute integer,
  p_per_day integer,
  out allowed boolean,
  out retry_after_seconds integer
)
returns record
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'take_request needs a signed-in account' using errcode = '42501';
  end if;
  if p_kind = 'review' then
    raise exception 'unknown request kind' using errcode = '22023';
  end if;
  retry_after_seconds := private.count_request(v_user, p_kind, p_per_minute, p_per_day);
  allowed := retry_after_seconds = 0;
  -- USE-109, the owner's answer 3: each search the app runs counts once the
  -- limit lets it through. The app searches as you type, so one search typed
  -- can count more than once; a refused one counts nothing here.
  if allowed and p_kind = 'search' then
    insert into public.usage (user_id, day, searches)
    values (v_user, (pg_catalog.now() at time zone 'utc')::date, 1)
    on conflict (user_id, day) do update set searches = public.usage.searches + 1;
  end if;
end;
$$;

revoke all on function public.take_request(text, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.take_request(text, integer, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- weekly_counts: the owner's weekly totals (decision 195, threat 278)
--
-- One row for each of the last p_weeks complete weeks, 8 unless given and
-- held to 1 to 52, newest first; the current week never shows. A week runs
-- from Monday 00:00 to Sunday 23:59:59 UTC. Each cell is a number, `under 5`
-- or `hidden`, never an id, an address or anything an account saved:
--
--   new_accounts     people made that week;
--   saving_accounts  people who saved at least one item that week;
--   items_saved      the items they saved, shown when 5 or more saved;
--   searches         the searches made, shown when 5 or more people searched;
--   second_week      of the people made two weeks before (the week starting
--                    14 days earlier), how many saved something in their
--                    second week, days 7 to 13 after the day they were made,
--                    which all end by the end of this week.
--
-- Fewer than 5 accounts, zero included, never shows as a number. Totals are
-- worked out each time from the live rows, so a deleted account drops out of
-- past weeks too, and a sign-up first signed in to later joins the week it
-- was made.
--
-- The caller's rights: the SQL Editor's role, its owner, can read all of
-- this already. No role but its owner may run it, so a grant made by mistake
-- would be needed first, and a signed-in person would still see only their
-- own usage rows and none of auth.users or private.
-- ---------------------------------------------------------------------------
create function private.weekly_counts(p_weeks integer default 8)
returns table (
  week_starting date,
  new_accounts text,
  saving_accounts text,
  items_saved text,
  searches text,
  second_week text
)
language sql
stable
security invoker
set search_path = ''
as $$
  with
  weeks as (
    select (pg_catalog.date_trunc('week', pg_catalog.now() at time zone 'utc'))::date - 7 * g.n as week_starting
      from pg_catalog.generate_series(1, least(greatest(coalesce(p_weeks, 8), 1), 52)) as g(n)
  ),
  -- Owner's answer 1 (USE-109): only accounts made on the sign-up page, which
  -- alone writes the terms record (src/lib/auth/sign-up.ts), once signed in
  -- to, and never the review account. That leaves out the owner's own account
  -- and every account made with `pnpm owner:create`. To count every account
  -- but the review account, keep only the last condition.
  people as (
    select u.id, (u.created_at at time zone 'utc')::date as first_day
      from auth.users u
     where u.raw_app_meta_data ? 'tuckaway_terms'
       and u.last_sign_in_at is not null
       and not exists (select 1 from private.review_account r where r.user_id = u.id)
  ),
  -- Owner's answer 2 (USE-109): an imported item doesn't count as saved;
  -- imports are counted apart, in usage.imported. To count them, make
  -- `saved` `d.captures + d.imported`.
  days as (
    select d.user_id, d.day, d.captures as saved, d.searches
      from public.usage d
      join people p on p.id = d.user_id
  ),
  activity as (
    select (pg_catalog.date_trunc('week', d.day::timestamp))::date as week_starting,
           pg_catalog.sum(d.saved) as saved,
           pg_catalog.sum(d.searches) as searched
      from days d
     group by 1, d.user_id
  ),
  active as (
    select a.week_starting,
           pg_catalog.count(*) filter (where a.saved > 0) as saving,
           pg_catalog.sum(a.saved) as saved,
           pg_catalog.count(*) filter (where a.searched > 0) as searching,
           pg_catalog.sum(a.searched) as searched
      from activity a
     group by 1
  ),
  made as (
    select (pg_catalog.date_trunc('week', p.first_day::timestamp))::date as week_starting,
           pg_catalog.count(*) as made
      from people p
     group by 1
  ),
  -- Each person's second week: days 7 to 13 after the day they were made.
  kept as (
    select (pg_catalog.date_trunc('week', p.first_day::timestamp))::date + 14 as week_starting,
           exists (
             select 1 from days d
              where d.user_id = p.id and d.saved > 0
                and d.day between p.first_day + 7 and p.first_day + 13
           ) as kept
      from people p
  ),
  cohorts as (
    select k.week_starting,
           pg_catalog.count(*) as made,
           pg_catalog.count(*) filter (where k.kept) as kept
      from kept k
     group by 1
  )
  select w.week_starting,
         case when coalesce(m.made, 0) >= 5 then m.made::text else 'under 5' end,
         case when coalesce(a.saving, 0) >= 5 then a.saving::text else 'under 5' end,
         case when coalesce(a.saving, 0) >= 5 then a.saved::text else 'hidden' end,
         case when coalesce(a.searching, 0) >= 5 then a.searched::text else 'hidden' end,
         -- Owner's answer 4 (USE-109): exact only when at least 5 kept saving
         -- and at least 5 stopped. Otherwise, for 10 or more made, which of
         -- the two sides is under 5, as "under 5 of N" or "at least N-4 of N";
         -- for fewer than 10, hidden. Each inexact cell leaves 5 possible
         -- values, as "under 5" does. To hide the figure whenever either side
         -- is under 5, make the two middle cases `'hidden'`.
         case when coalesce(c.made, 0) < 10 then 'hidden'
              when c.kept < 5 then 'under 5 of ' || c.made::text
              when c.made - c.kept < 5 then 'at least ' || (c.made - 4)::text || ' of ' || c.made::text
              else c.kept::text || ' of ' || c.made::text
         end
    from weeks w
    left join made m on m.week_starting = w.week_starting
    left join active a on a.week_starting = w.week_starting
    left join cohorts c on c.week_starting = w.week_starting
   order by w.week_starting desc;
$$;

-- Postgres lets everyone run a new function, and the service role reaches
-- the private schema, so each is named. No grant follows: only the database
-- owner, the SQL Editor's role, runs it.
revoke all on function private.weekly_counts(integer) from public, anon, authenticated, service_role;
