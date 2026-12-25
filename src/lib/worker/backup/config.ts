import { AGE_RECIPIENT_SETTING, B2_BUCKET_SETTING } from "@/lib/backups-kept";

import { isAgeRecipient } from "./crypt";
import { DATABASE_CA_SETTING, DATABASE_URL_SETTING, readDatabaseSetting, type DatabaseSetting } from "./dump";

// The backup's settings (USE-47; .env.example, "Backups"). With none of them
// set, the run answers `not_configured` and reads nothing, so a deployment
// without backups costs one short call per run. With some set and one
// missing or in the wrong form, the run answers `config_error` and names
// the setting by a fixed code, never by its value.
//
// BACKUP_FAKE_STORE_DIR is for the restore drill on a developer's own
// computer only (README, "The restore drill"): it puts the objects in a
// folder instead of B2. It is refused anywhere but `next dev`, and on
// Vercel, so a production build can never write a backup to a folder.

export const B2_KEY_ID_SETTING = "BACKUP_B2_KEY_ID";
export const B2_KEY_SETTING = "BACKUP_B2_KEY";
export { AGE_RECIPIENT_SETTING, B2_BUCKET_SETTING };
export const HEALTHCHECK_URL_SETTING = "BACKUP_HEALTHCHECK_URL";
export const FAKE_STORE_SETTING = "BACKUP_FAKE_STORE_DIR";

/** Every backup setting, by the fixed code a log line or a reply names it with. */
export const SETTING_CODES = {
  [DATABASE_URL_SETTING]: "database_url",
  [DATABASE_CA_SETTING]: "database_ca",
  [B2_KEY_ID_SETTING]: "store_key_id",
  [B2_KEY_SETTING]: "store_key",
  [B2_BUCKET_SETTING]: "store_bucket",
  [AGE_RECIPIENT_SETTING]: "age_recipient",
  [HEALTHCHECK_URL_SETTING]: "healthcheck_url",
  [FAKE_STORE_SETTING]: "fake_store",
} as const;

export type SettingCode = (typeof SETTING_CODES)[keyof typeof SETTING_CODES];

/**
 * What BACKUP_AGE_RECIPIENT takes, for the reply of a run that refused it
 * (USE-335): a pasted private key, a cut-off public key or one with age's
 * label in front all get these same words, so the reply says nothing about
 * what was given. The log line names the setting by its code alone.
 */
export const AGE_RECIPIENT_EXPECTS =
  'BACKUP_AGE_RECIPIENT takes the public key age-keygen prints after "Public key:": age1pq1… for a post-quantum key or age1… for a classic one. Never the AGE-SECRET-KEY- line.';

export type StoreSettings = { kind: "b2"; keyId: string; key: string; bucket: string } | { kind: "fake"; dir: string };

export type BackupConfig = {
  store: StoreSettings;
  database: Extract<DatabaseSetting, { status: "ok" }>;
  recipient: string;
  /** Where to ping; null only with the drill's folder store. */
  ping: URL | null;
  /** The deployment's commit, for the snapshot. */
  commit: string | null;
};

export type ConfigAnswer = { status: "not_configured" } | { status: "config_error"; setting: SettingCode } | { status: "ok"; config: BackupConfig };

const KEY_ID = /^[A-Za-z0-9]{12,64}$/;
const KEY = /^[A-Za-z0-9+/=_-]{20,200}$/;
const BUCKET = /^(?!b2-)[A-Za-z0-9-]{6,63}$/;
const COMMIT = /^[0-9a-f]{7,64}$/;

function pingUrl(text: string): URL | null {
  if (text.length > 2048) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.hash !== "") return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * Reads only the environment, and never throws. `development` is whether
 * this is `next dev`; the build writes the answer in, so a production build
 * has no folder store at all.
 */
export function readBackupConfig(env: Record<string, string | undefined> = process.env, development: boolean = process.env.NODE_ENV === "development"): ConfigAnswer {
  const value = (name: string) => (env[name] ?? "").trim();
  const onVercel = env.VERCEL === "1";
  const names = Object.keys(SETTING_CODES);
  if (names.every((name) => value(name) === "")) return { status: "not_configured" };
  const wrong = (name: keyof typeof SETTING_CODES): ConfigAnswer => ({ status: "config_error", setting: SETTING_CODES[name] });

  const database = readDatabaseSetting(env, onVercel);
  if (database.status === "unset") return wrong(DATABASE_URL_SETTING);
  if (database.status === "wrong") return wrong(database.setting);

  let store: StoreSettings;
  const dir = value(FAKE_STORE_SETTING);
  if (dir !== "") {
    if (!development || onVercel || !dir.startsWith("/")) return wrong(FAKE_STORE_SETTING);
    store = { kind: "fake", dir };
  } else {
    const keyId = value(B2_KEY_ID_SETTING);
    const key = value(B2_KEY_SETTING);
    const bucket = value(B2_BUCKET_SETTING);
    if (!KEY_ID.test(keyId)) return wrong(B2_KEY_ID_SETTING);
    if (!KEY.test(key)) return wrong(B2_KEY_SETTING);
    if (!BUCKET.test(bucket)) return wrong(B2_BUCKET_SETTING);
    store = { kind: "b2", keyId, key, bucket };
  }

  const recipient = value(AGE_RECIPIENT_SETTING);
  if (!isAgeRecipient(recipient)) return wrong(AGE_RECIPIENT_SETTING);

  const pingText = value(HEALTHCHECK_URL_SETTING);
  let ping: URL | null = null;
  if (pingText !== "") {
    ping = pingUrl(pingText);
    if (!ping) return wrong(HEALTHCHECK_URL_SETTING);
  } else if (store.kind === "b2") {
    // Without the alert a failing backup would go unnoticed.
    return wrong(HEALTHCHECK_URL_SETTING);
  }

  const commitText = value("VERCEL_GIT_COMMIT_SHA").toLowerCase();
  return { status: "ok", config: { store, database, recipient, ping, commit: COMMIT.test(commitText) ? commitText : null } };
}
