import postgres from "postgres";

import { EXPECTED_TRIGGERS, type TriggerRow } from "./triggers";

// The backup's one way into the database (USE-47): the read-only role
// tuckaway_backup, through Supabase's session pooler. The only module that
// reads BACKUP_DATABASE_URL (dump.test.ts fails if another one names it).
//
// Every data statement names one account (CLAUDE.md rule 2, threat 141): the
// account's rows, its sign-in rows through backup.auth_user and its two
// neighbours, its stored files through backup.files, and the fingerprints.
// The one statement that is not tied to an account, backup.accounts(),
// returns ids and times only. It is read with `select *`, naming no column,
// so the run takes the list from before USE-178's migration as well as the
// one after it (accountStates): the app is deployed before the owner pushes
// the migration. The trigger check (USE-246) reads no account, only the
// catalog's rows for the app's own triggers on Supabase's tables.
//
// Each account is read in one repeatable-read, read-only transaction with
// row_security off: the fingerprints, then the rows of the objects whose
// fingerprint changed, so every object of the account comes from the same
// moment. With row_security off, a role without BYPASSRLS fails with an
// error instead of quietly reading no rows, which is the safety net against
// an empty backup.

export const DATABASE_URL_SETTING = "BACKUP_DATABASE_URL";
export const DATABASE_CA_SETTING = "BACKUP_DATABASE_CA";

/** The account tables: one object per account holds their rows, with its sign-in rows. */
export const ACCOUNT_TABLES = ["account_keys", "capture_tokens", "imports", "item_deletions", "queue_served", "usage", "user_settings"] as const;

/** The item tables, each with the column that names the item: one object per item holds its rows. */
export const ITEM_TABLES = { items: "id", item_content: "item_id", item_embeddings: "item_id", jobs: "item_id", image_cleanups: "item_id" } as const;

/**
 * Public tables deliberately not backed up. None today. A public table in
 * none of the three lists stops the run (`unknown_table`), and
 * tests/db/backup.test.ts fails, until it is listed.
 */
export const EXCLUDED_TABLES: readonly string[] = [];

/** The sign-in rows in the account object, each read through its own function in the schema `backup`. */
export const AUTH_SOURCES = [
  { table: "users", reader: "backup.auth_user" },
  { table: "identities", reader: "backup.auth_identities" },
  { table: "mfa_factors", reader: "backup.auth_factors" },
] as const;

export type ItemTable = keyof typeof ITEM_TABLES;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/**
 * The backup role's user name (USE-216): the role and the project's ref
 * through Supabase's pooler, the role alone on a direct or local address.
 * The pooler takes the project from the part after the last dot and the role
 * from the rest, so the 21 December 2026 mistake,
 * `postgres.tuckaway_backup.<ref>`, asked for a role named
 * `postgres.tuckaway_backup`, and the Connect dialog's own
 * `postgres.<ref>` would be the project's superuser. Whether the ref is
 * this deployment's project is not checked.
 */
const BACKUP_USER = /^tuckaway_backup(?:\.[^.]+)?$/;

/**
 * The pooler's own refusals of a login (Supabase's pooler, Supavisor), which
 * it sends as SQLSTATE XX000 with its error code at the start of the message:
 * no role of that name in the project, a role with no password, no project
 * with that ref, and no ref at all. Its other XX000 errors, such as not
 * reaching the database, are not about the login.
 */
const POOLER_REFUSALS = ["(EAUTHQUERY) user not found in the database", "(EAUTHQUERY) unsupported or invalid secret format", "(ENOTFOUND) tenant/user ", "(ENOIDENTIFIER) "];

/**
 * Whether the database or the pooler refused the login: class 28 from either
 * (28P01 for a wrong password, and from Postgres for a role with no password
 * or a user it doesn't know too; 28000 for a role that may not log in), or
 * one of the pooler's refusals above. Only these fixed codes and markers are
 * compared: the message names the user, and is not kept.
 */
function refusedLogin(error: unknown): boolean {
  if (!(error instanceof postgres.PostgresError)) return false;
  if (typeof error.code === "string" && error.code.startsWith("28")) return true;
  const message = String(error.message);
  return POOLER_REFUSALS.some((marker) => message.startsWith(marker));
}

