-- Tuckaway accounts sign in with an emailed code only, so an account never has
-- a password or a phone number (threat 12, USE-29).
--
-- The designed refusals live in the sign-in service's settings: a minimum
-- password length above its 72-character maximum, so no password is ever
-- valid, and the Send SMS hook below, which refuses every message. This
-- migration adds the hook and a trigger that backs both up for the paths the
-- settings do not see, such as importing a password hash through the admin API
-- or the dashboard's "create user" form.

-- The sign-in service runs as supabase_auth_admin and must reach the hook.
grant usage on schema private to supabase_auth_admin;

-- Remove passwords and phone numbers already stored, so the trigger does not
-- block sign-in for such an account. A real deployment should have none: the
-- owner script stores no password. Locally they are test users made by the old
-- password helpers.
update auth.users set encrypted_password = '' where coalesce(encrypted_password, '') <> '';
update auth.users set phone = null where phone is not null;

create function private.refuse_account_password() returns trigger
  language plpgsql set search_path = '' as $$
begin
  -- Only `phone`, not `phone_change`: if the service records a pending number
  -- before it calls the Send SMS hook, refusing it here would turn the hook's
  -- designed 422 into a server error.
  if coalesce(new.encrypted_password, '') <> '' or coalesce(new.phone, '') <> '' then
    raise exception 'Tuckaway accounts have no password and no phone number'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke all on function private.refuse_account_password() from public, anon, authenticated, service_role;
grant execute on function private.refuse_account_password() to supabase_auth_admin;

create trigger refuse_account_password
  before insert or update on auth.users
  for each row execute function private.refuse_account_password();

-- Send SMS hook: refuses every message with a fixed answer. It never reads,
-- stores or logs the event, which holds the phone number and the code.
create function private.refuse_sms(event jsonb) returns jsonb
  language sql immutable set search_path = '' as $$
  select jsonb_build_object('error', jsonb_build_object(
    'http_code', 422, 'message', 'Tuckaway accounts do not use phone numbers.'))
$$;
revoke all on function private.refuse_sms(jsonb) from public, anon, authenticated, service_role;
grant execute on function private.refuse_sms(jsonb) to supabase_auth_admin;
