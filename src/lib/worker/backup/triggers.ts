// The app's triggers on Supabase's own tables, read back at every backup run
// (USE-246, decision 217). Supabase supports triggers on only some of its
// sign-in tables, and storage's are its own too, so an upgrade on its side
// could remove one of these protections without anything breaking. The run
// compares what the catalog holds with this list, and reports the result in
// its own field, `triggers`, beside the backup's outcome, which it never
// changes.
//
// Each definition is `pg_get_triggerdef(oid)` read with an empty search path,
// so every table and function is named in full: its timing, events, columns,
// `WHEN` condition and function, in one string. tests/db/catalog.test.ts
// fails when the migrations' triggers on these tables and this list differ.

export type ExpectedTrigger = {
  schema: "auth" | "storage";
  table: string;
  name: string;
  definition: string;
};

export const EXPECTED_TRIGGERS: readonly ExpectedTrigger[] = [
  {
    schema: "auth",
    table: "users",
    name: "count_sign_in_email",
    definition:
      "CREATE TRIGGER count_sign_in_email AFTER UPDATE OF recovery_sent_at, email_change_sent_at, reauthentication_sent_at ON auth.users FOR EACH ROW WHEN ((((new.recovery_sent_at IS NOT NULL) AND (new.recovery_sent_at IS DISTINCT FROM old.recovery_sent_at)) OR ((new.email_change_sent_at IS NOT NULL) AND (new.email_change_sent_at IS DISTINCT FROM old.email_change_sent_at)) OR ((new.reauthentication_sent_at IS NOT NULL) AND (new.reauthentication_sent_at IS DISTINCT FROM old.reauthentication_sent_at)))) EXECUTE FUNCTION private.count_sign_in_email()",
  },
  {
    schema: "auth",
    table: "users",
    name: "refuse_account_password",
    definition: "CREATE TRIGGER refuse_account_password BEFORE INSERT OR UPDATE ON auth.users FOR EACH ROW EXECUTE FUNCTION private.refuse_account_password()",
  },
  {
    schema: "auth",
    table: "users",
    name: "sign_up_claim",
    definition:
      "CREATE TRIGGER sign_up_claim BEFORE UPDATE OF last_sign_in_at ON auth.users FOR EACH ROW WHEN (((old.last_sign_in_at IS NULL) AND (new.last_sign_in_at IS NOT NULL) AND COALESCE((old.raw_user_meta_data ? 'tuckaway_sign_up'::text), false))) EXECUTE FUNCTION private.sign_up_claim()",
  },
  {
    schema: "auth",
    table: "users",
    name: "account_details_bounded",
    definition: "CREATE TRIGGER account_details_bounded BEFORE INSERT OR UPDATE OF raw_user_meta_data ON auth.users FOR EACH ROW EXECUTE FUNCTION private.account_details_bounded()",
  },
  {
    schema: "auth",
    table: "refresh_tokens",
    name: "refresh_takes_account_first",
    definition: "CREATE TRIGGER refresh_takes_account_first BEFORE UPDATE OF revoked ON auth.refresh_tokens FOR EACH ROW EXECUTE FUNCTION private.refresh_takes_account_first()",
  },
  {
    schema: "auth",
    table: "sessions",
    name: "second_step_in_time",
    definition: "CREATE TRIGGER second_step_in_time BEFORE UPDATE OF aal ON auth.sessions FOR EACH ROW EXECUTE FUNCTION private.second_step_in_time()",
  },
  {
    schema: "auth",
    table: "mfa_factors",
    name: "a_write_pace",
    definition: "CREATE TRIGGER a_write_pace BEFORE INSERT ON auth.mfa_factors FOR EACH ROW EXECUTE FUNCTION private.write_pace()",
  },
  {
    schema: "auth",
    table: "mfa_factors",
    name: "one_authenticator",
    definition: "CREATE TRIGGER one_authenticator BEFORE UPDATE OF status ON auth.mfa_factors FOR EACH ROW EXECUTE FUNCTION private.one_authenticator()",
  },
  {
    schema: "auth",
    table: "mfa_factors",
    name: "removal_needs_code",
    definition: "CREATE TRIGGER removal_needs_code BEFORE DELETE ON auth.mfa_factors FOR EACH ROW EXECUTE FUNCTION private.removal_needs_code()",
  },
  {
    schema: "auth",
    table: "mfa_factors",
    name: "removal_takes_account_first",
    definition: "CREATE TRIGGER removal_takes_account_first BEFORE DELETE ON auth.mfa_factors FOR EACH ROW EXECUTE FUNCTION private.removal_takes_account_first()",
  },
  {
    schema: "auth",
    table: "mfa_factors",
    name: "review_account_no_factor",
    definition: "CREATE TRIGGER review_account_no_factor BEFORE INSERT OR UPDATE OF status ON auth.mfa_factors FOR EACH ROW EXECUTE FUNCTION private.review_account_no_factor()",
  },
  {
    schema: "auth",
    table: "mfa_challenges",
    name: "confirm_takes_account_first",
    definition: "CREATE TRIGGER confirm_takes_account_first BEFORE UPDATE OF verified_at ON auth.mfa_challenges FOR EACH ROW EXECUTE FUNCTION private.confirm_takes_account_first()",
  },
  {
    schema: "auth",
    table: "identities",
    name: "google_identity_allowed",
    definition:
      "CREATE TRIGGER google_identity_allowed BEFORE INSERT OR UPDATE OF identity_data, provider, user_id ON auth.identities FOR EACH ROW EXECUTE FUNCTION private.google_identity_allowed()",
  },
  {
    schema: "auth",
    table: "flow_state",
    name: "flow_state_account_exists",
    definition: "CREATE TRIGGER flow_state_account_exists BEFORE INSERT OR UPDATE ON auth.flow_state FOR EACH ROW EXECUTE FUNCTION private.flow_state_account_exists()",
  },
  {
    schema: "storage",
    table: "objects",
    name: "items_file_limit",
    definition:
      "CREATE TRIGGER items_file_limit BEFORE INSERT OR UPDATE OF metadata, user_metadata, name, bucket_id ON storage.objects FOR EACH ROW WHEN ((new.bucket_id = 'items'::text)) EXECUTE FUNCTION private.file_limit_check()",
  },
  {
    schema: "storage",
    table: "s3_multipart_uploads",
    name: "items_no_multipart",
    definition:
      "CREATE TRIGGER items_no_multipart BEFORE INSERT OR UPDATE ON storage.s3_multipart_uploads FOR EACH ROW WHEN ((new.bucket_id = 'items'::text)) EXECUTE FUNCTION private.refuse_multipart()",
  },
];

