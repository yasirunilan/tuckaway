import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { poolerError, RECORDED, startFakePostgres, type FakePostgres, type Refusal } from "../../../../tests/fake-postgres";
import { accountStates, ACCOUNT_TABLES, AUTH_SOURCES, DATABASE_URL_SETTING, DumpError, EXCLUDED_TABLES, ITEM_TABLES, openBackupDatabase, readDatabaseSetting, TRIGGERS_STATEMENT } from "./dump";

// The backup's database settings and lists, and how it reads a refused
// login. Reading the database itself, as the read-only role, and the real
// database's refusals, are tests/db/backup.test.ts.

const SRC = path.resolve(import.meta.dirname, "../../../");
const README = readFileSync(path.resolve(SRC, "../README.md"), "utf8");

// Made up: no real project's ref. The password is made up at run time.
const REF = "madeupref";
const PASSWORD = `made-up-${randomBytes(12).toString("hex")}`;

function sources(folder: string, found: { file: string; text: string }[] = []) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const at = path.join(folder, entry.name);
    if (entry.isDirectory()) sources(at, found);
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) found.push({ file: path.relative(SRC, at).split(path.sep).join("/"), text: readFileSync(at, "utf8") });
  }
  return found;
}

describe("the backup's database address", () => {
  it("is read in dump.ts alone: no other module in src/ names the setting", () => {
    const naming = sources(SRC)
      .filter(({ text }) => text.includes(DATABASE_URL_SETTING))
      .map(({ file }) => file);
    expect(naming).toEqual(["lib/worker/backup/dump.ts"]);
  });

  it("gives the host, port, database, user and password, and nothing else from the address", () => {
    const setting = readDatabaseSetting({ BACKUP_DATABASE_URL: "postgres://tuckaway_backup.ref:p%40ss@pooler.example.com:6543/postgres?sslmode=disable&sslrootcert=/etc/passwd" }, true);
    expect(setting).toEqual({ status: "ok", host: "pooler.example.com", port: 6543, database: "postgres", username: "tuckaway_backup.ref", password: "p@ss", ca: null });
  });

  it("takes this computer's database off Vercel only", () => {
    const local = { BACKUP_DATABASE_URL: "postgresql://tuckaway_backup:made-up@127.0.0.1:54322/postgres" };
    expect(readDatabaseSetting(local, false)).toMatchObject({ status: "ok", host: "127.0.0.1", port: 54322 });
    expect(readDatabaseSetting(local, true)).toEqual({ status: "wrong", setting: "BACKUP_DATABASE_URL" });
    expect(readDatabaseSetting({ BACKUP_DATABASE_URL: "postgresql://tuckaway_backup:made-up@localhost/postgres" }, true)).toEqual({ status: "wrong", setting: "BACKUP_DATABASE_URL" });
  });

  it("takes a root certificate in PEM form only", () => {
    const base = { BACKUP_DATABASE_URL: "postgresql://tuckaway_backup:p@db.example.com/postgres" };
    const pem = "-----BEGIN CERTIFICATE-----\r\nMIIBmadeup\r\n-----END CERTIFICATE-----";
    expect(readDatabaseSetting({ ...base, BACKUP_DATABASE_CA: pem }, true)).toMatchObject({ status: "ok", ca: "-----BEGIN CERTIFICATE-----\nMIIBmadeup\n-----END CERTIFICATE-----" });
    expect(readDatabaseSetting({ ...base, BACKUP_DATABASE_CA: "/etc/ssl/cert.pem" }, true)).toEqual({ status: "wrong", setting: "BACKUP_DATABASE_CA" });
  });

  it.each(["", "  "])("is unset when blank (%j)", (value) => {
    expect(readDatabaseSetting({ BACKUP_DATABASE_URL: value }, true)).toEqual({ status: "unset" });
  });

  it.each([
    "mysql://tuckaway_backup:p@db.example.com/postgres",
    "postgresql://tuckaway_backup@db.example.com/postgres",
    "postgresql://:p@db.example.com/postgres",
    "postgresql://tuckaway_backup:p@db.example.com/",
    "postgresql://tuckaway_backup:p@db.example.com/a/b",
    "postgresql://tuckaway_backup:p%ZZ@db.example.com/postgres",
    "postgresql://tuckaway_backup:p@db.example.com/postgres%ZZ",
    "not an address",
  ])("refuses %s", (value) => {
    expect(readDatabaseSetting({ BACKUP_DATABASE_URL: value }, false)).toEqual({ status: "wrong", setting: "BACKUP_DATABASE_URL" });
  });
});