/**
 * Why reading the database failed, as a fixed code: `auth` for a login the
 * database or the pooler refused, `unknown_table` for a public table on no
 * list, `deadline` for a read cut off at the time it was given, `db` for
 * anything else. Postgres puts a failing row in its errors' details, and a
 * refusal names the user, so a server's error is never kept or logged.
 */
export class DumpError extends Error {
  constructor(readonly code: "db" | "auth" | "unknown_table" | "deadline") {
    super(`backup database ${code}`);
    this.name = "DumpError";
  }
}

/** One part of the address, decoded; null when its percent-encoding is broken. */
function decoded(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

export type DatabaseSetting =
  | { status: "unset" }
  | { status: "wrong"; setting: typeof DATABASE_URL_SETTING | typeof DATABASE_CA_SETTING }
  | { status: "ok"; host: string; port: number; database: string; username: string; password: string; ca: string | null };

/**
 * The connection settings. On Vercel the address must be a hosted one and
 * the connection always checks the server's certificate: against
 * BACKUP_DATABASE_CA when it is set (Supabase's root certificate, from the
 * dashboard), otherwise against the system's authorities. Only this
 * computer's own database is reached without TLS, and only off Vercel.
 * Nothing in the address but the host, port, database, user and password is
 * used, so no query parameter can name a file to read or turn the check off.
 * A user other than the backup role's is refused here, before anything
 * reaches the database.
 */
export function readDatabaseSetting(env: Record<string, string | undefined>, onVercel: boolean): DatabaseSetting {
  const text = (env[DATABASE_URL_SETTING] ?? "").trim();
  if (text === "") return { status: "unset" };
  const wrong = { status: "wrong", setting: DATABASE_URL_SETTING } as const;
  if (text.length > 2048) return wrong;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return wrong;
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return wrong;
  const database = decoded(url.pathname.replace(/^\//, ""));
  const username = decoded(url.username);
  const password = decoded(url.password);
  if (url.hostname === "" || !database || database.includes("/") || !username || !password) return wrong;
  if (!BACKUP_USER.test(username)) return wrong;
  const port = url.port === "" ? 5432 : Number(url.port);
  if (LOOPBACK.has(url.hostname) && onVercel) return wrong;
  const caText = (env[DATABASE_CA_SETTING] ?? "").trim();
  if (caText !== "" && (caText.length > 65_536 || !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----$/.test(caText))) {
    return { status: "wrong", setting: DATABASE_CA_SETTING };
  }
  return { status: "ok", host: url.hostname, port, database, username, password, ca: caText === "" ? null : caText.replace(/\r\n/g, "\n") };
}

/**
 * One row of the account list. `deletedAt` is when one of the account's
 * items was last deleted (USE-178): null when none was, for a departed
 * account, and for every account while the database still has the list from
 * before USE-178's migration.
 */
export type AccountState = { userId: string; departed: boolean; checkedAt: number | null; deletedAt: number | null };

/** A time from the account list: null or left out as null, a date as its milliseconds. */
function timeOf(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.getTime();
  throw new DumpError("db");
}

/**
 * The account list's rows, from either shape of backup.accounts(): the one
 * before USE-178's migration has no deleted_at, and then every account's
 * `deletedAt` is null, so the run's due rule is exactly the one before it. A
 * row with an id that is not one, or without its flag, is `db`.
 */
export function accountStates(rows: readonly Record<string, unknown>[]): AccountState[] {
  return rows.map((row) => {
    if (typeof row.user_id !== "string" || !UUID.test(row.user_id) || typeof row.departed !== "boolean") throw new DumpError("db");
    return { userId: row.user_id, departed: row.departed, checkedAt: timeOf(row.checked_at), deletedAt: timeOf(row.deleted_at) };
  });
}

export type FileRow = { itemId: string; path: string; size: number; fingerprint: Buffer };

/** One COPY block: the rows of one table as Postgres wrote them, each line ending in a line break. */
export type CopyBlock = { table: string; columns: readonly string[]; data: string };

/** What the run chose to read, once it has seen the fingerprints. */
export type Pick = { account: boolean; items: readonly string[] };

export type AccountRead = {
  /** Null when the account is gone. Nothing else is then read. */
  accountFingerprint: Buffer | null;
  items: Map<string, Buffer>;
  files: FileRow[];
  /** The account object's blocks, when picked. */
  account: CopyBlock[] | null;
  /** Each picked item's blocks. */
  itemBlocks: Map<string, CopyBlock[]>;
  /** Bytes this account's reads took out of the database, for the egress estimate. */
  bytes: number;
};

// Each read may be given the time left before the run's hard stop
// (`withinMs`): its statements stop there (`statement_timeout`), and in case
// the connection stalls the call is cut off there too, the connection ended,
// and it answers `deadline`. The connection is then gone for good: the run is
// stopping. With none, the role's own 120-second limit applies.
export type BackupDatabase = {
  /** Every live account with when a run last finished it and when one of its items was last deleted, and every departed one. */
  accounts(withinMs?: number): Promise<AccountState[]>;
  /** The newest migration applied, for the snapshot. */
  newestMigration(withinMs?: number): Promise<string>;
  /** One account, in one transaction: the fingerprints, then the rows `pick` asks for. */
  readAccount(userId: string, pick: (found: { account: Buffer; items: Map<string, Buffer> }) => Pick, withinMs?: number): Promise<AccountRead>;
  /**
   * The listed triggers on the sign-in service's and storage's tables, as
   * the catalog holds them (USE-246). Cut off at `withinMs`, it answers
   * `deadline` and leaves the connection open, for the rest of the run.
   */
  triggers(withinMs?: number): Promise<TriggerRow[]>;
  close(): Promise<void>;
};

/**
 * The trigger check's one statement. Its only parameter is the list's names.
 * It joins the catalog by name and never turns a name into a table
 * (`'auth.users'::regclass` needs a right on the schema), so it needs no
 * right on `auth` or `storage`: Postgres lets every role read these rows.
 * Run with an empty search path, `pg_get_triggerdef` names every table and
 * function in full.
 */
export const TRIGGERS_STATEMENT = `select n.nspname as schema, c.relname as table, t.tgname as name,
       pg_catalog.pg_get_triggerdef(t.oid) as definition, t.tgenabled::text as enabled
  from pg_catalog.pg_trigger t
  join pg_catalog.pg_class c on c.oid = t.tgrelid
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
 where n.nspname in ('auth', 'storage') and not t.tgisinternal and t.tgname = any ($1::text[])`;

/** The role's own limit on a statement (its `statement_timeout`), which a read given less time lowers. */
const STATEMENT_LIMIT_MS = 120_000;

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

function uuidLiteral(value: string): string {
  // COPY takes no parameters, so an id is checked before it is written into a statement.
  if (!UUID.test(value)) throw new DumpError("db");
  return `'${value}'`;
}

type Sql = postgres.Sql | postgres.TransactionSql;

async function copyOut(sql: Sql, statement: string): Promise<string> {
  const stream = await sql.unsafe(statement).readable();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

/** The non-generated columns of each table the backup reads, in order, from the catalog. */
async function readColumns(tx: Sql): Promise<Map<string, string[]>> {
  const rows = await tx<{ schema: string; table: string; column: string }[]>`
    select n.nspname as schema, c.relname as table, a.attname as column
      from pg_catalog.pg_attribute a
      join pg_catalog.pg_class c on c.oid = a.attrelid
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where ((n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition)
            or (n.nspname = 'auth' and c.relkind = 'r' and c.relname in ('users', 'identities', 'mfa_factors')))
       and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
     order by n.nspname, c.relname, a.attnum`;
  const columns = new Map<string, string[]>();
  for (const row of rows) {
    const key = `${row.schema}.${row.table}`;
    columns.set(key, [...(columns.get(key) ?? []), row.column]);
  }
  const known = new Set<string>([...ACCOUNT_TABLES, ...Object.keys(ITEM_TABLES), ...EXCLUDED_TABLES]);
  for (const key of columns.keys()) {
    if (key.startsWith("public.") && !known.has(key.slice("public.".length))) throw new DumpError("unknown_table");
  }
  for (const table of [...ACCOUNT_TABLES, ...Object.keys(ITEM_TABLES)]) {
    if (!columns.has(`public.${table}`)) throw new DumpError("db");
  }
  for (const source of AUTH_SOURCES) {
    if (!columns.has(`auth.${source.table}`)) throw new DumpError("db");
  }
  return columns;
}

/** Fixed settings for the transaction, so every row's text is the same whatever the session's, and its statements' limit. */
async function settle(tx: Sql, withinMs: number | undefined): Promise<void> {
  // A bound parameter can't follow SET; set_config takes one. Never 0, which is no limit.
  const limit = Math.max(1, Math.min(STATEMENT_LIMIT_MS, Math.floor(withinMs ?? STATEMENT_LIMIT_MS)));
  await tx`select set_config('statement_timeout', ${String(limit)}, true)`;
  await tx`set local row_security = off`;
  await tx`set local lock_timeout = '5s'`;
  await tx`set local timezone = 'UTC'`;
  await tx`set local datestyle = 'ISO, YMD'`;
  await tx`set local intervalstyle = 'postgres'`;
  await tx`set local extra_float_digits = 3`;
  await tx`set local bytea_output = 'hex'`;
}

export function openBackupDatabase(setting: Extract<DatabaseSetting, { status: "ok" }>): BackupDatabase {
  const loopback = LOOPBACK.has(setting.host);
  const sql = postgres({
    host: setting.host,
    port: setting.port,
    database: setting.database,
    username: setting.username,
    password: setting.password,
    ssl: setting.ca ? { ca: setting.ca, rejectUnauthorized: true } : loopback ? false : "verify-full",
    // One connection: the role may hold two, and a run needs one.
    max: 1,
    connect_timeout: 15,
    idle_timeout: 30,
    query_timeout: 120,
    connection: { application_name: "tuckaway-backup" },
    onnotice: () => {},
    debug: false,
  });

  /**
   * `read`, in a read-only transaction whose statements stop at `withinMs`,
   * and cut off there itself. A refused login is `auth`, a cut-off
   * `deadline`, any other failure `db`. A cut-off ends the connection, as the
   * run is stopping, unless `keep`: the trigger check's own limit is not the
   * run's, and its statement stops at the same time on the server.
   */
  async function bounded<T>(withinMs: number | undefined, read: () => Promise<T>, { keep = false } = {}): Promise<T> {
    if (withinMs !== undefined && withinMs <= 0) throw new DumpError("deadline");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cutOff = false;
    const stop =
      withinMs === undefined
        ? null
        : new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              cutOff = true;
              // Ends the statement too, rather than leave it running for the role's 120 seconds.
              if (!keep) sql.end({ timeout: 0 }).catch(() => {});
              reject(new DumpError("deadline"));
            }, withinMs);
          });
    try {
      return await (stop ? Promise.race([read(), stop]) : read());
    } catch (error) {
      if (cutOff) throw new DumpError("deadline");
      if (error instanceof DumpError) throw error;
      if (refusedLogin(error)) throw new DumpError("auth");
      // The statement limit was the time left, and Postgres reached it first.
      if (withinMs !== undefined && withinMs < STATEMENT_LIMIT_MS && (error as { code?: unknown } | null)?.code === "57014") throw new DumpError("deadline");
      throw new DumpError("db");
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async accounts(withinMs) {
      return bounded(withinMs, () =>
        sql.begin("read only", async (tx) => {
          await settle(tx, withinMs);
          // Every column, so the list from before USE-178's migration is read too.
          // Unprepared: a run reads the list twice on one connection, and
          // Postgres refuses a prepared statement whose columns changed (0A000),
          // so a run going on at the owner's push would fail its second read.
          return accountStates(await tx<Record<string, unknown>[]>`select * from backup.accounts()`.simple());
        }),
      );
    },

    async newestMigration(withinMs) {
      return bounded(withinMs, () =>
        sql.begin("read only", async (tx) => {
          await settle(tx, withinMs);
          const [row] = await tx<{ version: string | null }[]>`select max(version) as version from supabase_migrations.schema_migrations`;
          if (!row?.version || !/^[0-9]{14}$/.test(row.version)) throw new DumpError("db");
          return row.version;
        }),
      );
    },

    async readAccount(userId, pick, withinMs) {
      const account = uuidLiteral(userId);
      return bounded(withinMs, () =>
        sql.begin("isolation level repeatable read read only", async (tx) => {
          await settle(tx, withinMs);
          let bytes = 0;
          const [found] = await tx<{ fingerprint: Buffer | null }[]>`select backup.account_fingerprint(${userId}::uuid) as fingerprint`;
          const accountFingerprint = found?.fingerprint ?? null;
          const read: AccountRead = { accountFingerprint, items: new Map(), files: [], account: null, itemBlocks: new Map(), bytes: 0 };
          if (!accountFingerprint) return read;

          const items = await tx<{ item_id: string; fingerprint: Buffer }[]>`select item_id, fingerprint from backup.item_fingerprints(${userId}::uuid)`;
          for (const row of items) read.items.set(row.item_id, row.fingerprint);
          const files = await tx<{ item_id: string; path: string; size: string; fingerprint: Buffer }[]>`
            select item_id, path, size::text as size, fingerprint from backup.files(${userId}::uuid)`;
          read.files = files.map((row) => ({ itemId: row.item_id, path: row.path, size: Number(row.size), fingerprint: row.fingerprint }));
          bytes += 64 * (1 + items.length) + files.reduce((sum, row) => sum + 64 + row.path.length, 0);

          const chosen = pick({ account: accountFingerprint, items: read.items });
          const wanted = chosen.items.filter((id) => read.items.has(id));
          if (!chosen.account && wanted.length === 0) return { ...read, bytes };

          const columns = await readColumns(tx);
          const list = (key: string) => (columns.get(key) ?? []).map(quoteIdent).join(", ");

          if (chosen.account) {
            const blocks: CopyBlock[] = [];
            for (const source of AUTH_SOURCES) {
              const key = `auth.${source.table}`;
              const data = await copyOut(tx, `copy (select ${list(key)} from ${source.reader}(${account}::uuid)) to stdout`);
              bytes += Buffer.byteLength(data);
              blocks.push({ table: key, columns: columns.get(key)!, data });
            }
            for (const table of ACCOUNT_TABLES) {
              const key = `public.${table}`;
              const data = await copyOut(tx, `copy (select ${list(key)} from public.${quoteIdent(table)} where user_id = ${account}::uuid) to stdout`);
              bytes += Buffer.byteLength(data);
              blocks.push({ table: key, columns: columns.get(key)!, data });
            }
            read.account = blocks;
          }

          if (wanted.length > 0) {
            for (const id of wanted) uuidLiteral(id);
            const ids = `'{${wanted.join(",")}}'::uuid[]`;
            for (const id of wanted) read.itemBlocks.set(id, []);
            for (const [table, keyColumn] of Object.entries(ITEM_TABLES) as [ItemTable, string][]) {
              const key = `public.${table}`;
              const tableColumns = columns.get(key)!;
              const selected = tableColumns.map((column) => `t.${quoteIdent(column)}`).join(", ");
              // The item's id first, so each line can be given to its item.
              const data = await copyOut(
                tx,
                `copy (select t.${quoteIdent(keyColumn)}, ${selected} from public.${quoteIdent(table)} t where t.user_id = ${account}::uuid and t.${quoteIdent(keyColumn)} = any (${ids})) to stdout`,
              );
              bytes += Buffer.byteLength(data);
              const byItem = new Map<string, string[]>();
              for (const line of data.split("\n")) {
                if (line === "") continue;
                const tab = line.indexOf("\t");
                const id = line.slice(0, tab);
                if (tab !== 36 || !read.itemBlocks.has(id)) throw new DumpError("db");
                byItem.set(id, [...(byItem.get(id) ?? []), line.slice(tab + 1)]);
              }
              for (const id of wanted) {
                const lines = byItem.get(id) ?? [];
                read.itemBlocks.get(id)!.push({ table: key, columns: tableColumns, data: lines.map((line) => `${line}\n`).join("") });
              }
            }
          }
          return { ...read, bytes };
        }),
      );
    },

    async triggers(withinMs) {
      const names = EXPECTED_TRIGGERS.map((trigger) => trigger.name);
      return bounded(
        withinMs,
        () =>
          sql.begin("read only", async (tx) => {
            await settle(tx, withinMs);
            await tx`set local search_path = ''`;
            const rows = await tx.unsafe<TriggerRow[]>(TRIGGERS_STATEMENT, [names]);
            return rows.map((row) => {
              const fields = [row.schema, row.table, row.name, row.definition, row.enabled];
              if (!fields.every((field) => typeof field === "string")) throw new DumpError("db");
              return { schema: row.schema, table: row.table, name: row.name, definition: row.definition, enabled: row.enabled };
            });
          }),
        { keep: true },
      );
    },

    async close() {
      await sql.end({ timeout: 5 }).catch(() => {});
    },
  };
}
