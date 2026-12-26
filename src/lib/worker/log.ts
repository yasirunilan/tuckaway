// Worker logs carry identifiers and outcomes only (threat 24). The logger
// rebuilds every line from an allow-list and checks each value's shape, so
// note text, links, AI replies and error messages cannot get into a line even
// if a caller passes them by mistake.

import { isSignInVersionField } from "./backup/sign-in-version";
import { isTriggersField } from "./backup/triggers";

const CODE = /^[a-z_]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isCode = (value: unknown): value is string => typeof value === "string" && CODE.test(value);
/** Up to ten codes, joined by commas. */
const isCodes = (value: unknown): value is string => typeof value === "string" && /^[a-z_]{1,40}(?:,[a-z_]{1,40}){0,9}$/.test(value);
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const isTrue = (value: unknown): value is true => value === true;
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

const ALLOWED = {
  event: isCode,
  jobId: isUuid,
  itemId: isUuid,
  kind: isCode,
  outcome: isCode,
  // Straight after the outcome: a backup run's line gives its own result first, then the trigger check's (USE-246).
  triggers: isTriggersField,
  // Then the sign-in service's version (USE-290).
  signInVersion: isSignInVersionField,
  errorCode: isCode,
  description: isCode,
  vector: isCode,
  step: isCode,
  setting: isCode,
  input: isCode,
  counted: isTrue,
  attempt: isCount,
  accounts: isCount,
  departed: isCount,
  left: isCount,
  uploaded: isCount,
  hidden: isCount,
  strays: isCount,
  repaired: isCount,
  snapshot: isBoolean,
  alarms: isCodes,
  removed: isCount,
  notRemoved: isCount,
  skipped: isCount,
  owners: isCount,
  db: isCount,
  storage: isCount,
  egress: isCount,
  closed: isBoolean,
  ping: isCode,
  rewrapped: isCount,
  more: isBoolean,
  ms: isCount,
} as const;

export type LogFields = {
  event: string;
  jobId?: string;
  itemId?: string;
  kind?: string;
  /**
   * How a run, a job or a clean-up ended. For `image_cleanup` (USE-58):
   * `cleaned`, `already_clean`, `retry`, `failed`, `stale`, `gone` or
   * `error`, or `claim_failed` for the lane. For `orphan_sweep` (USE-28):
   * `ok`, `list_failed` or `owners_failed`. For `sign_up_sweep` (USE-106):
   * `ok`, `list_failed` or `remove_failed`. For `capacity` (USE-108): `ok`,
   * `check_failed`, `setting_wrong`, or `count_failed` when the worker could
   * not count a file read. For `rewrap` (USE-142): `ok`, `list_failed` or
   * `rewrap_failed`. Never a path, a size or a byte.
   */
  outcome?: string;
  errorCode?: string;
  /** How the describe step ended, for a finished job: `ok`, `cut` or `fallback`. */
  description?: string;
  /** How the embed step ended, for a finished job: `stored`, `none` or `failed`. */
  vector?: string;
  /** Which AI step a run-level line is about: `describe` or `embed`. */
  step?: string;
  /** Which kind of AI setting a provider said is wrong: `key`, `model`, `permission`, `account` or `terms`. Never its value. */
  setting?: string;
  /** Which input type a settings probe, or a setting found wrong for one type only, is about: `text` or `image` (USE-52). */
  input?: string;
  /** A job's release counted a wrong-setting answer as being about its item (USE-52). Only ever `true`. */
  counted?: true;
  attempt?: number;
  /**
   * The daily backup (USE-47), event `backup_run`, counts only: accounts
   * finished, departed accounts whose objects were hidden, due accounts
   * left for the next run, objects uploaded, names hidden, names nobody
   * recorded that were hidden (`strays`), objects found changed in the
   * bucket and uploaded again (`repaired`), and whether the day's snapshot
   * was written. `outcome` is `ok`, `partial`, `already_done`,
   * `not_configured`, `config_error`, `db_error`, `storage_error`,
   * `store_error`, `timeout`, `snapshot_too_large` or `tampered`, the
   * backup's own; `triggers`, straight after it, is the trigger check's own
   * result, which never changes it: `ok`, the app's triggers on Supabase's
   * tables found missing or changed, from the code's own list, or
   * `unreadable` (./backup/triggers.ts, USE-246); `signInVersion`, straight
   * after that, is the sign-in service's version compared with the one the
   * team last read, which never changes it either: `ok`, `moved:` with the
   * two versions, `unreadable` or `not_a_version` (./backup/sign-in-version.ts,
   * USE-290); `setting` names a wrong setting by its code; `errorCode` is the
   * store's, database's or main key's fixed code; `alarms` lists,
   * comma-separated, what the check under runs/ found
   * (./backup/runs-check.ts). Never an account, a name of an object, a B2
   * version id, a size or an address.
   */
  accounts?: number;
  departed?: number;
  left?: number;
  uploaded?: number;
  hidden?: number;
  strays?: number;
  repaired?: number;
  snapshot?: boolean;
  alarms?: string;
  triggers?: string;
  signInVersion?: string;
  /**
   * The sweep of unconfirmed uploads (USE-28), counts only: files storage
   * removed, files sent and not removed, names the path rule refused, and
   * accounts worked on. Never which account or which file. For
   * `sign_up_sweep` (USE-106): sign-ups removed, and listed ones kept
   * (`notRemoved`). Never which account.
   */
  removed?: number;
  notRemoved?: number;
  skipped?: number;
  owners?: number;
  /**
   * The capacity check (USE-108): each measure in whole percents of its free
   * limit, whether sign-ups are closed by the latch, and how the warning's
   * ping went (`ok`, `failed`, `off` or `setting_wrong`). Never a size, an
   * address or an account.
   */
  db?: number;
  storage?: number;
  egress?: number;
  closed?: boolean;
  ping?: string;
  /**
   * Moving account keys to the next main key (USE-142): rows moved, and
   * whether the list was longer than one run takes. `skipped` holds the
   * listed rows not moved. Never which account, and never a key.
   */
  rewrapped?: number;
  more?: boolean;
  ms?: number;
};

export type WorkerLogger = (fields: LogFields) => void;

/** Keep only the allow-listed fields whose values have the expected shape. */
export function safeLogFields(fields: Record<string, unknown>): Record<string, string | number | boolean> {
  const safe: Record<string, string | number | boolean> = {};
  for (const [name, accepts] of Object.entries(ALLOWED)) {
    const value = fields[name];
    if (accepts(value)) safe[name] = value;
  }
  return safe;
}

export function createWorkerLogger(write: (line: string) => void = console.log): WorkerLogger {
  return (fields) => write(JSON.stringify({ source: "worker", ...safeLogFields(fields) }));
}