/** One trigger as the catalog holds it. `enabled` is `pg_trigger.tgenabled`: `O` when it fires as usual. */
export type TriggerRow = { schema: string; table: string; name: string; definition: string; enabled: string };

/** The listed triggers that are not on their own table, and those that are but are turned off or defined otherwise. */
export type TriggerAlarms = { missing: string[]; changed: string[] };

/**
 * Compares the catalog's rows with the list. A trigger of the name on
 * another table is missing from its own; a row of a name not in the list is
 * ignored. Every name returned comes from the list, never from a row.
 */
export function triggerAlarms(rows: readonly TriggerRow[]): TriggerAlarms {
  const alarms: TriggerAlarms = { missing: [], changed: [] };
  for (const expected of EXPECTED_TRIGGERS) {
    const found = rows.find((row) => row.schema === expected.schema && row.table === expected.table && row.name === expected.name);
    if (!found) alarms.missing.push(expected.name);
    // Turned off with `alter table … disable trigger` (or set to fire only
    // for replication), a trigger is still listed with its definition.
    else if (found.definition !== expected.definition || found.enabled !== "O") alarms.changed.push(expected.name);
  }
  return alarms;
}

/** Every listed trigger is there, on, and as listed. */
export const TRIGGERS_OK = "ok";
/** Why the catalog could not be compared: the read failed or took too long. */
export const UNREADABLE = "unreadable";

/**
 * The `triggers` field of the run's log line, answer and ping: `ok`,
 * `missing:<names>`, `changed:<names>`, both joined by `;`, or `unreadable`.
 */
export function triggersField(alarms: TriggerAlarms | typeof UNREADABLE): string {
  if (alarms === UNREADABLE) return UNREADABLE;
  const parts = [];
  if (alarms.missing.length > 0) parts.push(`missing:${alarms.missing.join(",")}`);
  if (alarms.changed.length > 0) parts.push(`changed:${alarms.changed.join(",")}`);
  return parts.length > 0 ? parts.join(";") : TRIGGERS_OK;
}

const NAMES = "[a-z][a-z0-9_]{0,62}(?:,[a-z][a-z0-9_]{0,62})*";
const FIELD = new RegExp(`^(?:${TRIGGERS_OK}|${UNREADABLE}|missing:${NAMES}(?:;changed:${NAMES})?|changed:${NAMES})$`);

/**
 * Whether `value` is a `triggers` field in its fixed form, at most 400
 * characters: what the log line and the ping take, and nothing else.
 */
export function isTriggersField(value: unknown): value is string {
  return typeof value === "string" && value.length <= 400 && FIELD.test(value);
}
