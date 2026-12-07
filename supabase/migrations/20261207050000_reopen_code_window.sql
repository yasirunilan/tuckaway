-- A stranger's code requests cannot keep the owner from signing in (USE-31,
-- threat 36).
--
-- The sign-in service is set so that the interval between codes for one
-- address equals a code's lifetime (supabase/config.toml: max_frequency and
-- otp_expiry). While a code is live, every code or reset request for that
-- address is refused before anything is made or sent, so the live code is
-- never replaced. The service counts the interval from
-- auth.users.recovery_sent_at, and using a code clears recovery_token but
-- leaves that time. Without this trigger, a second device would wait out the
-- interval after every sign-in.

create function private.reopen_code_window() returns trigger
  language plpgsql set search_path = '' as $$
begin
  -- Only a code being cleared, which only someone holding it can cause, by
  -- using it. A new code over an old one, or any other change to the row,
  -- leaves the time as it is.
  if coalesce(old.recovery_token, '') <> '' and coalesce(new.recovery_token, '') = '' then
    new.recovery_sent_at := null;
  end if;
  return new;
end $$;
revoke all on function private.reopen_code_window() from public, anon, authenticated, service_role;
grant execute on function private.reopen_code_window() to supabase_auth_admin;

-- Changes only the row being updated, so one account's sign-in never touches
-- another account's interval. The service's database role already has usage
-- on `private` (20261206150000_no_passwords_no_phones.sql).
create trigger reopen_code_window
  before update of recovery_token on auth.users
  for each row execute function private.reopen_code_window();
