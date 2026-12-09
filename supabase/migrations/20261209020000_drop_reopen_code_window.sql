-- The interval between codes for one address is now 60 seconds and a code
-- lives 10 minutes (USE-119, decided by the owner on 9 December 2026,
-- replacing decision 74; supabase/config.toml: max_frequency and otp_expiry).
--
-- 20261207050000_reopen_code_window.sql cleared auth.users.recovery_sent_at
-- when a code was used, so that a second device need not wait out an
-- interval of 60 minutes after every sign-in. With an interval of a minute it
-- saves at most that minute, and it is one less write of ours inside the
-- sign-in service's own columns that could drift from what the service
-- expects (threat 148). Without it, a code request within a minute of the
-- last code for an address is refused, whether or not that code was used.

drop trigger reopen_code_window on auth.users;
drop function private.reopen_code_window();
