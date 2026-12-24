-- The owner removes a lost authenticator app by typing the account's address
-- (USE-222, decision 231; threats 92, 155 and 292).
--
--   * private.remove_authenticator(email): from the SQL Editor (README, "If
--     you lose your authenticator app"), for exactly one account found by its
--     address, it removes the account's authenticator apps and ends every
--     session the account has, in one transaction. It replaces copying the
--     account's id into two statements by hand.
--
-- It answers one word:
--
--   removed           the account's apps are removed and its sessions ended;
--   not_plain         the address isn't plain (USE-301's check, before any
--                     lookup);
--   not_found         no account has the address;
--   ambiguous         more than one account has it;
--   no_authenticator  the account has no verified app. An app set up and
--                     never confirmed is never asked for at sign-in, and the
--                     README's request check (has_authenticator) counts only
--                     verified ones too, so it counts as none, and stays.
--
-- Every answer but `removed` changes nothing. It runs with the caller's
-- rights and has no grant, so only the database owner can run it: no API
-- role, not the service role and not the sign-in service's own role. It never
-- calls the sign-in service, so the service sends no email: the owner's email
-- 4b stays the notice.
--
-- Every lock is `nowait`, so it never waits for a lock (threat 92). It takes
-- the account's auth.users row with a key share first, as every other step on
-- the account does, then the account's factors, their challenges, its
-- sessions, their refresh tokens and their app-code claims, and only then
-- deletes, naming only the factors and sessions it locked. While anything
-- holds one of those rows, it fails at once with 55P03 and changes nothing;
-- anything that comes later waits for it, holding nothing it needs. So it
-- doesn't rest on the order in which the sign-in service takes its steps. It
-- rests on the tables its deletes reach, by cascade, being the ones it locks
-- (tests/db/delete-account.test.ts, P2, and the upgrade note's check), and on
-- recovery codes being off, so that their two tables, which hang off the
-- factors, hold no row.
--
-- No table, column, trigger, policy or grant is added. The triggers on
-- auth.mfa_factors let it through: removal_needs_code acts only for the
-- sign-in service's role, and removal_takes_account_first takes the key share
-- this already holds.
--
-- Rollback:
--   drop function private.remove_authenticator(text);
-- The README's two statements by id still work after that.

create function private.remove_authenticator(p_email text)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_email    text;
  v_users    uuid[];
  v_user     uuid;
  v_factors  uuid[];
  v_sessions uuid[];
begin
  -- USE-301's check: an address that isn't plain is refused before any lookup.
  v_email := private.plain_address(p_email);
  if v_email is null then
    return 'not_plain';
  end if;
  select pg_catalog.array_agg(u.id) into v_users
    from auth.users u
   where pg_catalog.lower(u.email) = v_email;
  if v_users is null then
    return 'not_found';
  end if;
  if pg_catalog.cardinality(v_users) > 1 then
    return 'ambiguous';
  end if;
  v_user := v_users[1];

  -- 1. The account's row first, with a key share, without waiting (threat 92,
  --    decision 231). During its deletion this fails at once with 55P03; a
  --    deletion that comes later waits for this transaction. A deletion that
  --    committed since the lookup leaves no row: not_found.
  perform 1 from auth.users u where u.id = v_user for key share nowait;
  if not found then
    return 'not_found';
  end if;

  -- 2. Its factors, without waiting, then the answer. No verified factor:
  --    nothing changes, and an app set up and never confirmed stays.
  v_factors := array(select f.id from auth.mfa_factors f
                      where f.user_id = v_user order by f.id for update nowait);
  if not exists (select 1 from auth.mfa_factors f
                  where f.id = any (v_factors) and f.status::text = 'verified') then
    return 'no_authenticator';
  end if;

  -- 3. Every other row the deletes below reach, without waiting. A row made
  --    after these locks can't hang off one of them: its foreign-key check
  --    would wait for this transaction.
  perform 1 from auth.mfa_challenges c where c.factor_id = any (v_factors) order by c.id for update nowait;
  v_sessions := array(select s.id from auth.sessions s
                       where s.user_id = v_user order by s.id for update nowait);
  perform 1 from auth.refresh_tokens r where r.session_id = any (v_sessions) order by r.id for update nowait;
  perform 1 from auth.mfa_amr_claims a where a.session_id = any (v_sessions) order by a.id for update nowait;

  -- 4. Only the rows locked above, so nothing here waits.
  delete from auth.mfa_factors f where f.id = any (v_factors);
  delete from auth.sessions s where s.id = any (v_sessions);
  return 'removed';
end;
$$;

-- service_role has usage on private, so it is named as well as public.
revoke all on function private.remove_authenticator(text) from public, anon, authenticated, service_role;
