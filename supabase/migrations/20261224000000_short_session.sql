-- A session holds the account's id and address, and how and when it was
-- signed in. It holds none of the account's stored details (USE-409). The
-- sign-in service puts them into every access token by itself, and the app
-- never reads them there.
--
-- This function is for the service's Custom Access Token hook, which hands it
-- every token's claims just before the token is signed. It takes the two
-- claims with the details out and leaves every other claim as it is, so that
-- a claim a later version of the service needs isn't lost.
--
-- **The hook is a setting of the project, turned on by hand after this
-- migration.** While it is on and this function is missing or fails, nobody
-- can sign in and no session is renewed. So no later migration may drop,
-- rename or move this function, or take the service's right to run it, while
-- the hook is on anywhere (tests/session-hook.test.ts holds the migrations to
-- that).
--
-- To undo it: turn the hook off first, in the dashboard under Authentication >
-- Hooks, with its switch and not with "Delete hook" (README, "The session
-- hook"). That alone puts everything back. Then, if you like,
--   drop function private.short_session(jsonb);

-- It reads no table and takes no lock, so it can't keep a sign-in waiting.
create function private.short_session(event jsonb) returns jsonb
  language sql immutable set search_path = '' as $$
  select jsonb_build_object('claims', (event -> 'claims') - 'user_metadata' - 'app_metadata')
$$;
-- The service runs as supabase_auth_admin, which has reached this schema since
-- 20261206150000_no_passwords_no_phones.sql.
revoke all on function private.short_session(jsonb) from public, anon, authenticated, service_role;
grant execute on function private.short_session(jsonb) to supabase_auth_admin;
