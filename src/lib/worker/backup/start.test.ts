import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The wiring of one backup run: the settings decide what is read, the
// database connection is always closed, and a run that cannot start says so
// through the alert. The run itself is run.test.ts.

const runBackup = vi.hoisted(() => vi.fn());
const openBackupDatabase = vi.hoisted(() => vi.fn());
const createQueue = vi.hoisted(() => vi.fn());
const sendBackupPing = vi.hoisted(() => vi.fn());

vi.mock("./run", async (original) => ({ ...(await original<typeof import("./run")>()), runBackup }));
vi.mock("./dump", async (original) => ({ ...(await original<typeof import("./dump")>()), openBackupDatabase }));
vi.mock("./notify", async (original) => ({ ...(await original<typeof import("./notify")>()), sendBackupPing }));
vi.mock("../queue", () => ({ createQueue }));

import { FakeStore } from "./fake-store";
import { startBackupRun } from "./start";

const PASSWORD = "made-up-password-0123456789";
const DATABASE = `postgresql://tuckaway_backup.madeupref:${PASSWORD}@pooler.example.com:5432/postgres`;
const PING = "https://hc-ping.example.com/made-up-check";
const RESULT = { outcome: "ok", accounts: 1, departed: 0, left: 0, uploaded: 2, hidden: 0, strays: 0, repaired: 0, snapshot: true };

let recipient: string;
beforeAll(async () => {
  recipient = await identityToRecipient(await generateX25519Identity());
});

let lines: string[];
let database: { close: ReturnType<typeof vi.fn> };
const folders: string[] = [];

beforeEach(() => {
  lines = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    lines.push(line);
  });
  database = { close: vi.fn().mockResolvedValue(undefined) };
  openBackupDatabase.mockReset().mockReturnValue(database);
  runBackup.mockReset().mockResolvedValue(RESULT);
  createQueue.mockReset().mockReturnValue({ name: "the queue" });
  sendBackupPing.mockReset().mockResolvedValue("ok");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function b2Settings(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    BACKUP_DATABASE_URL: DATABASE,
    BACKUP_B2_KEY_ID: "005madeupkeyid0000000001",
    BACKUP_B2_KEY: "K005MadeUpApplicationKeyValue0",
    BACKUP_B2_BUCKET: "tuckaway-backups-test01",
    BACKUP_AGE_RECIPIENT: recipient,
    BACKUP_HEALTHCHECK_URL: PING,
    ...overrides,
  };
}

describe("a backup run", () => {
  it("with no backup settings, reads nothing, calls nothing and says not_configured", async () => {
    const result = await startBackupRun({});

    expect(result).toMatchObject({ outcome: "not_configured", accounts: 0, snapshot: false });
    for (const mock of [openBackupDatabase, createQueue, runBackup, sendBackupPing]) expect(mock).not.toHaveBeenCalled();
    expect(lines.map((line) => JSON.parse(line))).toEqual([expect.objectContaining({ event: "backup_run", outcome: "not_configured" })]);
  });

  it("with a setting wrong, names it, pings /fail when the alert's address is good, and reads nothing", async () => {
    const result = await startBackupRun(b2Settings({ BACKUP_B2_BUCKET: "b2-reserved" }));

    expect(result).toMatchObject({ outcome: "config_error", setting: "store_bucket" });
    expect(sendBackupPing).toHaveBeenCalledWith(new URL(PING), "fail", "config_error");
    expect(openBackupDatabase).not.toHaveBeenCalled();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ event: "backup_run", outcome: "config_error", setting: "store_bucket" });
    expect(lines[0]).not.toContain(PASSWORD);
  });

  it("with the alert's own address wrong, has nowhere to ping", async () => {
    const result = await startBackupRun(b2Settings({ BACKUP_HEALTHCHECK_URL: "http://hc-ping.example.com/x" }));

    expect(result).toMatchObject({ outcome: "config_error", setting: "healthcheck_url" });
    expect(sendBackupPing).not.toHaveBeenCalled();
  });

  it("without the Supabase settings, says so without the cause", async () => {
    createQueue.mockImplementation(() => {
      throw new Error(`missing ${PASSWORD}`);
    });

    const result = await startBackupRun(b2Settings());

    expect(result).toMatchObject({ outcome: "config_error", setting: "supabase" });
    expect(sendBackupPing).toHaveBeenCalledWith(new URL(PING), "fail", "config_error");
    expect(lines.join("\n")).not.toContain(PASSWORD);
    expect(openBackupDatabase).not.toHaveBeenCalled();
  });

  it("runs once with B2, the database and the queue, and closes the connection after", async () => {
    const result = await startBackupRun(b2Settings({ VERCEL_GIT_COMMIT_SHA: "abc1234" }));

    expect(result).toEqual(RESULT);
    expect(openBackupDatabase).toHaveBeenCalledWith(expect.objectContaining({ status: "ok", host: "pooler.example.com", username: "tuckaway_backup.madeupref" }));
    expect(runBackup).toHaveBeenCalledTimes(1);
    const deps = runBackup.mock.calls[0][0];
    expect(deps).toMatchObject({ recipient, commit: "abc1234", database, queue: { name: "the queue" } });
    expect(deps.store).not.toBeInstanceOf(FakeStore);
    expect(database.close).toHaveBeenCalledTimes(1);

    await deps.ping("fail", "store_error");
    expect(sendBackupPing).toHaveBeenCalledWith(new URL(PING), "fail", "store_error");
  });

  it("closes the connection, and still answers, when closing fails", async () => {
    database.close.mockRejectedValue(new Error("closing"));
    expect(await startBackupRun(b2Settings())).toEqual(RESULT);
  });

  it("uses the drill's folder under `next dev`, with no alert to ping", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const dir = mkdtempSync(path.join(tmpdir(), "tuckaway-drill-"));
    folders.push(dir);

    await startBackupRun({ BACKUP_DATABASE_URL: DATABASE, BACKUP_AGE_RECIPIENT: recipient, BACKUP_FAKE_STORE_DIR: dir });

    const deps = runBackup.mock.calls[0][0];
    expect(deps.store).toBeInstanceOf(FakeStore);
    expect(await deps.ping("fail", "store_error")).toBe("failed");
    expect(sendBackupPing).not.toHaveBeenCalled();
  });

  it("refuses a drill folder that holds something else", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const dir = mkdtempSync(path.join(tmpdir(), "tuckaway-drill-"));
    folders.push(dir);
    writeFileSync(path.join(dir, "index.json"), "{}");

    const result = await startBackupRun({ BACKUP_DATABASE_URL: DATABASE, BACKUP_AGE_RECIPIENT: recipient, BACKUP_FAKE_STORE_DIR: dir });

    expect(result).toMatchObject({ outcome: "config_error", setting: "fake_store" });
    expect(runBackup).not.toHaveBeenCalled();
  });
});
