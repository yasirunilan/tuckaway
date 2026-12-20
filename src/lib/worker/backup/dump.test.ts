import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ACCOUNT_TABLES, AUTH_SOURCES, DATABASE_URL_SETTING, EXCLUDED_TABLES, ITEM_TABLES, readDatabaseSetting } from "./dump";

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