describe("the backup's database user (USE-216)", () => {
  const pooler = (user: string) => `postgresql://${user}:${PASSWORD}@aws-0-us-east-1.pooler.example.com:5432/postgres`;

  it.each([
    ["the session pooler's, with the project's ref", pooler(`tuckaway_backup.${REF}`), true],
    ["a direct address's, the role alone", `postgresql://tuckaway_backup:${PASSWORD}@db.${REF}.example.com:5432/postgres`, true],
    ["the restore drill's local one, off Vercel", `postgresql://tuckaway_backup:${PASSWORD}@127.0.0.1:54322/postgres`, false],
  ])("is taken as %s", (_name, address, onVercel) => {
    const user = decodeURIComponent(new URL(address).username);
    expect(readDatabaseSetting({ BACKUP_DATABASE_URL: address }, onVercel)).toMatchObject({ status: "ok", username: user, password: PASSWORD });
  });

  it.each([
    ["postgres. in front of it, the 21 December 2026 mistake", `postgres.tuckaway_backup.${REF}`],
    ["Supabase's own user from the Connect dialog, unchanged", `postgres.${REF}`],
    ["the project's superuser alone", "postgres"],
    ["two parts after the dot", `tuckaway_backup.${REF}.${REF}`],
    ["nothing after the dot", "tuckaway_backup."],
    ["two dots", `tuckaway_backup..${REF}`],
    ["another role", `tuckaway_reader.${REF}`],
    ["the role with more on its name", `tuckaway_backup_x.${REF}`],
    ["the role in capitals", `TUCKAWAY_BACKUP.${REF}`],
    ["a broken percent sign", `tuckaway_backup.${REF}%ZZ`],
  ])("is refused, as the address, with %s", (_name, user) => {
    for (const onVercel of [true, false]) {
      const answer = readDatabaseSetting({ BACKUP_DATABASE_URL: pooler(user) }, onVercel);
      expect(answer).toEqual({ status: "wrong", setting: "BACKUP_DATABASE_URL" });
    }
  });

  it("takes each address the README gives for it, its placeholders filled", () => {
    // The settings table and "Setting it up" give the pooler's; "The restore drill" gives this computer's.
    const addresses = [...README.matchAll(/postgresql:\/\/tuckaway_backup(?:[^\s`"<]|<[^>]*>)*/g)].map(([found]) => found).filter((found) => /:<[^>]*password[^>]*>@/.test(found));
    expect(addresses.length).toBeGreaterThanOrEqual(3);
    expect(addresses.some((found) => found.includes("@127.0.0.1:"))).toBe(true);
    for (const found of addresses) {
      const address = found
        .replaceAll("<project ref>", REF)
        .replace(/<[^>]*password[^>]*>/, PASSWORD)
        .replace("<pooler host>", "aws-0-us-east-1.pooler.example.com")
        .replace(/<[^>]*port[^>]*>/, "54322");
      expect(address, found).not.toMatch(/[<>]/);
      const local = address.includes("@127.0.0.1:");
      expect(readDatabaseSetting({ BACKUP_DATABASE_URL: address }, !local), found).toMatchObject({ status: "ok", password: PASSWORD });
    }
  });
});

describe("a login the database or the pooler refuses (USE-216)", () => {
  const servers: FakePostgres[] = [];
  afterEach(async () => {
    for (const server of servers.splice(0)) await server.close();
  });

  /** The run's first read, the list of accounts, as `user` against a server that answers with `refusal`: what it threw, and what the server was sent. */
  async function listAs(user: string, refusal: Refusal) {
    const server = await startFakePostgres(refusal);
    servers.push(server);
    const reader = openBackupDatabase({ status: "ok", host: "127.0.0.1", port: server.port, database: "postgres", username: user, password: PASSWORD, ca: null });
    const thrown: unknown = await reader.accounts(30_000).then(
      () => null,
      (error: unknown) => error,
    );
    await reader.close();
    return { thrown, startups: server.startups };
  }

  const POOLED = `tuckaway_backup.${REF}`;

  it.each([
    ["the database, for a wrong password", "tuckaway_backup", RECORDED.databasePassword("tuckaway_backup")],
    ["the database, for the role as the migration makes it, with no password", "tuckaway_backup", RECORDED.databasePassword("tuckaway_backup")],
    ["the database, for a user it doesn't know: the pooler's on a direct address", POOLED, RECORDED.databasePassword(POOLED)],
    ["the database, after the right password, for a role that may not log in", "tuckaway_backup", RECORDED.databaseNoLogin("tuckaway_backup", PASSWORD)],
    ["the pooler, for a wrong password", POOLED, RECORDED.poolerPassword("tuckaway_backup")],
    ["the pooler, for the role as the migration makes it, or none in the project", POOLED, RECORDED.poolerNoRole()],
    ["the pooler, for a role that can log in but has no password", POOLED, RECORDED.poolerNoPassword()],
    ["the pooler, for a ref that names no project", POOLED, RECORDED.poolerNoProject(POOLED)],
    ["the pooler, for a user name with no ref", "tuckaway_backup", RECORDED.poolerNoRef()],
  ])("is auth from %s, and keeps nothing it said", async (_name, user, refusal) => {
    const { thrown, startups } = await listAs(user, refusal);

    // It reached the server, as the backup.
    expect(startups).toEqual([expect.objectContaining({ user, database: "postgres", application_name: "tuckaway-backup" })]);
    expect(thrown).toBeInstanceOf(DumpError);
    // A fixed code alone: nothing of the server's words, the user, the ref or the password.
    expect({ ...(thrown as DumpError) }).toEqual({ code: "auth", name: "DumpError" });
    expect((thrown as DumpError).message).toBe("backup database auth");
    expect((thrown as DumpError).cause).toBeUndefined();
  });

  it.each([
    // Supavisor's message when its look-up of the role can't reach the database (its AuthQueryError, connection_failed).
    ["the pooler, unable to reach the database to look the role up", POOLED, { after: "first", error: poolerError("XX000", "(EAUTHQUERY) auth_query connection failed") } as Refusal],
    ["the database, after the right password, for a database that doesn't exist", "tuckaway_backup", RECORDED.databaseMissing("postgres", PASSWORD)],
  ])("stays db from %s", async (_name, user, refusal) => {
    const { thrown, startups } = await listAs(user, refusal);

    expect(startups).toHaveLength(1);
    expect({ ...(thrown as DumpError) }).toEqual({ code: "db", name: "DumpError" });
  });
});

describe("the tables backed up", () => {
  it("are listed once each, with the column that names the item for each item table", () => {
    const all = [...ACCOUNT_TABLES, ...Object.keys(ITEM_TABLES), ...EXCLUDED_TABLES];
    expect(new Set(all).size).toBe(all.length);
    expect(ITEM_TABLES).toEqual({ items: "id", item_content: "item_id", item_embeddings: "item_id", jobs: "item_id", image_cleanups: "item_id" });
    // That every public table is on a list is checked against the database (tests/db/backup.test.ts).
    expect(all).toHaveLength(12);
  });

  it("include the sign-in rows, read through the backup schema's functions only", () => {
    expect(AUTH_SOURCES.map((source) => source.reader)).toEqual(["backup.auth_user", "backup.auth_identities", "backup.auth_factors"]);
  });
});

describe("the account list (USE-178)", () => {
  const A = "00000000-0000-4000-8000-00000000000a";
  const B = "00000000-0000-4000-8000-00000000000b";
  const checked = new Date(Date.UTC(2026, 11, 18, 1, 20));
  const deleted = new Date(Date.UTC(2026, 11, 18, 3, 5));

  it("reads when one of an account's items was last deleted into deletedAt", () => {
    expect(
      accountStates([
        { user_id: A, departed: false, checked_at: checked, deleted_at: deleted },
        { user_id: B, departed: true, checked_at: null, deleted_at: null },
      ]),
    ).toEqual([
      { userId: A, departed: false, checkedAt: checked.getTime(), deletedAt: deleted.getTime() },
      { userId: B, departed: true, checkedAt: null, deletedAt: null },
    ]);
  });

  it("reads the list from before USE-178's migration, which has no deleted_at, as no deletion", () => {
    // From the deploy until the owner pushes the migration, the run meets this shape.
    expect(accountStates([{ user_id: A, departed: false, checked_at: checked }])).toEqual([{ userId: A, departed: false, checkedAt: checked.getTime(), deletedAt: null }]);
    expect(accountStates([{ user_id: A, departed: false, checked_at: null, deleted_at: null }])).toEqual([{ userId: A, departed: false, checkedAt: null, deletedAt: null }]);
  });

  it.each([
    ["an id that is not one", { user_id: "not-an-id", departed: false, checked_at: null }],
    ["no id", { departed: false, checked_at: null }],
    ["no flag", { user_id: A, checked_at: null }],
    ["a time that is not a date", { user_id: A, departed: false, checked_at: "2026-12-18" }],
    ["a deletion time that is not a date", { user_id: A, departed: false, checked_at: null, deleted_at: 5 }],
  ])("fails with db on a row with %s", (_what, row) => {
    expect(() => accountStates([row])).toThrow(DumpError);
    try {
      accountStates([row]);
    } catch (error) {
      expect((error as DumpError).code).toBe("db");
    }
  });

  it("is read with select *, unprepared, and no statement names deleted_at, so either shape of backup.accounts() works", () => {
    const text = readFileSync(path.join(SRC, "lib/worker/backup/dump.ts"), "utf8");
    const statements = text.match(/`[^`]*`/g) ?? [];
    expect(statements.filter((statement) => statement.includes("backup.accounts()"))).toEqual(["`select * from backup.accounts()`"]);
    // Prepared, a run going on at the push would fail its second read (tests/db/backup.test.ts shows it).
    expect(text).toContain("`select * from backup.accounts()`.simple()");
    // Named, it would fail with 42703 on the list from before the migration, and so would every run until the push.
    expect(statements.filter((statement) => statement.includes("deleted_at"))).toEqual([]);
  });
});

describe("the trigger check's statement (USE-246)", () => {
  it("reads the catalog alone, by name, with the list's names as its only parameter", () => {
    expect(TRIGGERS_STATEMENT).toBe(`select n.nspname as schema, c.relname as table, t.tgname as name,
       pg_catalog.pg_get_triggerdef(t.oid) as definition, t.tgenabled::text as enabled
  from pg_catalog.pg_trigger t
  join pg_catalog.pg_class c on c.oid = t.tgrelid
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
 where n.nspname in ('auth', 'storage') and not t.tgisinternal and t.tgname = any ($1::text[])`);
    expect(TRIGGERS_STATEMENT.match(/\$\d+/g)).toEqual(["$1"]);
    expect([...TRIGGERS_STATEMENT.matchAll(/\b(?:from|join) ([a-z_.]+)/g)].map(([, table]) => table)).toEqual(["pg_catalog.pg_trigger", "pg_catalog.pg_class", "pg_catalog.pg_namespace"]);
    // No name turned into a table, which would need a right on its schema, and no table of auth or storage read.
    expect(TRIGGERS_STATEMENT).not.toMatch(/regclass|auth\.|storage\./);
  });
});
