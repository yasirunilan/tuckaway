import { randomBytes } from "node:crypto";

import { generateHybridIdentity, generateX25519Identity, identityToRecipient } from "age-encryption";
import { beforeAll, describe, expect, it } from "vitest";

import { backupsKept } from "@/lib/backups-kept";

import { readBackupConfig, SETTING_CODES } from "./config";

// The backup's settings, read from a made-up environment. Every value here is
// made up; none is a real key, address or password.

const PASSWORD = "made-up-password-0123456789";
const DATABASE = `postgresql://tuckaway_backup.madeupref:${PASSWORD}@aws-0-us-east-1.pooler.example.com:5432/postgres`;
const KEY_ID = "005madeupkeyid0000000001";
const KEY = "K005MadeUpApplicationKeyValue0";
const BUCKET = "tuckaway-backups-test01";
const PING = "https://hc-ping.example.com/made-up-check";

let recipient: string;
let hybrid: string;
beforeAll(async () => {
  recipient = await identityToRecipient(await generateX25519Identity());
  hybrid = await identityToRecipient(await generateHybridIdentity());
});

function settings(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    BACKUP_DATABASE_URL: DATABASE,
    BACKUP_B2_KEY_ID: KEY_ID,
    BACKUP_B2_KEY: KEY,
    BACKUP_B2_BUCKET: BUCKET,
    BACKUP_AGE_RECIPIENT: recipient,
    BACKUP_HEALTHCHECK_URL: PING,
    ...overrides,
  };
}

