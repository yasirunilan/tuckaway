import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { accountStates, ACCOUNT_TABLES, AUTH_SOURCES, DATABASE_URL_SETTING, DumpError, EXCLUDED_TABLES, ITEM_TABLES, readDatabaseSetting } from "./dump";

// The backup's database settings and lists. Reading the database itself, as
// the read-only role, is tests/db/backup.test.ts.

const SRC = path.resolve(import.meta.dirname, "../../../");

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
    const base = { BACKUP_DATABASE_URL: "postgresql://u:p@db.example.com/postgres" };
    const pem = "-----BEGIN CERTIFICATE-----\r\nMIIBmadeup\r\n-----END CERTIFICATE-----";
    expect(readDatabaseSetting({ ...base, BACKUP_DATABASE_CA: pem }, true)).toMatchObject({ status: "ok", ca: "-----BEGIN CERTIFICATE-----\nMIIBmadeup\n-----END CERTIFICATE-----" });
    expect(readDatabaseSetting({ ...base, BACKUP_DATABASE_CA: "/etc/ssl/cert.pem" }, true)).toEqual({ status: "wrong", setting: "BACKUP_DATABASE_CA" });
  });

  it.each(["", "  "])("is unset when blank (%j)", (value) => {
    expect(readDatabaseSetting({ BACKUP_DATABASE_URL: value }, true)).toEqual({ status: "unset" });
  });

  it.each([
    "mysql://u:p@db.example.com/postgres",
    "postgresql://u@db.example.com/postgres",
    "postgresql://:p@db.example.com/postgres",
    "postgresql://u:p@db.example.com/",
    "postgresql://u:p@db.example.com/a/b",
    "not an address",
  ])("refuses %s", (value) => {
    expect(readDatabaseSetting({ BACKUP_DATABASE_URL: value }, false)).toEqual({ status: "wrong", setting: "BACKUP_DATABASE_URL" });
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

  it("is read with select *, and no statement names deleted_at, so either shape of backup.accounts() works", () => {
    const text = readFileSync(path.join(SRC, "lib/worker/backup/dump.ts"), "utf8");
    const statements = text.match(/`[^`]*`/g) ?? [];
    expect(statements.filter((statement) => statement.includes("backup.accounts()"))).toEqual(["`select * from backup.accounts()`"]);
    // Named, it would fail with 42703 on the list from before the migration, and so would every run until the push.
    expect(statements.filter((statement) => statement.includes("deleted_at"))).toEqual([]);
  });
});
