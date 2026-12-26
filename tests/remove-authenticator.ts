// The foreign keys that private.remove_authenticator's two deletes reach
// (USE-222, decision 231), as one line: each key's table and column, the table
// it points to, and what a delete there does. The function locks the rows of
// every table here that holds any, so a sign-in service with another table in
// this list needs the function read again. The README's USE-222 upgrade note
// shows the line its check gives on the live project
// (tests/upgrade-notes.test.ts), and P2 in tests/db/delete-account.test.ts
// reads it from the local stack's catalog.
export const TABLES_IT_REACHES =
  "mfa_amr_claims.session_id -> sessions (cascade), " +
  "mfa_challenges.factor_id -> mfa_factors (cascade), " +
  "mfa_recovery_code_sets.mfa_factor_id -> mfa_factors (cascade), " +
  "mfa_recovery_codes.mfa_recovery_code_set_id -> mfa_recovery_code_sets (cascade), " +
  "refresh_tokens.session_id -> sessions (cascade)";