describe("the backup's settings", () => {
  it("answer not_configured when none is set, or all are blank", () => {
    expect(readBackupConfig({})).toEqual({ status: "not_configured" });
    expect(readBackupConfig(Object.fromEntries(Object.keys(SETTING_CODES).map((name) => [name, "  "])))).toEqual({ status: "not_configured" });
    // Other settings do not count.
    expect(readBackupConfig({ CRON_SECRET: "x".repeat(40), VERCEL: "1" })).toEqual({ status: "not_configured" });
  });

  it("read a full B2 set-up", () => {
    const answer = readBackupConfig(settings({ VERCEL: "1", VERCEL_GIT_COMMIT_SHA: "ABC1234DEF" }));

    expect(answer).toEqual({
      status: "ok",
      config: {
        store: { kind: "b2", keyId: KEY_ID, key: KEY, bucket: BUCKET },
        database: { status: "ok", host: "aws-0-us-east-1.pooler.example.com", port: 5432, database: "postgres", username: "tuckaway_backup.madeupref", password: PASSWORD, ca: null },
        recipient,
        ping: new URL(PING),
        commit: "abc1234def",
      },
    });
  });

  it("take a post-quantum age recipient too", () => {
    expect(readBackupConfig(settings({ BACKUP_AGE_RECIPIENT: hybrid })).status).toBe("ok");
  });

  // USE-335: both kinds `age-keygen -o` makes. Today's age makes the post-quantum
  // kind, whose public half is 1,959 characters; an older one, or -pq=false, the classic.
  it("take each kind age-keygen makes, at the length it prints", () => {
    expect([hybrid.length, hybrid.startsWith("age1pq1")]).toEqual([1959, true]);
    expect([recipient.length, recipient.startsWith("age1")]).toEqual([62, true]);
    for (const key of [hybrid, recipient]) expect(readBackupConfig(settings({ BACKUP_AGE_RECIPIENT: key }))).toMatchObject({ status: "ok", config: { recipient: key } });
  });

  describe("refuse an age recipient that isn't one, naming the setting and never the value (USE-335)", () => {
    /** `key` with its character at `at` changed to another that bech32 allows, so only the checksum can tell. */
    const changed = (key: string, at: number) => key.slice(0, at) + (key[at] === "q" ? "p" : "q") + key.slice(at + 1);
    const forms: [string, () => Promise<string>][] = [
      ["the post-quantum key with one character changed", async () => changed(hybrid, 1000)],
      ["the post-quantum key with its last character changed", async () => changed(hybrid, hybrid.length - 1)],
      ["the post-quantum key cut by one character", async () => hybrid.slice(0, -1)],
      ["the post-quantum key cut at 1,000 characters", async () => hybrid.slice(0, 1000)],
      ["the post-quantum key with a space inside", async () => `${hybrid.slice(0, 900)} ${hybrid.slice(900)}`],
      ["the post-quantum key with a line break inside", async () => `${hybrid.slice(0, 900)}\n${hybrid.slice(900)}`],
      ["the key file's comment line", async () => `# public key: ${hybrid}`],
      ["age-keygen's own line", async () => `Public key: ${hybrid}`],
      ["the classic key with age-keygen's label", async () => `Public key: ${recipient}`],
      ["a post-quantum private key", () => generateHybridIdentity()],
      ["a classic private key", () => generateX25519Identity()],
      ["an SSH public key", async () => `ssh-ed25519 ${Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from("ssh-ed25519"), Buffer.from([0, 0, 0, 32]), randomBytes(32)]).toString("base64")}`],
      ["a tagged recipient", async () => `age1tag1${hybrid.slice(7, 66)}`],
    ];

    it.each(forms)("%s", async (_name, make) => {
      const value = await make();
      const answer = readBackupConfig(settings({ BACKUP_AGE_RECIPIENT: value }));

      expect(answer).toEqual({ status: "config_error", setting: "age_recipient" });
      const text = JSON.stringify(answer);
      for (let at = 0; at + 16 <= value.length; at += 1) expect(text).not.toContain(value.slice(at, at + 16));
    });
  });

  it.each([
    ["the database address alone missing", { BACKUP_DATABASE_URL: "" }, "database_url"],
    ["a database address that is not postgres", { BACKUP_DATABASE_URL: "https://example.com/postgres" }, "database_url"],
    ["a database address without a password", { BACKUP_DATABASE_URL: "postgresql://tuckaway_backup@db.example.com:5432/postgres" }, "database_url"],
    ["a database user with postgres. in front of the role (USE-216)", { BACKUP_DATABASE_URL: DATABASE.replace("tuckaway_backup.", "postgres.tuckaway_backup.") }, "database_url"],
    ["Supabase's own database user, copied unchanged (USE-216)", { BACKUP_DATABASE_URL: DATABASE.replace("tuckaway_backup.", "postgres.") }, "database_url"],
    ["this computer's database, on Vercel", { BACKUP_DATABASE_URL: `postgresql://tuckaway_backup:${PASSWORD}@127.0.0.1:54322/postgres`, VERCEL: "1" }, "database_url"],
    ["a certificate that is not PEM", { BACKUP_DATABASE_CA: "not a certificate" }, "database_ca"],
    ["a key id of the wrong form", { BACKUP_B2_KEY_ID: "short" }, "store_key_id"],
    ["a key with a space in it", { BACKUP_B2_KEY: "K005 made up key value 0123" }, "store_key"],
    ["no key", { BACKUP_B2_KEY: "" }, "store_key"],
    ["a bucket name B2 reserves", { BACKUP_B2_BUCKET: "b2-tuckaway" }, "store_bucket"],
    ["a bucket name with a dot", { BACKUP_B2_BUCKET: "tuckaway.backups" }, "store_bucket"],
    ["an age recipient with a wrong checksum", { BACKUP_AGE_RECIPIENT: "age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq" }, "age_recipient"],
    ["no alert address with B2", { BACKUP_HEALTHCHECK_URL: "" }, "healthcheck_url"],
    ["an alert address over http", { BACKUP_HEALTHCHECK_URL: "http://hc-ping.example.com/x" }, "healthcheck_url"],
    ["an alert address with a password in it", { BACKUP_HEALTHCHECK_URL: "https://user:pw@hc-ping.example.com/x" }, "healthcheck_url"],
  ])("name the setting, and never its value, for %s", (_name, overrides, code) => {
    const answer = readBackupConfig(settings(overrides));

    expect(answer).toEqual({ status: "config_error", setting: code });
    const text = JSON.stringify(answer);
    for (const value of [PASSWORD, KEY, KEY_ID, BUCKET, PING, "madeupref", "pooler.example.com"]) expect(text).not.toContain(value);
  });

  it("name the setting, and never its value, for an age private key in place of the public one", async () => {
    // Made at run time, so no key is ever written into the repository.
    const identity = await generateX25519Identity();
    expect(identity.startsWith("AGE-SECRET-KEY-1")).toBe(true);
    const answer = readBackupConfig(settings({ BACKUP_AGE_RECIPIENT: identity }));

    expect(answer).toEqual({ status: "config_error", setting: "age_recipient" });
    expect(JSON.stringify(answer)).not.toContain(identity);
  });

  it("refuse the drill's folder store outside `next dev`, on Vercel, and for a relative folder", () => {
    const drill = settings({ BACKUP_B2_KEY_ID: "", BACKUP_B2_KEY: "", BACKUP_B2_BUCKET: "", BACKUP_HEALTHCHECK_URL: "", BACKUP_FAKE_STORE_DIR: "/tmp/tuckaway-drill" });

    expect(readBackupConfig(drill, true)).toMatchObject({ status: "ok", config: { store: { kind: "fake", dir: "/tmp/tuckaway-drill" }, ping: null } });
    expect(readBackupConfig(drill, false)).toEqual({ status: "config_error", setting: "fake_store" });
    expect(readBackupConfig({ ...drill, VERCEL: "1" }, true)).toEqual({ status: "config_error", setting: "fake_store" });
    expect(readBackupConfig({ ...drill, BACKUP_FAKE_STORE_DIR: "drill" }, true)).toEqual({ status: "config_error", setting: "fake_store" });
  });

  it("leave the commit out when it is not one", () => {
    const answer = readBackupConfig(settings({ VERCEL_GIT_COMMIT_SHA: "not a commit" }));
    expect(answer).toMatchObject({ status: "ok", config: { commit: null } });
  });
});

describe("whether backups are kept, for the wording on the deletion screens", () => {
  it("is true once the bucket and the age key are set, and false otherwise", () => {
    expect(backupsKept({ BACKUP_B2_BUCKET: BUCKET, BACKUP_AGE_RECIPIENT: "age1x" })).toBe(true);
    expect(backupsKept({ BACKUP_B2_BUCKET: BUCKET })).toBe(false);
    expect(backupsKept({ BACKUP_AGE_RECIPIENT: "age1x" })).toBe(false);
    expect(backupsKept({ BACKUP_B2_BUCKET: " ", BACKUP_AGE_RECIPIENT: " " })).toBe(false);
    expect(backupsKept({})).toBe(false);
  });
});
