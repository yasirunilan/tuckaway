-- "Continue with Google", stage 1 (USE-119, decided by the owner on
-- 9 December 2026, answers 2 and 3; threat 200).
--
-- The sign-in service links a Google identity to an existing account by
-- itself when Google says the address is verified and exactly one account has
-- it. It does so even while sign-ups are off. Google is authoritative for an
-- address only when it is a Gmail address, or a Google Workspace address whose
-- ID token carries a matching `hd` (hosted domain). For any other address,
-- `email_verified` may date from when the Google account was made, and the
-- address may have changed hands since. So someone who once held an address
-- could link into the account of whoever holds it now.
--
-- This trigger refuses a Google identity unless all of these hold:
--   * Google says the address is verified;
--   * it ends in @gmail.com or @googlemail.com, or it carries `hd` and `hd` is
--     the address's own domain;
--   * it is the address of the account it is attached to, so a Google
--     identity carrying one account's address can never attach to another.
-- Every other provider, email included, is untouched. A refusal reaches the
-- person as Supabase's generic failure on the callback; they keep signing in
-- with email codes.
--
-- Rollback: drop the trigger and its function.

create function private.google_identity_allowed() returns trigger
  language plpgsql set search_path = '' as $$
declare
  address text := lower(coalesce(new.identity_data ->> 'email', ''));
  domain text := split_part(address, '@', 2);
  hosted text := lower(coalesce(new.identity_data -> 'custom_claims' ->> 'hd', ''));
  account text;
begin
  if new.provider <> 'google' then
    return new;
  end if;
  select lower(u.email) into account from auth.users u where u.id = new.user_id;
  -- One "@", a domain after it, and the account's own address.
  if address !~ '^[^@]+@[^@]+$' or account is distinct from address
     or coalesce(new.identity_data ->> 'email_verified', '') <> 'true'
     or not (domain in ('gmail.com', 'googlemail.com') or (hosted <> '' and hosted = domain)) then
    raise exception 'google_identity_refused' using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke all on function private.google_identity_allowed() from public, anon, authenticated, service_role;
grant execute on function private.google_identity_allowed() to supabase_auth_admin;

create trigger google_identity_allowed
  before insert or update of identity_data, provider, user_id on auth.identities
  for each row execute function private.google_identity_allowed();
