-- USE-76: the database and the screens agree on the daily AI limit lines
-- exactly, whatever the prices.
--
-- ai_budget_for_job divided each sum by 1,000,000 before comparing it with
-- the ceiling. Numeric division rounds: once the quotient is about $1 or
-- more, Postgres keeps 16 decimal places, so 1999999.999999999951 / 1000000
-- came out as 2 and a spend just under a $2 ceiling counted as at it. The
-- check now compares tokens × price with ceiling × 1,000,000: whole
-- multiplications, with nothing rounded. The app draws the same lines with
-- the same whole numbers (src/lib/budget/lines.ts), and the worker sends
-- every amount as exact decimal text.
--
-- Nothing else changes: the same arguments, the same checks, the same read
-- of the job's own user's row (rule 2), the same grants.

create or replace function public.ai_budget_for_job(
  p_user_id        uuid,
  p_pending_input  bigint,
  p_pending_output bigint,
  p_pending_embed  bigint,
  p_price_input    numeric,
  p_price_output   numeric,
  p_price_embed    numeric,
  p_user_ceiling   numeric
)
returns text
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  -- The UTC date, worked out from the clock: current_date follows the
  -- session's time zone, which a caller of the database API can set.
  v_day   date := (pg_catalog.now() at time zone 'utc')::date;
  -- Spend in dollars × 1,000,000 (tokens × price per million tokens), exact.
  v_units numeric;
begin
  if p_user_id is null
     or p_pending_input is null or p_pending_output is null or p_pending_embed is null
     or p_pending_input < 0 or p_pending_output < 0 or p_pending_embed < 0
     or p_price_input is null or p_price_output is null or p_price_embed is null
     or p_price_input < 0 or p_price_output < 0 or p_price_embed < 0
     or p_price_input > 1000 or p_price_output > 1000 or p_price_embed > 1000
     or p_user_ceiling is null or p_user_ceiling < 0 or p_user_ceiling > 1000 then
    raise exception 'ai_budget_for_job: invalid arguments' using errcode = '22023';
  end if;

  select coalesce(sum(u.ai_input_tokens * p_price_input
                    + u.ai_output_tokens * p_price_output
                    + u.embedding_tokens * p_price_embed), 0)
    into v_units
    from public.usage u
   where u.user_id = p_user_id and u.day = v_day;

  v_units := v_units + p_pending_input * p_price_input
                     + p_pending_output * p_price_output
                     + p_pending_embed * p_price_embed;

  return case when v_units >= p_user_ceiling * 1000000 then 'user' else 'open' end;
end;
$$;
revoke execute on function public.ai_budget_for_job(uuid, bigint, bigint, bigint, numeric, numeric, numeric, numeric)
  from public, anon, authenticated;
grant execute on function public.ai_budget_for_job(uuid, bigint, bigint, bigint, numeric, numeric, numeric, numeric)
  to service_role;
