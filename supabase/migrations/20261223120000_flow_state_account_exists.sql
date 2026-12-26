-- A Google sign-in's flow-state row must name an account that exists, so a
-- Google sign-in that comes back from Google after its account's deletion,
-- or after the scheduled removal of its sign-up nobody claimed, fails and
-- leaves nothing of the account behind (USE-242, threat 233, decision 208).
--
--   * private.flow_state_account_exists: a trigger function on the sign-in
--     service's auth.flow_state. When a row gets its account, by an insert
--     that names one or by an update that fills an empty user_id, it takes
--     a key-share lock on the account's auth.users row, the lock a foreign
--     key's check takes, and refuses the row with 23503 and the fixed word
--     flow_state_account_missing if the account no longer exists. Caller's
--     rights, a pinned search path, and only the service's role may run it,
--     as for USE-49's triggers.
--   * The trigger flow_state_account_exists, before an insert or an update
--     on auth.flow_state, with no column list and no `when`.
--
-- No table, column, policy or grant on the table changes. Making the
-- trigger needs the table's TRIGGER privilege, which the hosted project
-- gives postgres (checked read-only on 21 December 2026); the README's note
-- checks it again before the push, for any other project.
--
-- Rollback:
--   drop trigger flow_state_account_exists on auth.flow_state;
--   drop function private.flow_state_account_exists();

-- ---------------------------------------------------------------------------
-- flow_state_account_exists: a sign-in in progress names a live account
--
-- The sign-in service (v2.199.0, the version the local stack runs) keeps
-- each Google sign-in in progress in auth.flow_state. Google's return, in
-- one transaction, writes the account's identity and row (for an account
-- already linked, internal/api/external.go:411–417), logs `login` with the
-- address (479), then fills its flow-state row with the account's id and
-- Google's access and refresh tokens (236–248). The service's database
-- library doesn't check that an update found a row, so a return that read
-- the account just before the account's deletion committed, and writes just
-- after, finished anyway: it kept its flow-state row and its log row, after
-- the deletion had cleared the account's (private.forget_sign_in_records,
-- USE-237). The scheduled removal of a sign-up nobody claimed
-- (public.remove_unclaimed_sign_up) clears them the same way, and a return
-- just after it finished the same way. This trigger refuses that row, and
-- the return rolls back with its log row. The service then sends the browser back with
-- `error=server_error` (258), which the app shows as its "Google sign-in
-- didn't work." notice; the app never reads the error's description.
--
-- Every other step of the service that writes an account's id here names an
-- account it has just found, made, or holds in the same transaction:
--
--   * a code request with a PKCE challenge (api/magic_link.go:149,
--     api/recover.go:60), outside a transaction; the app never sends one;
--   * a resend (api/resend.go:132, 149) and an address-change request
--     (api/user.go:266), inside one;
--   * a Google return that makes the account (397–401), the service's own
--     sign-up (api/signup.go:250) and SSO's return (api/samlacs.go:383–390),
--     which make or update the account first in the same transaction.
--
-- In the same race the code requests already fail at their next step, on
-- the one-time token's foreign key, so here they fail one step earlier, with
-- the same answer and no row. The link and code checks rewrite every column
-- with user_id unchanged (models/flow_state.go:217–223), and the code's
-- swap, the implicit return and the service's clean-up only delete: none of
-- them is checked.
--
-- Locks. The key share conflicts only with the row's deletion or a
-- `for update` on it: it waits for a deletion in progress, then finds
-- nothing if that committed, or the row if it rolled back. The Google return
-- already holds the account's row from its own updates; every other writer
-- in a transaction updates the account's row as its very next step
-- (api/mail.go:349, 565), which would wait the same way; the writers outside
-- a transaction hold nothing. So the wait closes no cycle (threat 92). A
-- deletion only deletes flow-state rows, which fires nothing.
--
-- Upgrades of the service. It applies its own migrations, as its own role,
-- when it starts. They have added columns to this table, and on its other
-- tables changed a column's type, renamed a column and back-filled rows.
-- The trigger lets each of those through here:
--
--   * no column list and no `when`: Postgres refuses to change the type of a
--     column a trigger's definition names, and this one names none;
--   * user_id is read through to_jsonb(new), so a renamed or dropped column
--     reads as no account, and a value that isn't a uuid passes, where
--     `new.user_id` would make every write fail;
--   * only a row that gets its account is checked, so a back-fill or a
--     rewrite that leaves user_id alone never is.
--
-- A service that wrote a flow-state row for an account before the account's
-- own row in the same transaction, or a service migration that filled
-- user_id on old rows from a source that can name a deleted account, would
-- fail here. The sign-in logs then name flow_state_account_missing, and the
-- README's USE-242 note says how to take the trigger away. A version that
-- drops or rebuilds the table takes the trigger with it, and the README's
-- hosted trigger check shows it missing. The restore tool loads with
-- session_replication_role = replica, which skips the trigger.
-- ---------------------------------------------------------------------------
create function private.flow_state_account_exists()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user text := pg_catalog.to_jsonb(new) ->> 'user_id';
begin
  -- Only when the row gets its account: an insert that names one, or the
  -- update that fills an empty user_id (the Google return, external.go:242-248).
  -- A rename, a drop or a new type of the column lets every row through.
  if v_user is null
     or (tg_op = 'UPDATE' and (pg_catalog.to_jsonb(old) ->> 'user_id') is not null)
     or v_user !~ '^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$' then
    return new;
  end if;
  -- The lock a foreign key's check takes: waits for a deletion of the
  -- account to end, then finds nothing if it committed.
  perform 1 from auth.users u where u.id = v_user::uuid for key share;
  if not found then
    raise exception 'flow_state_account_missing' using errcode = 'foreign_key_violation';
  end if;
  return new;
end;
$$;

revoke all on function private.flow_state_account_exists() from public, anon, authenticated, service_role;
grant execute on function private.flow_state_account_exists() to supabase_auth_admin;

create trigger flow_state_account_exists
  before insert or update on auth.flow_state
  for each row execute function private.flow_state_account_exists();
